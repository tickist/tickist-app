import type { ProfileMetadata } from '../../config/profile-metadata';
import { Injectable, inject } from '@angular/core';
import type { AuthResponse } from '@supabase/supabase-js';
import { SUPABASE_CLIENT } from '../../config/supabase.provider';
import { SupabaseSessionService } from './supabase-session.service';
import { rememberEmailLinkRequest } from './email-link-requests';

export interface SignInPayload {
  email: string;
  password: string;
  captchaToken?: string | null;
}

export interface SignUpPayload {
  email: string;
  password: string;
  timezone: string;
  legalVersion: string;
  termsAccepted: boolean;
  captchaToken?: string | null;
}

export interface ChangePasswordPayload {
  currentPassword: string;
  newPassword: string;
  captchaToken?: string | null;
}

@Injectable({
  providedIn: 'root',
})
export class SupabaseAuthService {
  private readonly supabase = inject(SUPABASE_CLIENT, { optional: true });
  private readonly session = inject(SupabaseSessionService);

  private ensureClient() {
    if (!this.supabase) {
      throw new Error(
        'Supabase is not configured. Provide NG_APP_SUPABASE_URL and NG_APP_SUPABASE_PUBLISHABLE_KEY.'
      );
    }

    return this.supabase;
  }

  async signInWithPassword(payload: SignInPayload): Promise<AuthResponse> {
    const client = this.ensureClient();

    const response = await client.auth.signInWithPassword({
      email: payload.email,
      password: payload.password,
      options: { captchaToken: payload.captchaToken ?? undefined },
    });

    if (response.error) {
      this.session.clearSession();
    } else {
      this.session.clearPasswordRecoveryPending();
    }

    return response;
  }

  async signUpWithPassword(payload: SignUpPayload): Promise<AuthResponse> {
    if (!payload.termsAccepted || !payload.legalVersion.trim()) {
      throw new Error('Accept the Terms of Service before registration.');
    }

    const client = this.ensureClient();

    const response = await client.auth.signUp({
      email: payload.email,
      password: payload.password,
      options: {
        captchaToken: payload.captchaToken ?? undefined,
        data: {
          timezone: normalizeBrowserTimezone(payload.timezone),
          legal_version: payload.legalVersion,
          terms_accepted: payload.termsAccepted,
        },
      },
    });

    if (!response.error) {
      rememberEmailLinkRequest(payload.email);
    }

    return response;
  }

  async sendPasswordReset(
    email: string,
    captchaToken?: string | null
  ): Promise<void> {
    const client = this.ensureClient();
    const redirectTo = this.getPasswordResetRedirectTo();

    const { error } = await client.auth.resetPasswordForEmail(email, {
      redirectTo,
      captchaToken: captchaToken ?? undefined,
    });

    if (error) {
      throw error;
    }

    rememberEmailLinkRequest(email);
  }

  async updatePassword(password: string): Promise<void> {
    const client = this.ensureClient();
    const { error } = await client.auth.updateUser({ password });

    if (error) {
      throw error;
    }
  }

  async changePasswordWithCurrentPassword(
    payload: ChangePasswordPayload
  ): Promise<void> {
    const client = this.ensureClient();
    const email = this.session.user()?.email?.trim();

    if (!email) {
      throw new Error('You must be signed in.');
    }

    const verification = await client.auth.signInWithPassword({
      email,
      password: payload.currentPassword,
      options: { captchaToken: payload.captchaToken ?? undefined },
    });

    if (verification.error) {
      throw new Error('Current password is incorrect.');
    }

    // Supabase Auth verifies current_password itself, so the browser check
    // above is not the only barrier for a holder of the access token.
    const { error } = await client.auth.updateUser({
      password: payload.newPassword,
      current_password: payload.currentPassword,
    });

    if (error) {
      throw error;
    }
  }

  async updateProfileMetadata(patch: {
    [K in keyof ProfileMetadata]?: string | null;
  }): Promise<void> {
    const client = this.ensureClient();
    const { error } = await client.auth.updateUser({ data: patch });

    if (error) {
      throw error;
    }

    await this.session.refreshUser();
  }

  async signOut(): Promise<void> {
    await this.session.signOut();
  }

  private getPasswordResetRedirectTo(): string {
    if (typeof window === 'undefined') {
      return 'http://localhost:4200/auth/update-password';
    }

    return `${window.location.origin}/auth/update-password`;
  }
}

export function resolveBrowserTimezone(): string {
  try {
    return normalizeBrowserTimezone(
      Intl.DateTimeFormat().resolvedOptions().timeZone
    );
  } catch {
    return 'Europe/Warsaw';
  }
}

function normalizeBrowserTimezone(value: string): string {
  const timezone = value.trim();

  if (!timezone) {
    return 'Europe/Warsaw';
  }

  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format();

    return timezone;
  } catch {
    return 'Europe/Warsaw';
  }
}
