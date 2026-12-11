// The legacy tickist-mcp bridge uses the service-role key, so it repeats the
// RLS rules itself: a removed collaborator cannot change their tasks in the
// project, and get_task shows only the caller's own tags.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

function loadTasks(database) {
  const calls = [];
  const client = {
    from(table) {
      const query = { table, filters: {}, update: null };
      const result = () => {
        const rows = (database[table] ?? []).filter((row) =>
          Object.entries(query.filters).every(
            ([column, value]) => column.includes('.') || row[column] === value
          )
        );
        return rows;
      };
      const chain = {
        select: () => chain,
        order: () => chain,
        eq(column, value) {
          query.filters[column] = value;
          return chain;
        },
        update(values) {
          query.update = values;
          return chain;
        },
        maybeSingle: async () => ({ data: result()[0] ?? null, error: null }),
        single: async () => {
          calls.push(query);
          const row = result()[0];
          return row
            ? { data: { ...row, ...query.update }, error: null }
            : { data: null, error: { message: 'not found' } };
        },
        then(resolve) {
          calls.push(query);
          resolve({ data: result(), error: null });
        },
      };
      return chain;
    },
  };
  const code = ts.transpileModule(
    fs.readFileSync('supabase/functions/tickist-mcp/tools/tasks.ts', 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }
  ).outputText;
  const context = {
    exports: {},
    console,
    Date,
    require(name) {
      if (name.includes('supabase-js')) return { createClient: () => client };
      if (name.includes('_shared/common'))
        return { requireEnv: () => 'x', requireSupabaseSecretKey: () => 'x' };
      if (name.includes('mcp-protocol'))
        return {
          jsonResult: (value) => ({ ok: true, value }),
          errorResult: (message) => ({ ok: false, message }),
        };
      if (name.includes('project-access'))
        return {
          canAccessProject: async (user, project, isOwner, isMember) =>
            (await isOwner(user, project)) || (await isMember(user, project)),
        };
      throw new Error(`Unexpected import ${name}`);
    },
  };
  vm.runInNewContext(code, context);
  return { tasks: context.exports, calls };
}

const baseDatabase = () => ({
  tasks: [
    {
      id: 'task-1',
      owner_id: 'former-member',
      project_id: 'shared',
      name: 'Old',
      is_done: false,
    },
  ],
  projects: [{ id: 'shared', owner_id: 'project-owner' }],
  project_members: [],
  task_steps: [],
  task_tags: [],
});

test('a removed collaborator cannot change their task in the project', async () => {
  const { tasks, calls } = loadTasks(baseDatabase());
  const result = await tasks.updateTask('former-member', {
    task_id: 'task-1',
    name: 'Changed',
  });
  assert.equal(result.ok, false);
  assert.equal(calls.filter((call) => call.update).length, 0);
  for (const action of ['completeTask', 'suspendTask', 'resumeTask']) {
    const denied = await tasks[action]('former-member', { task_id: 'task-1' });
    assert.equal(denied.ok, false, action);
  }
});

test('an accepted member still changes their task', async () => {
  const database = baseDatabase();
  database.project_members.push({
    project_id: 'shared',
    user_id: 'former-member',
    status: 'accepted',
  });
  const { tasks, calls } = loadTasks(database);
  const result = await tasks.updateTask('former-member', {
    task_id: 'task-1',
    name: 'Changed',
  });
  assert.equal(result.ok, true);
  assert.equal(calls.filter((call) => call.update).length, 1);
});

test('get_task embeds only the tags the caller owns', async () => {
  const { tasks, calls } = loadTasks(baseDatabase());
  await tasks.getTask('former-member', { task_id: 'task-1' });
  const tagQuery = calls.find((call) => call.table === 'task_tags');
  assert.equal(tagQuery?.filters['tags.owner_id'], 'former-member');
});
