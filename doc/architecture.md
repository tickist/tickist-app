# Architecture and boundaries

## Application layout

- `apps/tickist-web/` is the Angular 21 standalone application.
- `apps/tickist-web-e2e/` is the Playwright suite.
- `supabase/migrations/` contains ordered database migrations.
- `supabase/functions/` contains Deno-based Edge Functions.
- `apps/tickist-web/worker.ts` is the Cloudflare Worker used in production.
- `apps/mcp/` is the dedicated HTTP and STDIO MCP server.
- `libs/data-access/tickist/` is its user-token Supabase data layer.

The frontend is organised around `auth`, `app-shell`, `blog`, `dashboard`, `tags`, `task-fab`, `team`, `tree-view`, `statistics`, `core`, and `data`.

## Frontend

The application uses Angular standalone components and signals first. RxJS is used where stream integration is appropriate. Styling combines Tailwind CSS, DaisyUI, and component CSS. Use built-in Angular control flow (`@if`, `@for`, `@switch`) rather than structural directive syntax.

The browser reads public runtime configuration from `/env.js` in production. Only public Supabase configuration belongs there: `NG_APP_SUPABASE_URL`, `NG_APP_SUPABASE_PUBLISHABLE_KEY`, and optionally `NG_APP_SUPABASE_FUNCTIONS_URL`.

## Supabase data model

Supabase owns authentication and the relational data model. Core tables include:

- `projects`, `project_members`, `workspaces`, `member_project_workspaces`;
- `tasks`, `task_steps`, `task_tags`, `task_assignees`, `task_reminders`;
- `tags`, `notifications`, `notification_preferences`, `routine_reminders`;
- `api_tokens`, `mcp_audit_events`, `email_outbox`, and activity/audit support tables.

`app_users.timezone` stores the account's validated IANA timezone. An Auth trigger creates the application profile from signup metadata, while existing profiles default to `Europe/Warsaw`.

Task activity is managed at the database level. A trigger updates `modification_date` on every task update and sets or clears `when_complete` when the completion state changes. A recurring task stays open when completed, so each completed occurrence is a row in `task_occurrence_completions`; inserting one dates it with the database clock, stores the time spent on that occurrence and restarts the task's cached `spent_minutes`.

## Authorization

Row Level Security is mandatory. Browser requests use the authenticated Supabase role; policies decide whether a user may read or mutate a row. SQL grants allow the API role to reach the tables, but RLS remains the row-level decision point. Migration 0035 removes legacy default grants: the `anon` role may only read published legal releases, and `authenticated` has no table-level `TRUNCATE`, `REFERENCES`, `TRIGGER`, or `MAINTAIN` privileges. Do not bypass these boundaries by adding broad client-side secrets or service-role credentials to the app.

Each project owner's workspace is stored on the project and constrained to the same owner. Accepted members may store their own workspace choice for a shared project. Workspace selection filters views but does not grant or revoke project access. The single Inbox has no workspace. A database trigger supplies Private for older project writers that omit a workspace.

The `list_accessible_project_assignees` security-definer function exposes only user IDs and display labels for owners and accepted members of projects available to the current user. It does not expose Auth records or profile preferences to the browser.

Migration 0033 adds write guards that RLS policies alone could not express. A membership row cannot be moved to another project or user, an owner cannot add themselves as a member, and only the invited person can accept. Members can only answer a pending invitation. Direct sharing without an invitation is limited to existing collaborators; other inserts become pending invitations. Browser and MCP writers cannot change a task's `owner_id`. Only the author or the source project's owner can move a task, and the target project must be accessible. Personal API tokens are generated server-side by `create_api_token`, which rejects delegated OAuth/MCP sessions. MCP audit rows can be opened and completed once, but not rewritten. Avatar files stay publicly readable by URL, but the bucket can no longer be listed. `tools/security/sharing-access.integration.sql` covers these rules. Run it like the other local-only integration scripts, inside a rolled-back transaction with `ON_ERROR_STOP=1`.

Migration 0037 keeps account existence private from project owners. Every email invitation, whether or not the address has a confirmed account, is recorded in `project_invitations`, which only the owner can read or delete. Pending and declined `project_members` rows, which carry the invitee's user id, are visible only to the invitee; owners and collaborators see accepted members. Cancelling an invitation removes the hidden membership row, and accepting one removes the invitation record. Direct membership inserts are rejected unless the person is already a collaborator, with the same error for unknown and unrelated user ids. Membership changes, invitation cancellation, and the `project-invite` function reject OAuth-client (MCP) tokens, so a connected app cannot create a relationship between accounts.

