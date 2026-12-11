import { Injectable, PLATFORM_ID, inject, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { NavigationEnd, Router } from '@angular/router';
import { filter, take } from 'rxjs';
import { SUPABASE_CLIENT } from '../../config/supabase.provider';
import { SupabaseSessionService } from './supabase-session.service';

export const ACCOUNT_SWITCH_PATH = '/auth/switch-account';

export interface AccountSwitchRequest {
  /** The signed-in account, or null when nobody is signed in. */
  readonly currentEmail: string | null;
  /** The link's account, or null when Supabase Auth cannot confirm it. */
  readonly linkEmail: string | null;
}

interface LinkUser {
  readonly id: string;
  readonly email: string | null;
}

interface CallbackTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly recovery: boolean;
}

// Email links (sign-up confirmation, password recovery) carry a session in the
// URL fragment. The Supabase client does not apply it automatically
// (detectSessionInUrl is off), so a link for another account never silently
// replaces the signed-in session: the user is asked first. A signed-out visitor
// is asked too, with the link's account shown, so someone else's link cannot
// sign them in unnoticed. The link's account is read from Supabase Auth, never
// from unverified token claims.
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

    if (current && linkUser?.id === current.id) {
      await this.apply(tokens, current.id);

      return;
    }

    this.pendingTokens = tokens;
    this.switchRequest.set({
      currentEmail: current ? current.email ?? '' : null,
      linkEmail: linkUser?.email ?? null,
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
  };
}
