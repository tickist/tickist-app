const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const source = fs.readFileSync(
  'supabase/functions/project-invite/index.ts',
  'utf8'
);
const code = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;

async function requestInvitation(
  existing,
  recipientExists = true,
  recentInvites = 0,
  { record = null, connectedApp = false, recipientInvitesToday = 0 } = {}
) {
  let handler;
  const calls = {
    upserts: 0,
    recordUpserts: 0,
    notifications: 0,
    emails: [],
    limits: [],
    delays: [],
  };
  const client = {
    auth: {
      getUser: async () => ({ data: { user: { id: 'owner' } } }),
    },
    from(table) {
      const chain = {
        select() {
          return chain;
        },
        eq() {
          return chain;
        },
        maybeSingle: async () => ({
          data:
            table === 'projects'
              ? { id: 'project', owner_id: 'owner', name: 'Fixture' }
              : table === 'project_invitations'
              ? record
              : existing,
        }),
        upsert() {
          if (table === 'project_invitations') {
            calls.recordUpserts++;
            return Promise.resolve({ error: null });
          }
          calls.upserts++;
          return chain;
        },
        single: async () => ({ data: { invitation_id: 'new-generation' } }),
        insert: async () => {
          calls.notifications++;
          return {};
        },
      };
      return chain;
    },
    rpc: async (name, args) => {
      // consume_rate_limit stands in for the server-only rate ledger.
      if (name === 'consume_rate_limit') {
        calls.limits.push(args);
        const used =
          args.p_kind === 'project-invite-email'
            ? recipientInvitesToday
            : recentInvites;
        const limit = Math.min(
          args.p_actor_limit ?? Infinity,
          args.p_subject_limit ?? Infinity
        );
        return { data: used < limit, error: null };
      }
      if (name === 'find_auth_user_id_by_email') {
        return { data: recipientExists ? 'recipient' : null, error: null };
      }
      calls.emails.push(args);
      return {};
    },
  };
  vm.runInNewContext(code, {
    exports: {},
    console,
    Request,
    Response,
    Date,
    // Responses are padded to a minimum time; the test records the wait.
    setTimeout: (resolve, delay) => {
      calls.delays.push(delay);
      resolve();
    },
    crypto: require('node:crypto').webcrypto,
    require(name) {
      if (name.includes('http/server'))
        return {
          serve: (fn) => {
            handler = fn;
          },
        };
      if (name.includes('supabase-js')) return { createClient: () => client };
      if (name.includes('email-layout'))
        return {
          APP_URL: 'https://tickist.com',
          emailButton: (label, url) => `<a href="${url}">${label}</a>`,
        };
      if (name.includes('common'))
        return {
          asOptionalString: (s) =>
            typeof s === 'string' && s.trim() ? s.trim() : null,
          cleanDisplayText: (value) => value,
          getBearerToken: () => 'fixture-token',
          isConnectedAppToken: () => connectedApp,
          requireEnv: () => 'fixture',
          requireSupabaseSecretKey: () => 'fixture',
        };
      throw new Error('Unexpected import: ' + name);
    },
  });
  const response = await handler(
    new Request('https://example.invalid/invite', {
      method: 'POST',
      body: JSON.stringify({
        projectId: 'project',
        email: 'recipient@example.invalid',
      }),
    })
  );
  return { status: response.status, body: await response.json(), calls };
}

