// task-reminder checks current project access for every caller, limits each
// sender in the server-only ledger, and never searches other people's
// notifications.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const database = {
  tasks: [
    { id: 'task', owner_id: 'former', project_id: 'shared', name: 'Plan' },
  ],
  projects: [{ id: 'shared', owner_id: 'owner' }],
  project_members: [
    { project_id: 'shared', user_id: 'member', status: 'accepted' },
  ],
};

async function call(actor, { allow = () => true } = {}) {
  let handler;
  const rpcCalls = [];
  const inserted = [];
  const client = {
    auth: {
      getUser: async () => ({ data: { user: { id: actor } }, error: null }),
    },
    rpc: async (name, args) => {
      rpcCalls.push(args);
      return { data: allow(args), error: null };
    },
    from(table) {
      if (table === 'notifications') {
        return {
          insert: async (rows) => {
            inserted.push(...rows);
            return { error: null };
          },
        };
      }
      const filters = {};
      const rows = () =>
        database[table].filter((row) =>
          Object.entries(filters).every(
            ([column, value]) => row[column] === value
          )
        );
      const chain = {
        select: () => chain,
        eq(column, value) {
          filters[column] = value;
          return chain;
        },
        single: async () => ({ data: rows()[0] ?? null, error: null }),
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        then: (resolve) => resolve({ data: rows(), error: null }),
      };
      return chain;
    },
  };
  const code = ts.transpileModule(
    fs.readFileSync('supabase/functions/task-reminder/index.ts', 'utf8'),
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
    Date,
    crypto: globalThis.crypto,
    Response,
    require(name) {
      if (name.includes('http/server'))
        return { serve: (fn) => (handler = fn) };
      if (name.includes('supabase-js')) return { createClient: () => client };
      if (name.includes('_shared/common'))
        return {
          cleanDisplayText: (value) => value,
          requireEnv: () => 'x',
          requireSupabaseSecretKey: () => 'x',
        };
      throw new Error(`Unexpected import ${name}`);
    },
  });
  const response = await handler({
    method: 'POST',
    json: async () => ({ taskId: 'task', event: 'completed' }),
    headers: new Headers({ 'x-user-jwt': 'token' }),
  });
  return {
    status: response.status,
    body: await response.json(),
    rpcCalls,
    inserted,
  };
}

test('a removed collaborator cannot notify the project through their own task', async () => {
  const result = await call('former');
  assert.equal(result.status, 403);
  assert.equal(result.inserted.length, 0);
});

test('a member is deduplicated and limited by their own ledger entries', async () => {
  const result = await call('member');
  assert.equal(result.status, 200);
  assert.deepEqual(
    result.rpcCalls.map((args) => [
      args.p_kind,
      args.p_actor_id,
      args.p_subject,
    ]),
    [
      ['task-event-dedupe', 'member', 'task:completed'],
      ['task-event', 'member', null],
    ]
  );
  assert.equal(result.inserted.length, 1);
});

test('a repeated event is dropped without inserting', async () => {
  const result = await call('member', {
    allow: (args) => args.p_kind !== 'task-event-dedupe',
  });
  assert.equal(result.body.deduplicated, true);
  assert.equal(result.inserted.length, 0);
});

test('a sender over the hourly limit is refused', async () => {
  const result = await call('member', {
    allow: (args) => args.p_kind !== 'task-event',
  });
  assert.equal(result.status, 429);
  assert.equal(result.inserted.length, 0);
});
