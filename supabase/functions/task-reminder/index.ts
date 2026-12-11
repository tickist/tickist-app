import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  cleanDisplayText,
  requireEnv,
  requireSupabaseSecretKey,
} from "../_shared/common.ts";

interface ReminderPayload {
  taskId: string;
  event: "created" | "completed" | "snoozed";
  message?: string;
}

interface ProjectMemberRow {
  user_id: string;
}

const MAX_MESSAGE_LENGTH = 1000;
const MAX_TASK_NAME_IN_MESSAGE = 200;
const DEDUPE_WINDOW_SECONDS = 60;
const CUSTOM_MESSAGE_WINDOW_SECONDS = 10 * 60;
const SENDER_EVENTS_PER_HOUR = 120;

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
  let payload: ReminderPayload;
  try {
    payload = (await req.json()) as ReminderPayload;
  } catch {
    return jsonResponse(400, { error: "Invalid JSON payload" });
  }

  const taskId = payload.taskId?.trim() ?? "";
  const event = payload.event;
  if (payload.message !== undefined && typeof payload.message !== "string") {
    return jsonResponse(400, { error: "Invalid message", request_id: requestId });
  }
  const messageInput = payload.message?.trim() || undefined;
  if (!taskId || !event) {
    return jsonResponse(400, { error: "Missing taskId or event", request_id: requestId });
  }
  if (!["created", "completed", "snoozed"].includes(event)) {
    return jsonResponse(400, { error: "Invalid event", request_id: requestId });
  }
  if (messageInput && messageInput.length > MAX_MESSAGE_LENGTH) {
    return jsonResponse(400, { error: "Message too long", request_id: requestId });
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

  const { data: task, error } = await supabase
    .from("tasks")
    .select("id, name, owner_id, project_id, finish_date, task_type")
    .eq("id", taskId)
    .single();

  if (error || !task) {
    return jsonResponse(404, { error: "Task not found", request_id: requestId });
  }

  // A task in a project needs current access to that project, even for its
  // owner: a removed collaborator keeps owning the tasks they wrote there.
  let isActorAllowed = !task.project_id && task.owner_id === user.id;
  if (task.project_id) {
    const { data: project } = await supabase
      .from("projects")
      .select("owner_id")
      .eq("id", task.project_id)
      .maybeSingle();
    if (project?.owner_id === user.id) {
      isActorAllowed = true;
    } else {
      const { data: membership } = await supabase
        .from("project_members")
        .select("user_id")
        .eq("project_id", task.project_id)
        .eq("user_id", user.id)
        .eq("status", "accepted")
        .maybeSingle();
      isActorAllowed = Boolean(membership);
    }
  }
  if (!isActorAllowed) {
    return jsonResponse(403, { error: "Forbidden", request_id: requestId });
  }

  // Other project members receive this text.
  const taskName = cleanDisplayText(task.name ?? "", MAX_TASK_NAME_IN_MESSAGE);
  const message = messageInput
    ? cleanDisplayText(messageInput, MAX_MESSAGE_LENGTH)
    : event === "completed"
      ? `Task "${taskName}" was completed`
      : `Update on task "${taskName}".`;
  const title = `Task ${event}`;
  const recipientIds = await resolveRecipientIds(
    supabase,
    task.owner_id,
    task.project_id,
    user.id,
  );
  if (!recipientIds.length) {
    return jsonResponse(200, { ok: true, skipped: true });
  }

  // Repeats of the same sender's event for the same task are dropped. The
  // check reads only the sender's own ledger entries, never other people's
  // notifications, so it reveals nothing about what they received.
  const { data: firstEvent, error: duplicateError } = await supabase.rpc(
    "consume_rate_limit",
    {
      p_kind: "task-event-dedupe",
      p_actor_id: user.id,
      p_subject: `${task.id}:${event}`,
      p_actor_limit: null,
      p_subject_limit: 1,
      p_window: `${DEDUPE_WINDOW_SECONDS} seconds`,
    },
  );
  if (duplicateError) {
    console.error("[task-reminder] Failed dedupe check", {
      requestId,
      error: duplicateError,
    });
    return jsonResponse(500, { error: "Internal server error", request_id: requestId });
  }
  if (firstEvent !== true) {
    return jsonResponse(200, { ok: true, deduplicated: true });
  }

  // Every sender is limited, and a caller-supplied message is limited per
  // sender and task regardless of its text. Both are counted in a server-only
  // ledger, so recipients deleting notifications does not reset them.
  const limits = [
    {
      p_kind: "task-event",
      p_actor_id: user.id,
      p_subject: null,
      p_actor_limit: SENDER_EVENTS_PER_HOUR,
      p_subject_limit: null,
      p_window: "1 hour",
    },
    ...(messageInput
      ? [{
        p_kind: "task-event-message",
        p_actor_id: user.id,
        p_subject: task.id,
        p_actor_limit: null,
        p_subject_limit: 1,
        p_window: `${CUSTOM_MESSAGE_WINDOW_SECONDS} seconds`,
      }]
      : []),
  ];
  for (const limit of limits) {
    const { data: allowed, error: rateError } = await supabase.rpc(
      "consume_rate_limit",
      limit,
    );
    if (rateError) {
      console.error("[task-reminder] Failed rate limit check", {
        requestId,
        error: rateError,
      });
      return jsonResponse(500, { error: "Internal server error", request_id: requestId });
    }
    if (allowed !== true) {
      return jsonResponse(429, {
        error: limit.p_kind === "task-event"
          ? "Too many task notifications"
          : "Too many custom messages for this task",
        code: "rate_limited",
        request_id: requestId,
      });
    }
  }

  const { error: insertError } = await supabase.from("notifications").insert(
    recipientIds.map((recipientId) => ({
      recipient_id: recipientId,
      title,
      description: message,
      type: "task-event",
    })),
  );

  if (insertError) {
    console.error("[task-reminder] Failed to insert notification", {
      requestId,
      error: insertError,
    });
    return jsonResponse(500, { error: "Internal server error", request_id: requestId });
  }

  return jsonResponse(200, { ok: true, deduplicated: false, inserted: recipientIds.length });
});

async function resolveRecipientIds(
  supabase: ReturnType<typeof createClient>,
  ownerId: string,
  projectId: string | null,
  actorId: string,
): Promise<string[]> {
  const recipients = new Set<string>();
  recipients.add(ownerId);

  if (projectId) {
    const { data, error } = await supabase
      .from("project_members")
      .select("user_id")
      .eq("project_id", projectId)
      .eq("status", "accepted");
    if (error) {
      console.error("[task-reminder] Failed to fetch project members", {
        projectId,
        error,
      });
    }
    for (const row of (data as ProjectMemberRow[] | null) ?? []) {
      recipients.add(row.user_id);
    }
  }

  recipients.delete(actorId);
  return Array.from(recipients);
}