test('current pending invitation does not resend or extend its lifetime', async () => {
  const r = await requestInvitation({
    status: 'pending',
    invited_at: new Date().toISOString(),
  });
  assert.equal(r.body.code, 'invite_processed');
  assert.equal(r.calls.upserts, 0);
  assert.equal(r.calls.notifications, 0);
  assert.equal(r.calls.emails.length, 0);
});
test('expired invitation uses the new database generation for deduplication', async () => {
  const r = await requestInvitation({
    status: 'pending',
    invited_at: new Date(Date.now() - 31 * 86400000).toISOString(),
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.code, 'invite_processed');
  assert.equal(r.calls.upserts, 1);
  assert.equal(
    r.calls.emails[0].p_dedupe_key,
    'project-invite:project:recipient:new-generation'
  );
});
test('accepted membership is not replaced or emailed again', async () => {
  const r = await requestInvitation({
    status: 'accepted',
    invited_email: 'Recipient@example.invalid',
  });
  assert.equal(r.body.code, 'already_member');
  assert.equal(r.calls.upserts, 0);
  assert.equal(r.calls.recordUpserts, 0);
  assert.equal(r.calls.emails.length, 0);
});

test('an email without a Tickist account gets an invitation record but no membership or email', async () => {
  const r = await requestInvitation(null, false);
  assert.equal(r.status, 200);
  assert.equal(r.body.code, 'invite_processed');
  assert.equal(r.calls.recordUpserts, 1);
  assert.equal(r.calls.upserts, 0);
  assert.equal(r.calls.notifications, 0);
  assert.equal(r.calls.emails.length, 0);
});

test('an unknown and a known address get the same response and record', async () => {
  const unknown = await requestInvitation(null, false);
  const known = await requestInvitation(null, true);
  assert.equal(unknown.status, known.status);
  assert.deepEqual(
    { ...unknown.body, request_id: undefined },
    { ...known.body, request_id: undefined }
  );
  assert.equal(unknown.calls.recordUpserts, known.calls.recordUpserts);
  assert.equal(known.calls.upserts, 1);
});

test('known and unknown addresses both wait for the minimum response time', async () => {
  const unknown = await requestInvitation(null, false);
  const known = await requestInvitation(null, true);
  for (const result of [unknown, known]) {
    assert.equal(result.calls.delays.length, 1);
    assert.ok(result.calls.delays[0] > 1000);
  }
});

test('a recent invitation record is not refreshed for known or unknown addresses', async () => {
  const record = { invited_at: new Date().toISOString() };
  const unknown = await requestInvitation(null, false, 0, { record });
  const known = await requestInvitation(
    { status: 'pending', invited_at: record.invited_at },
    true,
    0,
    { record }
  );
  assert.equal(unknown.calls.recordUpserts, 0);
  assert.equal(known.calls.recordUpserts, 0);
  assert.equal(unknown.body.code, known.body.code);
});

test('owners are limited to 20 invitations per hour', async () => {
  const r = await requestInvitation(null, true, 20);
  assert.equal(r.status, 429);
  assert.equal(r.body.code, 'rate_limited');
  assert.equal(r.calls.upserts, 0);
  assert.equal(r.calls.recordUpserts, 0);
});

test('a member added directly is not confirmed by a guessed address', async () => {
  const r = await requestInvitation({
    status: 'accepted',
    invited_email: null,
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.code, 'invite_processed');
  assert.equal(r.calls.upserts, 0);
  assert.equal(r.calls.emails.length, 0);
});

test('cancelling invitations does not reset the per-recipient email limit', async () => {
  // After a cancellation neither the record nor the membership row remains.
  const r = await requestInvitation(null, true, 0, {
    recipientInvitesToday: 1,
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.code, 'invite_processed');
  assert.equal(r.calls.upserts, 0);
  assert.equal(r.calls.notifications, 0);
  assert.equal(r.calls.emails.length, 0);
  assert.deepEqual(
    r.calls.limits.map((limit) => [
      limit.p_kind,
      limit.p_actor_id,
      limit.p_subject,
    ]),
    [
      ['project-invite', 'owner', null],
      ['project-invite-daily', 'owner', null],
      ['project-invite-email', 'recipient', 'project'],
    ]
  );
});

test('a recently declined invitation is not sent again and answers neutrally', async () => {
  const r = await requestInvitation({
    status: 'declined',
    invited_at: new Date(Date.now() - 2 * 86400000).toISOString(),
    declined_at: new Date().toISOString(),
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.code, 'invite_processed');
  assert.equal(r.calls.upserts, 0);
  assert.equal(r.calls.emails.length, 0);
});

test('connected apps cannot send invitations', async () => {
  const r = await requestInvitation(null, true, 0, { connectedApp: true });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'connected_app');
  assert.equal(r.calls.upserts, 0);
  assert.equal(r.calls.recordUpserts, 0);
});
