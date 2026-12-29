import { Injectable, PLATFORM_ID, inject, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { NavigationEnd, Router } from '@angular/router';
import { filter, take } from 'rxjs';
import { SUPABASE_CLIENT } from '../../config/supabase.provider';
import { SupabaseSessionService } from './supabase-session.service';
import { takeEmailLinkRequest } from './email-link-requests';

export const ACCOUNT_SWITCH_PATH = '/auth/switch-account';

export interface AccountSwitchRequest {
  /** The signed-in account, or null when nobody is signed in. */
  readonly currentEmail: string | null;
  /** The link's account, or null when Supabase Auth cannot confirm it. */
  readonly linkEmail: string | null;
  /**
   * A sign-up confirmation this browser did not ask for: someone else may have
   * signed up with the address, so the person is asked whether it was them.
   */
  readonly unexpectedSignup: boolean;
}

interface LinkUser {
  readonly id: string;
  readonly email: string | null;
}

interface CallbackTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly recovery: boolean;
  readonly signup: boolean;
}

// Email links (sign-up confirmation, password recovery) carry a session in the
// URL fragment. The Supabase client does not apply it automatically
// (detectSessionInUrl is off), so a link for another account never silently
// replaces the signed-in session: the user is asked first. A signed-out visitor
// is asked too, with the link's account shown, so someone else's link cannot
// sign them in unnoticed, unless this browser requested the link itself. The
// link's account is read from Supabase Auth, never from unverified token
// claims. A sign-up confirmation this browser did not request asks whether the
// person created the account; if not, the sign-up password is removed.
@Injectable({ providedIn: 'root' })
export class AuthCallbackService {
  private readonly supabase = inject(SUPABASE_CLIENT, { optional: true });
  private readonly session = inject(SupabaseSessionService);
  private readonly router = inject(Router);
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));

  private pendingTokens: CallbackTokens | null = null;
  private readonly switchRequest = signal<AccountSwitchRequest | null>(null);

  readonly accountSwitch = this.switchRequest.asReadonly();

  async consumeCallbackUrl(): Promise<void> {
    if (!this.supabase || !this.isBrowser) {
      return;
    }

    const tokens = readCallbackTokens(window.location.hash);

    if (!tokens) {
      return;
    }

    // Keep the link credentials out of the address bar and browser history.
    window.history.replaceState(
      window.history.state,
      document.title,
      window.location.pathname + window.location.search
    );

    const { data } = await this.supabase.auth.getSession();
    const current = data.session?.user;

    const linkUser = await this.verifiedUser(tokens.accessToken);

    const requestedHere = linkUser?.email
      ? takeEmailLinkRequest(linkUser.email)
      : false;

    if (linkUser && (current ? linkUser.id === current.id : requestedHere)) {
      await this.apply(tokens, linkUser.id);

      return;
    }

    this.pendingTokens = tokens;
    this.switchRequest.set({
      currentEmail: current ? current.email ?? '' : null,
      linkEmail: linkUser?.email ?? null,
      unexpectedSignup: tokens.signup && !requestedHere,
    });
    this.openAccountSwitchAfterFirstNavigation();
  }

  async continueWithLinkAccount(): Promise<boolean> {
    const tokens = this.pendingTokens;
    this.cancelAccountSwitch();

    if (!this.supabase || !tokens) {
      return false;
    }

    await this.supabase.auth.signOut({ scope: 'local' });
    this.session.clearSession();

    return this.apply(tokens);
  }

  /**
   * For a sign-up the person did not make: signs in with the link, removes the
   * password chosen at sign-up and signs out every other session, then lets
   * the person set their own password. False when that was not possible; the
   * person is then signed out and can use password reset instead.
   */
  async secureUnexpectedSignup(): Promise<boolean> {
    if (!(await this.continueWithLinkAccount()) || !this.supabase) {
      return false;
    }

    const { error } = await this.supabase.rpc('disown_signup_password');

    if (error) {
      console.warn(
        '[Auth] Sign-up password could not be removed.',
        error.message
      );
      await this.supabase.auth.signOut({ scope: 'local' });
      this.session.clearSession();

      return false;
    }

    this.session.markPasswordRecoveryPending();

    return true;
  }

  cancelAccountSwitch(): void {
    this.pendingTokens = null;
    this.switchRequest.set(null);
  }

  private async verifiedUser(accessToken: string): Promise<LinkUser | null> {
    if (!this.supabase) {
      return null;
    }

    try {
      const { data, error } = await this.supabase.auth.getUser(accessToken);

      return error || !data.user
        ? null
        : { id: data.user.id, email: data.user.email ?? null };
    } catch {
      return null;
    }
  }

  private async apply(
    tokens: CallbackTokens,
    expectedUserId?: string
  ): Promise<boolean> {
    if (!this.supabase) {
      return false;
    }

    const { data, error } = await this.supabase.auth.setSession({
      access_token: tokens.accessToken,
      refresh_token: tokens.refreshToken,
    });

    if (error) {
      console.warn('[Auth] Email link could not be applied.', error.message);

      return false;
    }

    // The refresh token decides the resulting account; it must be the one
    // that was verified, or the switch was never confirmed.
    if (expectedUserId && data.session?.user.id !== expectedUserId) {
      await this.supabase.auth.signOut({ scope: 'local' });
      this.session.clearSession();
      console.warn('[Auth] Email link belonged to another account.');

      return false;
    }

    if (tokens.recovery) {
      this.session.markPasswordRecoveryPending();
    }

    return true;
  }

  private openAccountSwitchAfterFirstNavigation(): void {
    this.router.events
      .pipe(
        filter((event) => event instanceof NavigationEnd),
        take(1)
      )
      .subscribe(() => {
        void this.router.navigateByUrl(ACCOUNT_SWITCH_PATH, {
          replaceUrl: true,
        });
      });
  }
}

function readCallbackTokens(hash: string): CallbackTokens | null {
  const params = new URLSearchParams(
    hash.startsWith('#') ? hash.slice(1) : hash
  );

  const accessToken = params.get('access_token');
  const refreshToken = params.get('refresh_token');

  if (!accessToken || !refreshToken) {
    return null;
  }

  return {
    accessToken,
    refreshToken,
    recovery: params.get('type') === 'recovery',
    signup: params.get('type') === 'signup',
  };
}
