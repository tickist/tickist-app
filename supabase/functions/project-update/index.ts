import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  asOptionalString,
  cleanDisplayText,
  isConnectedAppToken,
  isRecord,
  requireEnv,
  requireSupabaseSecretKey,
} from "../_shared/common.ts";

// title and description are accepted for older clients but not used: the
// notification text is built here from the event and the project name.
interface ProjectEventPayload {
  projectId?: unknown;
  recipients?: unknown;
  title?: unknown;
  description?: unknown;
  event?: unknown;
}

interface ProjectMemberRow {
  user_id: string;
  status: "pending" | "accepted" | "declined" | null;
}

const MAX_RECIPIENTS = 100;
const MAX_PROJECT_NAME_IN_MESSAGE = 120;
const OWNER_EVENTS_PER_DAY = 100;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-user-jwt",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
    },
  });

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse(405, { error: "Method not allowed" });
  }

  const requestId = crypto.randomUUID();
  let payload: ProjectEventPayload;
  try {
    const parsed: unknown = await req.json();
    if (!isRecord(parsed)) {
      return jsonResponse(400, { error: "Invalid JSON payload", request_id: requestId });
    }
    payload = parsed;
  } catch {
    return jsonResponse(400, { error: "Invalid JSON payload", request_id: requestId });
  }

  if (
    !Array.isArray(payload.recipients) ||
    !payload.recipients.every((id) => typeof id === "string")
  ) {
    return jsonResponse(400, {
      error: "recipients must be an array of strings",
      request_id: requestId,
    });
  }
  if (payload.projectId !== undefined && typeof payload.projectId !== "string") {
    return jsonResponse(400, { error: "Invalid payload field types", request_id: requestId });
  }

  const projectId = asOptionalString(payload.projectId) ?? "";
  const event = payload.event;
  const recipients = Array.from(
    new Set(
      (payload.recipients as string[]).map((id) => id.trim()).filter(Boolean),
    ),
  );

  if (!projectId || recipients.length === 0) {
    return jsonResponse(400, { error: "Missing projectId or recipients", request_id: requestId });
  }
  if (event !== "shared" && event !== "removed") {
    return jsonResponse(400, { error: "Invalid event", request_id: requestId });
  }
  if (recipients.length > MAX_RECIPIENTS) {
    return jsonResponse(400, { error: "Too many recipients", request_id: requestId });
  }

  const supabaseUrl = requireEnv("SUPABASE_URL");
  const serviceRole = requireSupabaseSecretKey();
  const supabase = createClient(supabaseUrl, serviceRole);
  const userJwt = req.headers.get("x-user-jwt");
  if (!userJwt) {
    return jsonResponse(401, { error: "Missing x-user-jwt header", request_id: requestId });
  }
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser(userJwt);
  if (userError || !user) {
    return jsonResponse(401, { error: "Invalid user session token", request_id: requestId });
  }
  // Connected apps cannot act on relationships between accounts.
  if (isConnectedAppToken(userJwt)) {
    return jsonResponse(403, {
      error: "Not available to connected apps",
      code: "connected_app",
      request_id: requestId,
    });
  }

  const { data: project, error: projectError } = await supabase
    .from("projects")
    .select("owner_id, name")
    .eq("id", projectId)
    .maybeSingle();
  if (projectError || !project) {
    return jsonResponse(404, { error: "Project not found", request_id: requestId });
  }
  if (project.owner_id !== user.id) {
    return jsonResponse(403, { error: "Forbidden", request_id: requestId });
  }

  const { data: allowed, error: rateError } = await supabase.rpc("consume_rate_limit", {
    p_kind: "project-update",
    p_actor_id: user.id,
    p_subject: null,
    p_actor_limit: OWNER_EVENTS_PER_DAY,
    p_subject_limit: null,
    p_window: "1 day",
  });
  if (rateError) {
    console.error("[project-update] Failed rate limit check", {
      requestId,
      error: rateError,
    });
    return jsonResponse(500, { error: "Internal server error", request_id: requestId });
  }
  if (allowed !== true) {
    return jsonResponse(429, {
      error: "Too many project notifications",
      code: "rate_limited",
      request_id: requestId,
    });
  }

  // Only collaborators who accepted the project are notified. Anyone else is
  // skipped with the same answer, so the owner learns nothing about pending,
  // declined or unknown user ids.
  const { data: memberRows, error: membersError } = await supabase
    .from("project_members")
    .select("user_id, status")
    .eq("project_id", projectId)
    .eq("status", "accepted")
    .in("user_id", recipients);
  if (membersError) {
    console.error("[project-update] Failed to validate members", {
      requestId,
      error: membersError,
    });
    return jsonResponse(500, { error: "Internal server error", request_id: requestId });
  }
  const acceptedIds = new Set(
    ((memberRows as ProjectMemberRow[] | null) ?? []).map((row) => row.user_id),
  );
  const acceptedRecipients = recipients.filter((recipientId) => acceptedIds.has(recipientId));
  if (!acceptedRecipients.length) {
    return jsonResponse(200, { ok: true });
  }

  const projectName = cleanDisplayText(
    typeof project.name === "string" ? project.name : "",
    MAX_PROJECT_NAME_IN_MESSAGE,
  ) || "Project";
  const inserts = acceptedRecipients.map((recipientId) => ({
    recipient_id: recipientId,
    title: event === "shared" ? "New shared project" : "Shared project update",
    description: event === "shared"
      ? `Project "${projectName}" has been shared with you.`
      : `You are no longer part of project "${projectName}".`,
    type: `project-${event}`,
  }));

  const { error } = await supabase.from("notifications").insert(inserts);
  if (error) {
    console.error("[project-update] Failed to insert notifications", {
      requestId,
      error,
    });
    return jsonResponse(500, { error: "Internal server error", request_id: requestId });
  }

  return jsonResponse(200, { ok: true });
});
