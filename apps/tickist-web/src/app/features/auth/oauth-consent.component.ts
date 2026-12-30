import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  afterNextRender,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { SUPABASE_CLIENT } from '../../config/supabase.provider';

interface OAuthAuthorizationDetails {
  authorization_id: string;
  redirect_uri: string;
  client: { id: string; name: string; uri: string; logo_uri: string };
  user: { id: string; email: string };
  scope: string;
}

// Supabase Auth issues opaque identifiers; anything else (for example `../`
// or `?`) would change which URL the SDK requests.
const AUTHORIZATION_ID = /^[A-Za-z0-9_-]{1,128}$/;

// OAuth clients may use custom schemes (native apps), but never schemes that
// run code or embed content.
const BLOCKED_REDIRECT_SCHEMES = new Set([
  'javascript:',
  'data:',
  'vbscript:',
  'blob:',
  'file:',
]);

export function safeRedirectUrl(
  value: string | null | undefined
): string | null {
  if (!value) return null;

  try {
    const url = new URL(value);

    return BLOCKED_REDIRECT_SCHEMES.has(url.protocol) ? null : url.href;
  } catch {
    return null;
  }
}

/** The part of the redirect URI people can check: origin, or the scheme. */
export function redirectTarget(value: string): string {
  try {
    const url = new URL(value);

    return url.origin !== 'null' ? url.origin : `${url.protocol}//${url.host}`;
  } catch {
    return value;
  }
}

@Component({
  selector: 'app-oauth-consent',
  templateUrl: './oauth-consent.component.html',
  styleUrl: './oauth-consent.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OAuthConsentComponent {
  private readonly route = inject(ActivatedRoute);
  private readonly supabase = inject(SUPABASE_CLIENT);
  private readonly document = inject(DOCUMENT);

  readonly details = signal<OAuthAuthorizationDetails | null>(null);
  readonly loading = signal(true);
  readonly deciding = signal(false);
  readonly error = signal<string | null>(null);
  private readonly authorizationId = validAuthorizationId(
    this.route.snapshot.queryParamMap.get('authorization_id') ??
      this.route.snapshot.queryParamMap.get('authorizationId')
  );

  readonly redirectTarget = redirectTarget;

  constructor() {
    afterNextRender(() => void this.load());
  }

  async decide(action: 'approve' | 'deny'): Promise<void> {
    if (!this.supabase || !this.authorizationId || this.deciding()) return;
    this.deciding.set(true);
    this.error.set(null);

    const response =
      action === 'approve'
        ? await this.supabase.auth.oauth.approveAuthorization(
            this.authorizationId,
            { skipBrowserRedirect: true }
          )
        : await this.supabase.auth.oauth.denyAuthorization(
            this.authorizationId,
            { skipBrowserRedirect: true }
          );

    const redirect = safeRedirectUrl(response.data?.redirect_url);

    if (response.error || !redirect) {
      this.error.set(response.error?.message ?? 'OAuth redirect is missing.');
      this.deciding.set(false);

      return;
    }

    this.document.location.assign(redirect);
  }

  private async load(): Promise<void> {
    if (!this.supabase) {
      this.error.set('Supabase is not configured.');
      this.loading.set(false);

      return;
    }

    if (!this.authorizationId) {
      this.error.set('Missing or invalid authorization_id.');
      this.loading.set(false);

      return;
    }

    const { data, error } =
      await this.supabase.auth.oauth.getAuthorizationDetails(
        this.authorizationId
      );

    if (error || !data) {
      this.error.set(error?.message ?? 'Authorization request was not found.');
      this.loading.set(false);

      return;
    }

    if ('redirect_url' in data) {
      const redirect = safeRedirectUrl(data.redirect_url);

      if (redirect) {
        this.document.location.assign(redirect);
      } else {
        this.error.set('OAuth redirect is invalid.');
        this.loading.set(false);
      }

      return;
    }

    this.details.set(data);
    this.loading.set(false);
  }
}

function validAuthorizationId(value: string | null): string | null {
  return value && AUTHORIZATION_ID.test(value) ? value : null;
}
