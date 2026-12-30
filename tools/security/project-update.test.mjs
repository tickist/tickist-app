// project-update builds notification text itself, answers alike for every
// recipient who has not accepted, and refuses connected apps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

async function call(body, { members = [], connectedApp = false } = {}) {
  let handler;
  const inserted = [];
  const client = {
    auth: {
      getUser: async () => ({ data: { user: { id: 'owner' } }, error: null }),
    },
    rpc: async () => ({ data: true, error: null }),
    from(table) {
      const filters = {};
      const chain = {
        select: () => chain,
        eq(column, value) {
          filters[column] = value;
          return chain;
        },
        in(column, values) {
          filters[column] = values;
          return chain;
        },
        maybeSingle: async () => ({
          data: { owner_id: 'owner', name: 'Plans\u202E' },
          error: null,
        }),
        insert: async (rows) => {
          inserted.push(...rows);
          return { error: null };
        },
        then(resolve) {
          resolve({
            data: members.filter(
              (row) =>
                (filters.status === undefined ||
                  row.status === filters.status) &&
                filters.user_id.includes(row.user_id)
            ),
            error: null,
          });
        },
      };
      return table === 'notifications' ? { insert: chain.insert } : chain;
    },
  };
  const code = ts.transpileModule(
    fs.readFileSync('supabase/functions/project-update/index.ts', 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }
  ).outputText;
  vm.runInNewContext(code, {
    exports: {},
    console,
    crypto: globalThis.crypto,
    Response,
    require(name) {
      if (name.includes('http/server'))
        return { serve: (fn) => (handler = fn) };
      if (name.includes('supabase-js')) return { createClient: () => client };
      if (name.includes('_shared/common'))
        return {
          asOptionalString: (value) =>
            typeof value === 'string' && value.trim() ? value.trim() : null,
          cleanDisplayText: (value) =>
            value.replace(/[\u202A-\u202E\u2066-\u2069]/g, ''),
          isConnectedAppToken: () => connectedApp,
          isRecord: (value) => typeof value === 'object' && value !== null,
          requireEnv: () => 'x',
          requireSupabaseSecretKey: () => 'x',
        };
      throw new Error(`Unexpected import ${name}`);
    },
  });
  const response = await handler({
    method: 'POST',
    json: async () => body,
    headers: new Headers({ 'x-user-jwt': 'token' }),
  });
  return { status: response.status, body: await response.json(), inserted };
}

const request = (recipients) => ({
  projectId: 'project',
  event: 'shared',
  title: 'Spoofed title',
  description: 'Spoofed text',
  recipients,
});

test('notification text comes from the event and project name', async () => {
  const result = await call(request(['member']), {
    members: [{ user_id: 'member', status: 'accepted' }],
  });
  assert.equal(result.status, 200);
  assert.deepEqual(
    result.inserted.map((row) => [row.title, row.description]),
    [['New shared project', 'Project "Plans" has been shared with you.']]
  );
});

test('pending and unknown recipients get the same answer', async () => {
  const pending = await call(request(['invitee']), {
    members: [{ user_id: 'invitee', status: 'pending' }],
  });
  const unknown = await call(request(['stranger']));
  assert.deepEqual(
    [pending.status, { ...pending.body, request_id: undefined }],
    [unknown.status, { ...unknown.body, request_id: undefined }]
  );
  assert.equal(pending.inserted.length + unknown.inserted.length, 0);
});

test('connected apps cannot send project notifications', async () => {
  const result = await call(request(['member']), {
    members: [{ user_id: 'member', status: 'accepted' }],
    connectedApp: true,
  });
  assert.equal(result.status, 403);
  assert.equal(result.inserted.length, 0);
});
