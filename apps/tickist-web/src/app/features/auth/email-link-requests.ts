import { z } from 'zod';

// Remembers, in this browser only, the addresses it asked Supabase Auth to
// email a link to (sign-up confirmation, password reset). A link for such an
// address was requested here, so it is applied without a question. A link
// nobody here asked for (another device, or someone else's sign-up with this
// address) is confirmed by the person first.
const STORAGE_KEY = 'tickist.emailLinkRequests';

const LIFETIME_MS = 2 * 24 * 60 * 60 * 1000;

const MAX_ENTRIES = 10;

// Expiry time per address; an unreadable one counts as already expired.
const RequestsSchema = z.record(z.string(), z.number().catch(0));

type Requests = z.infer<typeof RequestsSchema>;

export function rememberEmailLinkRequest(
  email: string,
  now = Date.now()
): void {
  const key = normalise(email);

  if (!key) return;

  const entries = Object.entries(read(now))
    .filter(([address]) => address !== key)
    .sort(([, a], [, b]) => b - a)
    .slice(0, MAX_ENTRIES - 1);

  write({ ...Object.fromEntries(entries), [key]: now + LIFETIME_MS });
}

/** True once for an address this browser requested a link for. */
export function takeEmailLinkRequest(email: string, now = Date.now()): boolean {
  const key = normalise(email);
  const requests = read(now);
  const found = Boolean(key && requests[key]);

  if (found) {
    delete requests[key];
    write(requests);
  }

  return found;
}

function normalise(email: string): string {
  return email.trim().toLowerCase();
}

function read(now: number): Requests {
  try {
    const requests = RequestsSchema.parse(
      JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? '{}')
    );

    return Object.fromEntries(
      Object.entries(requests).filter(([, expiresAt]) => expiresAt > now)
    );
  } catch {
    return {};
  }
}

function write(requests: Requests): void {
  try {
    if (Object.keys(requests).length === 0) {
      globalThis.localStorage?.removeItem(STORAGE_KEY);
    } else {
      globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(requests));
    }
  } catch {
    // Storage may be unavailable; the link is then confirmed by the person.
  }
}
