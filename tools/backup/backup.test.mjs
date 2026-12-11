import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  decryptFile,
  encryptFile,
  sha256File,
  verifyChecksumFile,
} from './archive-crypto.mjs';
import { assertEncryptionKey, resolveProjectTarget } from './backup.mjs';
import {
  backupStorageObjects,
  parseStorageObjectsFromDump,
} from './storage-backup.mjs';

test('encrypted backup round trip is authenticated', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tickist-crypto-test-'));
  try {
    const input = path.join(root, 'input.bin');
    const encrypted = path.join(root, 'backup.enc');
    const decrypted = path.join(root, 'output.bin');
    const checksum = `${encrypted}.sha256`;
    const password = 'test-only-backup-password-123456';
    const content = Buffer.from('sensitive tickist backup test data');
    await writeFile(input, content);
    await encryptFile(input, encrypted, password);
    await writeFile(checksum, `${await sha256File(encrypted)}  backup.enc\n`);
    await verifyChecksumFile(encrypted, checksum);
    await decryptFile(encrypted, decrypted, password);
    assert.deepEqual(await readFile(decrypted), content);
    await assert.rejects(
      decryptFile(encrypted, path.join(root, 'wrong.bin'), 'wrong-password'),
      /authentication failed/
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('checksum verification rejects a changed archive', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tickist-hash-test-'));
  try {
    const backup = path.join(root, 'backup.enc');
    const checksum = `${backup}.sha256`;
    await writeFile(backup, 'original');
    await writeFile(checksum, `${await sha256File(backup)}  backup.enc\n`);
    await writeFile(backup, 'changed');
    await assert.rejects(
      verifyChecksumFile(backup, checksum),
      /checksum mismatch/
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('storage backup reads exact names from the dump and survives hostile names', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tickist-storage-test-'));
  const files = new Map([
    ['root.png', Buffer.from('root image')],
    ['users/avatar.png', Buffer.from('nested image')],
    ['users/a?b#c%25.png', Buffer.from('odd name')],
  ]);
  const storageDumpSql = [
    'SET statement_timeout = 0;',
    'COPY "storage"."objects" ("id", "bucket_id", "name", "created_at", "metadata") FROM stdin;',
    'root-id\tavatars\troot.png\t2026-01-01 00:00:00+00\t{"mimetype": "image/png"}',
    'nested-id\tavatars\tusers/avatar.png\t2026-01-01 00:00:00+00\t\\N',
    'odd-id\tavatars\tusers/a?b#c%25.png\t2026-01-01 00:00:00+00\t\\N',
    'unsafe-id\tavatars\tusers/../other/avatar.png\t2026-01-01 00:00:00+00\t\\N',
    'missing-id\tavatars\tusers/MISSING\\tname.png\t2026-01-01 00:00:00+00\t\\N',
    '\\.',
    '',
  ].join('\n');
  const requested = [];
  const fakeClient = {
    storage: {
      listBuckets: async () => ({
        data: [{ id: 'avatars', name: 'avatars', public: true }],
        error: null,
      }),
      from: () => ({
        list: async () => {
          throw new Error('Folders must not be listed through the API.');
        },
        download: async (encodedName) => {
          requested.push(encodedName);
          const file = files.get(decodeURIComponent(encodedName));
          return file
            ? { data: new Blob([file]), error: null }
            : { data: null, error: { message: 'Object not found' } };
        },
      }),
    },
  };
  try {
    const manifest = await backupStorageObjects({
      outputRoot: root,
      storageDumpSql,
      client: fakeClient,
      log: () => undefined,
    });
    assert.deepEqual(manifest.objects.map((item) => item.name).sort(), [
      'root.png',
      'users/a?b#c%25.png',
      'users/avatar.png',
    ]);
    assert.ok(requested.includes('users/a%3Fb%23c%2525.png'));
    assert.deepEqual(manifest.skippedObjects, [
      {
        bucketId: 'avatars',
        name: 'users/../other/avatar.png',
        reason: 'unsafe_name',
      },
      {
        bucketId: 'avatars',
        name: 'users/MISSING\tname.png',
        reason: 'download_failed',
      },
    ]);
    for (const object of manifest.objects) {
      assert.deepEqual(
        await readFile(path.join(root, object.archivePath)),
        files.get(object.name)
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('storage dump parsing rejects a dump without storage objects', () => {
  assert.throws(
    () => parseStorageObjectsFromDump('SET statement_timeout = 0;\n'),
    /no storage.objects data/
  );
});

test('backup target binds API and database credentials to one project', () => {
  assert.deepEqual(
    resolveProjectTarget(
      'https://abc123.supabase.co',
      'postgresql://postgres:password@db.abc123.supabase.co:5432/postgres',
      'abc123'
    ),
    { projectRef: 'abc123', isLocal: false }
  );
  assert.deepEqual(
    resolveProjectTarget(
      'http://127.0.0.1:54321',
      'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
      'local'
    ),
    { projectRef: 'local', isLocal: true }
  );
  assert.throws(
    () =>
      resolveProjectTarget(
        'https://different.supabase.co',
        'postgresql://postgres:password@db.abc123.supabase.co:5432/postgres',
        'abc123'
      ),
    /does not match/
  );
});

test('backup encryption key has a minimum length', () => {
  assert.throws(() => assertEncryptionKey('too-short'), /at least 24/);
  assert.doesNotThrow(() => assertEncryptionKey('long-enough-test-password'));
});
