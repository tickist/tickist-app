import { beforeEach, describe, expect, it } from 'vitest';
import {
  rememberEmailLinkRequest,
  takeEmailLinkRequest,
} from './email-link-requests';

describe('email link requests', () => {
  beforeEach(() => localStorage.clear());

  it('recognises a requested address once, ignoring case', () => {
    rememberEmailLinkRequest(' Person@Example.com ');

    expect(takeEmailLinkRequest('person@example.com')).toBe(true);
    expect(takeEmailLinkRequest('person@example.com')).toBe(false);
  });

  it('does not recognise addresses this browser never asked for', () => {
    rememberEmailLinkRequest('person@example.com');

    expect(takeEmailLinkRequest('other@example.com')).toBe(false);
  });

  it('forgets requests after two days', () => {
    const now = Date.now();
    rememberEmailLinkRequest('person@example.com', now);

    expect(
      takeEmailLinkRequest('person@example.com', now + 3 * 24 * 3600 * 1000)
    ).toBe(false);
  });

  it('keeps valid requests beside a damaged one', () => {
    localStorage.setItem(
      'tickist.emailLinkRequests',
      JSON.stringify({ 'bad@example.com': 'soon', 'good@example.com': 2000 })
    );
    expect(takeEmailLinkRequest('bad@example.com', 1000)).toBe(false);
    expect(takeEmailLinkRequest('good@example.com', 1000)).toBe(true);
  });

  it('ignores damaged storage', () => {
    localStorage.setItem('tickist.emailLinkRequests', '{not json');

    expect(takeEmailLinkRequest('person@example.com')).toBe(false);
  });
});
