# Tickist agent guide

## Project context

Tickist is an Angular + Supabase task application in an npm/Nx workspace. Use Node 24 (>=24.15); `package.json` and the lockfile define framework versions.

| Area                            | Location                                                      |
| ------------------------------- | ------------------------------------------------------------- |
| Browser application             | `apps/tickist-web/src/app/`                                   |
| MCP Worker / shared data access | `apps/mcp/` / `libs/data-access/tickist/`                     |
| Playwright                      | `apps/tickist-web-e2e/`                                       |
| Database / Edge Functions       | `supabase/migrations/` / `supabase/functions/`                |
| Blog Markdown / public assets   | `apps/tickist-web/content/blog/` / `apps/tickist-web/public/` |

Read the relevant document when changing its contract: [product behaviour](doc/product-features.md), [architecture and access](doc/architecture.md), [automation](doc/edge-functions.md), [operations](doc/operations.md), [blog](doc/blog.md), or [public indexing](doc/public-content.md). Source, migrations, and tests settle stale documentation; routine edits do not require reading the whole knowledge base.

## Sustainability and management context

- Tickist should remain free to use, with public application code. The owner does not want access subscriptions, premium features, or premium services. Financial support must be voluntary and must not change access to features.
- The first financial goal is to cover service costs, followed by development tools and eventually the creator's time. Keep infrastructure costs separate from development tools such as Codex or Claude Code. Do not invent costs, revenue, audience size, or funding profiles.
- [tickist/management](https://github.com/tickist/management) owns strategy, budgets, outreach plans, and unpublished social media drafts. Its local checkout may be available at `../management`; application work must not depend on that checkout or access to the repository.
- For strategy, funding, or weekly planning tasks, read management's `AGENTS.md`, `strategy/strategy.md`, `strategy/90-days.md`, and `content/calendar.md` as relevant. Use `finance/costs.md` and `finance/monthly.csv` for budgeting. Check current progress there instead of treating the original plan as completed work or assuming its start date.
- Preparing drafts does not authorize posting, contacting people, opening a funding profile, or spending money. Preserve the owner's distinction between a proposed action and its actual execution.

## Working agreement

- Carry an implementation through relevant verification and fix failures introduced by it. Make reversible decisions within the requested scope; ask only when a missing choice changes behaviour, scope, or authority.
- Prefer concise, complete sentences. Load a skill when its workflow helps or the user names it, not merely because a keyword matches. Announce it on first use. Read only supporting references relevant to the task.
- Preserve unrelated work. Work directly on `develop`; create a feature branch only with the user's explicit approval.
- Commit, push, publish, and deploy when requested. Existing authorization covers the named action and its verification; do not repeatedly ask. A previous feature's push request does not authorize publishing later work.
- GitHub CLI (`gh`) is installed in this environment. Use it for GitHub repository, PR, and Actions operations; check `gh auth status` when needed and never print tokens. From outside this repository, specify `--repo tickist/tickist-app`.
- A handoff states the result, meaningful verification, and unresolved limitations. Verify remote refs after a push; a feature-branch or `develop` push is not a production deployment. Production runs from `master`.

## Product boundaries

- `/` and locale blog routes are public. `/app/**` is private; `/auth/**` is transactional. Keep both, user-generated paths, `/env.js`, and MCP endpoints out of sitemaps.
- The MCP endpoint is `https://mcp.tickist.com/mcp`, served by `apps/mcp`. The application Worker does not proxy `/mcp`.
- Blog source is repository-owned Markdown. Use `add-tickist-blog-post` for imports; draft by default. Polish and English registries are independent; translation links require intentional editorial pairing. Generate public artifacts with `npm run blog:generate`.

## Data and security

- RLS is the authorization boundary. Browser and MCP OAuth access use the user's identity; keep service-role credentials server-side.
- `.local_env` is local, `.env` is remote, and `.local_env.e2e` / `.env.e2e` is E2E. Keep environment files and secrets out of commits and logs; do not print complete Supabase status output.
- Local tools use `SUPABASE_DB_URL`; remote operations intentionally use `SUPABASE_REMOTE_DB_URL`.
- E2E performs destructive resets. Verify `SUPABASE_E2E_DB_URL` and app API point to the intended local test stack before running. Never target remote data. Reusing the normal local database requires explicit user authorization and `E2E_ALLOW_LOCAL_DB_RESET=true`; setting the flag is not consent.
- Add numbered, backward-compatible migrations with unique versions. Do not edit migrations already shared or deployed.
- Keep `SUPABASE_SECRET_KEY`, `INTERNAL_FUNCTION_SECRET`, AWS credentials, and database passwords out of Angular and `/env.js`.

## Security invariants

These rules come from a security review. Keep them when changing the related code and add a regression test when touching one. Handle vulnerability reports as described in [SECURITY.md](SECURITY.md), never in public issues or commit messages.

- **Auth input:** user metadata is user-writable. Its size is capped in the database; values copied from it are normalised, length-limited, or ignored.
- **Repeat sign-up:** Supabase Auth keeps the first password when an unconfirmed address signs up again. A repeat sign-up clears that password, and so does a recovery link that confirms the account, so recovery is the only way to claim such an account. A sign-up confirmation the browser did not request asks whether the person created the account; "No" removes the sign-up password and other sessions through `disown_signup_password`, which only a fresh email-link (`otp`) session may call.
- **Captcha:** sign-up, sign-in, password recovery, and the current-password check send a Turnstile token when `NG_APP_TURNSTILE_SITE_KEY` is set. Automated password sign-ins against production need the secret key, which Supabase Auth exempts from captcha.
- **Password change:** Supabase Auth itself checks the current password (`security_update_password_require_current_password`, set and verified by the production workflow); the browser check alone is not a barrier. Only a recovery session may set a password without it.
- **Session changes:** a link carrying tokens never silently replaces the session of a different signed-in account (its account is read from Supabase Auth, never from unverified claims), and password recovery mode starts only after a recovery token was applied.
- **Sharing privacy:** project owners never learn whether an invited email has an account or what its user id is before the invitation is accepted.
- **Connected apps:** changes to relationships between accounts (invitations, memberships) reject OAuth-client tokens (`auth.jwt()->>'client_id'`).
- **Shared quotas and jobs:** work over all users orders and pages its rows and has per-owner limits, so one account cannot starve others or exhaust the shared email quota. Limits count the server-only `rate_limit_events` ledger (`consume_rate_limit`), never rows the limited user can delete or rewrite.
- **Values:** user-writable timestamps reject `infinity`; user text columns have database length limits; text from another user (including task and project names and descriptions in reminders and summaries) is stripped of control and bidirectional characters before it reaches notifications or email, and never forms an email subject on its own.
- **Privileges:** `anon` and `authenticated` hold no TRIGGER, TRUNCATE, or REFERENCES on application tables, and the platform-owned `net` and `supabase_functions` schemas stay outside the Data API. Storage object names reject `.` and `..` segments.
- **Dependencies:** a dependency with a published advisory affecting Tickist is upgraded before the next release, including pinned `npm:` imports in Edge Functions.
- **GitHub scanning:** CodeQL code scanning runs in GitHub's default setup (no workflow file) on `master`, pull requests to it, and weekly; secret scanning blocks pushes containing secrets. Check open alerts with `gh api repos/tickist/tickist-app/code-scanning/alerts` and `.../dependabot/alerts` before a release.

## Code and verification

- Match existing Angular standalone components, signals, and built-in `@if` / `@for` / `@switch` control flow. Use RxJS where streams fit.
- Avoid `any`, non-null assertions, unused imports, and dead symbols. Use snake_case database columns.
- Preserve responsive sheets/forms, supported themes, semantic controls, and keyboard access. Avoid unnecessary secondary labels and descriptions; let the layout explain itself. Formatting and static rules live in Prettier, ESLint, and Oxlint configuration.
- **Browser support:** Baseline Widely available web features need no fallback. Baseline Newly available features are allowed with feature detection and graceful degradation; prefer a small custom fallback (about 20 lines, no new dependency) over a polyfill. Ask before relying on features that are not yet Baseline. For browser UI, CSS, and client-side web API work, `modern-web-guidance` supplies current platform patterns.
- Run repository targets through npm/Nx; `npm run start` checks the local Supabase stack and serves port 4200. Use `nx-workspace` for unfamiliar targets/dependencies, `nx-generate` for actual scaffolding, and `nx-run-tasks` for task selection or troubleshooting.
- Match verification to changed behaviour. App changes normally need lint, focused unit tests, a build, and relevant critical-journey E2E; database contracts need a local integration check. Add regressions for changed routes, access rules, data contracts, and task/project interactions.
- Documentation and agent-instruction changes need formatting, link/config checks, and `git diff --check`; they do not require application E2E. Run changed executable helpers against representative inputs.
- After relevant checks pass, stop repeating them unless code or evidence changes. Environment failures require diagnosis, not identical retries. Use [operations](doc/operations.md) for commands and E2E isolation.

## Documentation

Keep strategy, funding plans, budgets, and unpublished social media drafts in [tickist/management](https://github.com/tickist/management). Application code, technical and product documentation, and repository-owned blog sources remain here. Management is a separate repository, not an application dependency.

Product behaviour changes update the relevant English `doc/` page and both public LLM files (`llm.txt`, `llm-full.txt`). Update README for changed setup, commands, architecture, or positioning. Blog content/schema changes also update `doc/blog.md` and the LLM editorial/SEO contract. Indexable-route changes also update sitemap, robots, and `doc/public-content.md`; use the generator for generated artifacts.

For internal tooling or instruction-only changes, update the affected developer guidance; do not describe them as product capabilities in the public LLM files. Agent configuration, supported tools, and hook maintenance are documented in [agent tooling](doc/agent-tooling.md). These instructions are shared by every agent tool; tool-specific files only point here.
