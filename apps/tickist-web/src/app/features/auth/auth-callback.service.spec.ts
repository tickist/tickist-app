import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SUPABASE_CLIENT } from '../../config/supabase.provider';
import { AuthCallbackService } from './auth-callback.service';
import { rememberEmailLinkRequest } from './email-link-requests';
import { SupabaseSessionService } from './supabase-session.service';

describe('AuthCallbackService', () => {
  let service: AuthCallbackService;
  let currentUser: { id: string; email: string } | null;
  let setSession: ReturnType<typeof vi.fn>;
  let signOut: ReturnType<typeof vi.fn>;
  let getUser: ReturnType<typeof vi.fn>;
  let rpc: ReturnType<typeof vi.fn>;

  const session = {
    markPasswordRecoveryPending: vi.fn(),
    clearSession: vi.fn(),
  };

  beforeEach(async () => {
    currentUser = null;
    // Supabase Auth verifies the signature; fixture tokens are valid unless
    // marked forged, and the resulting session belongs to their subject.
    getUser = vi.fn(async (accessToken: string) =>
      accessToken.includes('forged')
        ? { data: { user: null }, error: { message: 'invalid JWT' } }
        : {
            data: {
              user: {
                id: subject(accessToken),
                email: `${subject(accessToken)}@tickist.dev`,
              },
            },
            error: null,
          }
    );
    setSession = vi.fn(async (tokens: { access_token: string }) => ({
      data: { session: { user: { id: subject(tokens.access_token) } } },
      error: null,
    }));
    signOut = vi.fn(async () => ({ error: null }));
    rpc = vi.fn(async () => ({ data: null, error: null }));
    localStorage.clear();
    session.markPasswordRecoveryPending.mockClear();
    session.clearSession.mockClear();
    window.history.replaceState({}, '', '/');

    await TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: SupabaseSessionService, useValue: session },
        {
          provide: SUPABASE_CLIENT,
          useValue: {
            rpc,
            auth: {
              getSession: vi.fn(async () => ({
                data: { session: currentUser ? { user: currentUser } : null },
              })),
              getUser,
              setSession,
              signOut,
            },
          },
        },
      ],
    }).compileComponents();

    service = TestBed.inject(AuthCallbackService);
  });

  it('ignores URLs without link credentials', async () => {
    window.history.replaceState({}, '', '/auth/update-password#type=recovery');

    await service.consumeCallbackUrl();

    expect(setSession).not.toHaveBeenCalled();
    expect(session.markPasswordRecoveryPending).not.toHaveBeenCalled();
    expect(window.location.hash).toBe('#type=recovery');
  });

  it('asks a signed-out visitor first, naming the link account, and clears the URL', async () => {
    openLink('/', token('user-1'), 'signup');

    await service.consumeCallbackUrl();

    expect(setSession).not.toHaveBeenCalled();
    expect(window.location.hash).toBe('');
    expect(service.accountSwitch()).toEqual({
      currentEmail: null,
      linkEmail: 'user-1@tickist.dev',
      unexpectedSignup: true,
    });

    await expect(service.continueWithLinkAccount()).resolves.toBe(true);
    expect(setSession).toHaveBeenCalledWith({
      access_token: token('user-1'),
      refresh_token: 'refresh',
    });
    expect(service.accountSwitch()).toBeNull();
  });

  it('applies a link this browser requested without asking', async () => {
    rememberEmailLinkRequest('user-1@tickist.dev');
    openLink('/', token('user-1'), 'signup');

    await service.consumeCallbackUrl();

    expect(setSession).toHaveBeenCalledOnce();
    expect(service.accountSwitch()).toBeNull();
  });

  it('asks without the sign-up question for a recovery link from another device', async () => {
    openLink('/auth/update-password', token('user-1'), 'recovery');

    await service.consumeCallbackUrl();

    expect(service.accountSwitch()).toEqual({
      currentEmail: null,
      linkEmail: 'user-1@tickist.dev',
      unexpectedSignup: false,
    });
  });

  it('removes the sign-up password when the person did not sign up', async () => {
    openLink('/', token('user-1'), 'signup');
    await service.consumeCallbackUrl();

    await expect(service.secureUnexpectedSignup()).resolves.toBe(true);

    expect(setSession).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledWith('disown_signup_password');
    expect(session.markPasswordRecoveryPending).toHaveBeenCalledOnce();
  });

  it('signs out when the sign-up password cannot be removed', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'too old' } });
    openLink('/', token('user-1'), 'signup');
    await service.consumeCallbackUrl();

    await expect(service.secureUnexpectedSignup()).resolves.toBe(false);

    expect(signOut).toHaveBeenLastCalledWith({ scope: 'local' });
    expect(session.markPasswordRecoveryPending).not.toHaveBeenCalled();
  });

  it('a signed-out visitor who cancels is not signed in', async () => {
    openLink('/auth/update-password', token('attacker'), 'recovery');

    await service.consumeCallbackUrl();
    service.cancelAccountSwitch();

    expect(setSession).not.toHaveBeenCalled();
    expect(session.markPasswordRecoveryPending).not.toHaveBeenCalled();
  });

  it('applies a link for the signed-in account without asking', async () => {
    currentUser = { id: 'user-1', email: 'one@tickist.dev' };
    openLink('/auth/update-password', token('user-1'), 'recovery');

    await service.consumeCallbackUrl();

    expect(setSession).toHaveBeenCalledOnce();
    expect(session.markPasswordRecoveryPending).toHaveBeenCalledOnce();
  });

  it('asks before a link replaces a different signed-in account', async () => {
    currentUser = { id: 'user-1', email: 'one@tickist.dev' };
    openLink('/', token('attacker'), 'signup');

    await service.consumeCallbackUrl();

    expect(setSession).not.toHaveBeenCalled();
    expect(service.accountSwitch()).toEqual({
      currentEmail: 'one@tickist.dev',
      linkEmail: 'attacker@tickist.dev',
      unexpectedSignup: true,
    });
    expect(window.location.hash).toBe('');
  });

  it('treats an unreadable token as another account', async () => {
    currentUser = { id: 'user-1', email: 'one@tickist.dev' };
    openLink('/', 'not-a-jwt', 'signup');

    await service.consumeCallbackUrl();

    expect(setSession).not.toHaveBeenCalled();
    expect(service.accountSwitch()).not.toBeNull();
  });

  it('signs out locally before applying a confirmed switch', async () => {
    currentUser = { id: 'user-1', email: 'one@tickist.dev' };
    openLink('/auth/update-password', token('user-2'), 'recovery');
    await service.consumeCallbackUrl();

    const applied = await service.continueWithLinkAccount();

    expect(applied).toBe(true);
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(setSession).toHaveBeenCalledOnce();
    expect(session.markPasswordRecoveryPending).toHaveBeenCalledOnce();
    expect(service.accountSwitch()).toBeNull();
  });

  it('drops the link credentials when the user stays signed in', async () => {
    currentUser = { id: 'user-1', email: 'one@tickist.dev' };
    openLink('/', token('user-2'), 'signup');
    await service.consumeCallbackUrl();

    service.cancelAccountSwitch();

    expect(await service.continueWithLinkAccount()).toBe(false);
    expect(signOut).not.toHaveBeenCalled();
    expect(setSession).not.toHaveBeenCalled();
  });

  it('asks when a token claims the signed-in account but fails verification', async () => {
    currentUser = { id: 'user-1', email: 'one@tickist.dev' };
    openLink('/', token('user-1', 'forged'), 'recovery');

    await service.consumeCallbackUrl();

    expect(getUser).toHaveBeenCalledWith(token('user-1', 'forged'));
    expect(setSession).not.toHaveBeenCalled();
    expect(service.accountSwitch()).not.toBeNull();
  });

  it('signs out instead of keeping a session for another account', async () => {
    currentUser = { id: 'user-1', email: 'one@tickist.dev' };
    setSession.mockResolvedValueOnce({
      data: { session: { user: { id: 'attacker' } } },
      error: null,
    });
    openLink('/auth/update-password', token('user-1'), 'recovery');

    await service.consumeCallbackUrl();

    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(session.clearSession).toHaveBeenCalledOnce();
    expect(session.markPasswordRecoveryPending).not.toHaveBeenCalled();
  });

  it('does not mark recovery when the link session is rejected', async () => {
    setSession.mockResolvedValueOnce({
      data: { session: null },
      error: { message: 'expired' },
    });
    openLink('/auth/update-password', token('user-1'), 'recovery');

    await service.consumeCallbackUrl();
    await expect(service.continueWithLinkAccount()).resolves.toBe(false);

    expect(session.markPasswordRecoveryPending).not.toHaveBeenCalled();
  });
});

function openLink(path: string, accessToken: string, type: string): void {
  window.history.replaceState(
    {},
    '',
    `${path}#access_token=${accessToken}&refresh_token=refresh&type=${type}`
  );
}

function token(sub: string, signature = 'signature'): string {
  const claims = btoa(JSON.stringify({ sub, aud: 'authenticated' }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

  return `header.${claims}.${signature}`;
}

function subject(accessToken: string): string {
  const claims = (accessToken.split('.')[1] ?? '')
    .replace(/-/g, '+')
    .replace(/_/g, '/');

  try {
    const parsed: unknown = JSON.parse(atob(claims));

    return typeof parsed === 'object' && parsed !== null && 'sub' in parsed
      ? String(parsed.sub)
      : '';
  } catch {
    return '';
  }
}
