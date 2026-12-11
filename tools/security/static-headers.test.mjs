// Paths that skip the Worker get the SPA index.html for missing files, so they
// must refuse framing through apps/tickist-web/public/_headers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('every path that bypasses the Worker refuses framing', () => {
  const wrangler = fs.readFileSync('wrangler.toml', 'utf8');
  const bypassed = [...wrangler.matchAll(/"!(\/[^"]+)"/g)].map(
    (match) => match[1]
  );
  assert.ok(bypassed.length > 0);

  const blocks = new Map();
  let current = null;
  for (const line of fs
    .readFileSync('apps/tickist-web/public/_headers', 'utf8')
    .split('\n')) {
    if (line.startsWith('/')) {
      current = line.trim();
      blocks.set(current, []);
    } else if (current && line.startsWith('  ')) {
      blocks.get(current).push(line.trim());
    }
  }

  for (const path of bypassed) {
    const headers = blocks.get(path) ?? [];
    assert.ok(headers.includes('X-Frame-Options: DENY'), path);
    assert.ok(
      headers.includes("Content-Security-Policy: frame-ancestors 'none'"),
      path
    );
    assert.ok(headers.includes('X-Content-Type-Options: nosniff'), path);
  }
});
