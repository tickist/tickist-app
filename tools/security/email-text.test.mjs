// Text written by another user is cleaned before it reaches reminder and
// summary emails (AGENTS.md "Values" invariant).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

function load(path, stubs, exposed = []) {
  const source = `${fs.readFileSync(path, 'utf8')}\n${exposed
    .map((name) => `exports.${name} = ${name};`)
    .join('\n')}`;
  const code = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const context = {
    exports: {},
    console,
    URL,
    Intl,
    Date,
    crypto: globalThis.crypto,
    require(name) {
      for (const [key, value] of Object.entries(stubs)) {
        if (name.includes(key)) return value;
      }
      return {};
    },
  };
  vm.runInNewContext(code, context);
  return context.exports;
}

const common = load('supabase/functions/_shared/common.ts', {});
const shared = {
  '_shared/common': common,
  'http/server': { serve: () => undefined },
  '_shared/email-layout': {
    APP_URL: 'https://tickist.test',
    emailButton: () => '',
  },
};
const RLO = String.fromCodePoint(0x202e);
const LRI = String.fromCodePoint(0x2066);
const UNSAFE = /[\u202A-\u202E\u2066-\u2069\u0000-\u001F]/;
const UNSAFE_WITH_CR = /[\u202A-\u202E\u2066-\u2069\u0007\r]/;
const hostile = `Pay${RLO}exe.txt${LRI}\r\nBcc: x\u0007`;

test('cleanMultilineText keeps line breaks and drops control and bidi characters', () => {
  assert.equal(
    common.cleanMultilineText(`one${RLO}\r\ntwo\u0000\nthree`, 100),
    'one\ntwo\nthree'
  );
  assert.equal(common.cleanMultilineText('abcdef', 4), 'abc\u2026');
});

test('reminder email cleans a collaborator-edited task name and description', () => {
  const runner = load(
    'supabase/functions/task-reminder-runner/index.ts',
    shared,
    ['buildEmailPayload']
  );
  const payload = runner.buildEmailPayload(
    { id: 'r1', remind_at: '2026-12-10T10:00:00Z' },
    {
      id: 't1',
      name: hostile,
      description: `line one${RLO}\nline two\u0007`,
      project_id: 'p1',
    },
    { email: 'owner@example.invalid', user_metadata: {} }
  );
  for (const part of [payload.subject, payload.text, payload.html]) {
    assert.doesNotMatch(part, UNSAFE_WITH_CR);
  }
  assert.doesNotMatch(payload.subject, /\n/);
  assert.match(payload.text, /line one\nline two/);
});

test('summary email cleans task and project names', () => {
  const runner = load(
    'supabase/functions/notification-digest-runner/index.ts',
    shared,
    ['toDigestItems']
  );
  const [item] = runner.toDigestItems(
    [
      {
        id: 't1',
        name: hostile,
        when_complete: '2026-12-10T10:00:00Z',
        finish_date: null,
        project: { name: `Proj${RLO}\nect` },
      },
    ],
    'when_complete'
  );
  assert.doesNotMatch(item.name, UNSAFE);
  assert.equal(item.projectName, 'Proj ect');
});

test('summary runner visits every preference page by id', async () => {
  let handler;
  const queries = [];
  const pages = [
    Array.from({ length: 500 }, (_, index) => ({
      id: `p${String(index).padStart(4, '0')}`,
      user_id: `u${index}`,
      notification_key: 'daily_summary',
      channel: 'email',
      enabled: true,
      schedule_type: 'daily',
      day_of_week: null,
      time_of_day: 'not-a-time',
      timezone: 'UTC',
      last_sent_at: null,
    })),
    [
      {
        id: 'p9999',
        user_id: 'last',
        notification_key: 'daily_summary',
        channel: 'email',
        enabled: true,
        schedule_type: 'daily',
        day_of_week: null,
        time_of_day: 'not-a-time',
        timezone: 'UTC',
        last_sent_at: null,
      },
    ],
  ];
  const client = {
    from() {
      const query = { gt: null };
      const chain = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        limit: () => chain,
        gt: (_column, value) => {
          query.gt = value;
          return chain;
        },
        then: (resolve) => {
          queries.push(query);
          resolve({ data: pages[queries.length - 1] ?? [], error: null });
        },
      };
      return chain;
    },
  };
  load('supabase/functions/notification-digest-runner/index.ts', {
    'http/server': { serve: (fn) => (handler = fn) },
    'supabase-js': { createClient: () => client },
    '_shared/timing-safe': { internalSecretMatches: () => true },
    '_shared/email-layout': shared['_shared/email-layout'],
    '_shared/common': {
      ...common,
      getInternalFunctionSecret: () => 'secret',
      requireInternalFunctionSecret: () => 'secret',
      requireEnv: () => 'https://fixture.invalid',
      requireSupabaseSecretKey: () => 'fixture',
      jsonResponse: (status, body) => ({ status, body }),
    },
  });
  const response = await handler({ method: 'POST', headers: new Headers() });
  assert.equal(response.status, 200);
  assert.deepEqual(
    queries.map((query) => query.gt),
    [null, 'p0499']
  );
  assert.equal(response.body.processed, 501);
});
