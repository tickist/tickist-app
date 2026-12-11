import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';

const DOWNLOAD_ATTEMPTS = 3;

function failOnError(error, context) {
  if (error) throw new Error(`${context}: ${error.message}`);
}

async function withRetry(operation, context) {
  let lastError;
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt < DOWNLOAD_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
      }
    }
  }
  throw new Error(
    `${context}: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`
  );
}

const COPY_ESCAPES = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };

function unescapeCopyValue(value) {
  if (value === '\\N') return null;
  return value.replace(
    /\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}|.)/g,
    (_match, code) => {
      if (code[0] === 'x')
        return String.fromCharCode(parseInt(code.slice(1), 16));
      if (/^[0-7]/.test(code)) return String.fromCharCode(parseInt(code, 8));
      return COPY_ESCAPES[code] ?? code;
    }
  );
}

// Exact object names come from the storage.objects rows of the database dump.
// Listing folders through the Storage API matches prefixes case-insensitively
// and with wildcards, and users choose how many folders they create.
export function parseStorageObjectsFromDump(sql) {
  const lines = sql.split('\n');
  const start = lines.findIndex((line) =>
    line.startsWith('COPY "storage"."objects" (')
  );
  if (start === -1) {
    throw new Error('The storage dump has no storage.objects data.');
  }
  const columns = /\((.*)\) FROM stdin;$/
    .exec(lines[start])?.[1]
    ?.split(', ')
    .map((column) => column.replace(/^"|"$/g, ''));
  if (!columns?.includes('bucket_id') || !columns.includes('name')) {
    throw new Error('The storage.objects dump has an unexpected header.');
  }
  const objects = [];
  for (const line of lines.slice(start + 1)) {
    if (line === '\\.') return objects;
    const values = line.split('\t').map(unescapeCopyValue);
    const row = Object.fromEntries(
      columns.map((column, index) => [column, values[index] ?? null])
    );
    let metadata = null;
    try {
      metadata = row.metadata ? JSON.parse(row.metadata) : null;
    } catch {
      metadata = null;
    }
    objects.push({
      bucketId: row.bucket_id,
      name: row.name,
      metadata,
      created_at: row.created_at,
      updated_at: row.updated_at,
      last_accessed_at: row.last_accessed_at,
    });
  }
  throw new Error('The storage.objects dump is not terminated.');
}

// Storage builds the download URL from the name as given, so `?`, `#` and
// `%` must be encoded or they would address a different object.
function downloadPath(name) {
  return name.split('/').map(encodeURIComponent).join('/');
}

// URL handling normalises `.` and `..` segments away, so such a name could
// download a different object; it is recorded as skipped instead.
const UNSAFE_OBJECT_NAME = /(^|\/)\.\.?(\/|$)/;

export async function backupStorageObjects({
  supabaseUrl,
  serviceRoleKey,
  outputRoot,
  storageDumpSql,
  client: providedClient,
  log = console.log,
}) {
  const dumpedObjects = parseStorageObjectsFromDump(storageDumpSql);
  const client =
    providedClient ??
    createClient(supabaseUrl, serviceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
      },
    });
  const { data: buckets, error: bucketError } =
    await client.storage.listBuckets();
  failOnError(bucketError, 'Could not list storage buckets');
  const objectsRoot = path.join(outputRoot, 'objects');
  await mkdir(objectsRoot, { recursive: true, mode: 0o700 });
  const manifest = {
    version: 1,
    buckets: [],
    objects: [],
    skippedObjects: [],
    totalBytes: 0,
  };
  for (const bucket of buckets ?? []) {
    manifest.buckets.push({
      id: bucket.id,
      name: bucket.name,
      public: bucket.public,
      fileSizeLimit: bucket.file_size_limit ?? null,
      allowedMimeTypes: bucket.allowed_mime_types ?? null,
      createdAt: bucket.created_at ?? null,
      updatedAt: bucket.updated_at ?? null,
    });
    const objects = dumpedObjects.filter(
      (object) => object.bucketId === bucket.id
    );
    for (const object of objects) {
      if (UNSAFE_OBJECT_NAME.test(object.name)) {
        manifest.skippedObjects.push({
          bucketId: bucket.id,
          name: object.name,
          reason: 'unsafe_name',
        });
        continue;
      }
      const archiveId = createHash('sha256')
        .update(`${bucket.id}\0${object.name}`)
        .digest('hex');
      const archivePath = `objects/${archiveId}.bin`;
      const targetPath = path.join(outputRoot, archivePath);
      let blob;
      try {
        blob = await withRetry(async () => {
          const { data, error } = await client.storage
            .from(bucket.id)
            .download(downloadPath(object.name));
          failOnError(error, `Could not download ${bucket.id}/${object.name}`);
          if (!data) throw new Error('Storage download returned no data.');
          return data;
        }, `Could not download ${bucket.id}/${object.name}`);
      } catch {
        // One object must not discard the database and Auth dumps.
        manifest.skippedObjects.push({
          bucketId: bucket.id,
          name: object.name,
          reason: 'download_failed',
        });
        continue;
      }
      const content = Buffer.from(await blob.arrayBuffer());
      await writeFile(targetPath, content, { flag: 'wx', mode: 0o600 });
      const sha256 = createHash('sha256').update(content).digest('hex');
      manifest.totalBytes += content.length;
      manifest.objects.push({
        bucketId: bucket.id,
        name: object.name,
        archivePath,
        size: content.length,
        sha256,
        contentType:
          object.metadata?.mimetype ?? object.metadata?.contentType ?? null,
        cacheControl:
          object.metadata?.cacheControl ??
          object.metadata?.cache_control ??
          null,
        createdAt: object.created_at ?? null,
        updatedAt: object.updated_at ?? null,
        lastAccessedAt: object.last_accessed_at ?? null,
      });
    }
    log(`Storage ${bucket.id}: ${objects.length} object(s).`);
  }
  if (manifest.skippedObjects.length) {
    log(
      `Storage: skipped ${manifest.skippedObjects.length} object(s) with unsafe names or failed downloads; see manifest.`
    );
  }
  await writeFile(
    path.join(outputRoot, 'manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
    { flag: 'wx', mode: 0o600 }
  );
  return manifest;
}