Migrations 0036 and 0038 add further limits from the security review: user metadata is capped at 16 KB, a repeat sign-up for an unconfirmed address clears its first password, invitations resolve only confirmed accounts, user-writable timestamps reject `infinity`, names and descriptions have length limits, reminders are capped per task (20) and account (500), each reminder claim serves at most five reminders per account and 50 reminder emails per account per day, task-resume notifications stop after 20 per day, assignee labels and notification text are cleaned of control and bidirectional characters, and avatar object names reject `.` and `..` segments. `tools/security/security-hardening.integration.sql` covers them. Migration 0043 lets browser roles write only the settings columns of notification preferences (the digest runner alone records `last_sent_at`), rejects `infinity` in `last_sent_at` and task completion and creation times, limits the preference timezone to 64 characters, and stops connected-app tokens from removing project memberships; `tools/security/preference-membership.integration.sql` covers it. Migration 0044 clears the stored password when a recovery link confirms an unconfirmed account; `tools/security/recovery-confirmation.integration.sql` covers it. Migration 0045 adds `rate_limit_events`, a ledger only server code writes, and `consume_rate_limit`, which checks and records an event under a per-account advisory lock. Task-resume emails (20 per day), reminder emails (50 per owner per day), project invitations and task-event notifications count it instead of notifications, reminders or invitations the user can delete; the reminder caps also apply when a reminder becomes scheduled again. `tools/security/rate-limit-ledger.integration.sql` covers it. Migration 0046 rejects project parent cycles and makes the descendant walk stop on any existing cycle, runs the task resume job in pages of at most 100 tasks per owner with each task isolated (a task-resume email the outbox rejects is skipped, not fatal), lets each email outbox claim take at most two rows per recipient, and accepts avatar uploads only at `<user id>/avatar`. `tools/security/shared-jobs.integration.sql` covers it. Migration 0047 lets a collaborator change only their own role and invitation channel on a membership row, never the recorded invitation (address, inviter, project name, time, invitation id); completes an accepted invitation from the address it was sent to; and checks task steps, tag links and assignees against the caller's current access to the task's project, so tags must belong to someone with access to the project and assignees must be the task owner or have access. `tools/security/sharing-membership.integration.sql` covers it. Migration 0048 adds `disown_signup_password()`, which the browser calls when the person who opened a sign-up confirmation link says they did not create the account: it removes the stored password and deletes the account's other sessions (with their refresh tokens). Only a session opened from an email link (`amr` method `otp`) within 30 minutes of the confirmation may call it, never a password sign-in or a connected app, so it cannot bypass the current-password requirement; Supabase Auth asks for no current password when none is set. `tools/security/disown-signup.integration.sql` covers it. `npm run security:test:db` runs every security integration file in a disposable container after applying all migrations. The pg_net helpers in the `net` schema are owned and granted by the platform (`supabase_admin`), so migrations cannot revoke them; the schema is not exposed through the Data API and browser roles hold no `TRIGGER` privilege on application tables.

## Server-side automation

Edge Functions handle reminders, shared-project updates, invitations, notification digests, outbox enqueueing, email delivery, and routines. The old `tickist-mcp` function remains only as a temporary bridge for hashed personal tokens. Sensitive functions use `INTERNAL_FUNCTION_SECRET`, a validated user JWT, or a hashed personal API token as appropriate. AWS SES credentials remain in Edge Function secrets.

## Cloudflare deployment

Two Workers are deployed independently. `tickist-app` serves SPA assets and runtime configuration and does not expose `/mcp`. `tickist-mcp` serves `mcp.tickist.com`, validates Host, the exact `https://` Origin, a streamed 64 KB body limit, and Bearer credentials, and exposes health plus OAuth metadata. A dedicated Cloudflare Rate Limiting binding allows 120 MCP POST requests per minute per hashed connecting address (IPv6 grouped by /64) and, after OAuth verification, per hashed user; unverified Bearer values never select rate-limit buckets. The token verifier is cached per Worker environment so Supabase signing keys are reused across requests. The temporary personal-token bridge requires an `https://` `LEGACY_MCP_URL`, forwards only MCP request headers, and leaves CORS to the Worker. Its official SDK server sends the user's token to Supabase through the publishable key, leaving project and task access to RLS. It never receives a service-role key.

Supabase Auth is the OAuth 2.1 authorization server and is reserved for MCP clients in this project. Supabase currently accepts standard identity scopes, so clients request `openid`; the configured access-token hook marks OAuth client tokens with both the standard `authenticated` audience and the exact MCP resource audience, `tickist_mcp = true`, and a signed `tickist_mcp_scopes` claim containing the project, task, and tag tool permissions. Ordinary browser/session tokens have no `client_id` and remain unchanged. The Angular app owns the noindex consent and grant-management screens. The MCP Worker owns RFC 9728 resource metadata, verifies the JWT signature against Supabase Auth signing keys, and then checks issuer, MCP audience, expiry, subject, and both MCP claims before data access. Supabase PostgREST applies user-scoped RLS to every data operation.

SPA fallback remains enabled for application routes. For public blog indexes, the app Worker injects locale-specific title, description, canonical, robots, Open Graph, Twitter-card, and JSON-LD metadata. It adds `X-Robots-Tag: noindex, nofollow` to `/auth/**` and `/app/**`; the dedicated MCP Worker adds the same header to health, metadata, and protocol responses. Technical MCP and OAuth routes must never enter the sitemap.

## Operator email monitoring

The internal `/app/admin/email` route uses the operator-managed `public.profiles.is_admin` flag, RLS-protected aggregate snapshots and an authorization-checking overview RPC. Browser roles cannot change the flag. The link appears in Settings and the avatar menu after a server check. SES usage includes SMTP and API in the configured region. Credentials remain in the scheduled Edge Function, and operational alerts use SNS independently of the SES quota. See [administrator email monitoring](email-monitoring.md).
