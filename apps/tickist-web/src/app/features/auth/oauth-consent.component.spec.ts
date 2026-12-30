import { TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { describe, expect, test, vi } from 'vitest';
import { SUPABASE_CLIENT } from '../../config/supabase.provider';
import {
  OAuthConsentComponent,
  redirectTarget,
  safeRedirectUrl,
} from './oauth-consent.component';

describe('OAuthConsentComponent', () => {
  test('denies the authorization request through Supabase OAuth', async () => {
    const denyAuthorization = vi.fn(async () => ({
      data: null,
      error: { message: 'Authorization denied.' },
    }));

    TestBed.configureTestingModule({
      imports: [OAuthConsentComponent],
      providers: [
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              queryParamMap: {
                get: (name: string) =>
                  name === 'authorization_id' ? 'authorization-1' : null,
              },
            },
          },
        },
        {
          provide: SUPABASE_CLIENT,
          useValue: {
            auth: {
              oauth: {
                denyAuthorization,
              },
            },
          },
        },
      ],
    }).overrideComponent(OAuthConsentComponent, { set: { template: '' } });

    const component = TestBed.createComponent(
      OAuthConsentComponent
    ).componentInstance;

    await component.decide('deny');

    expect(denyAuthorization).toHaveBeenCalledWith('authorization-1', {
      skipBrowserRedirect: true,
    });
    expect(component.error()).toBe('Authorization denied.');
  });

  test('does not request details for an authorization id that changes the path', async () => {
    const getAuthorizationDetails = vi.fn();

    TestBed.configureTestingModule({
      imports: [OAuthConsentComponent],
      providers: [
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              queryParamMap: {
                get: (name: string) =>
                  name === 'authorization_id'
                    ? '../../storage/v1/object/public/avatars/x?'
                    : null,
              },
            },
          },
        },
        {
          provide: SUPABASE_CLIENT,
          useValue: { auth: { oauth: { getAuthorizationDetails } } },
        },
      ],
    }).overrideComponent(OAuthConsentComponent, { set: { template: '' } });

    const fixture = TestBed.createComponent(OAuthConsentComponent);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(getAuthorizationDetails).not.toHaveBeenCalled();
    expect(fixture.componentInstance.error()).toBe(
      'Missing or invalid authorization_id.'
    );
  });

  test('allows web and app redirects but not script or data URLs', () => {
    expect(safeRedirectUrl('https://client.example/cb?code=1')).toBe(
      'https://client.example/cb?code=1'
    );
    expect(safeRedirectUrl('cursor://callback?code=1')).toBe(
      'cursor://callback?code=1'
    );
    expect(safeRedirectUrl('javascript:alert(1)')).toBeNull();
    expect(safeRedirectUrl('data:text/html,x')).toBeNull();
    expect(safeRedirectUrl('not a url')).toBeNull();
  });

  test('shows where the authorization is sent', () => {
    expect(redirectTarget('https://client.example/oauth/callback')).toBe(
      'https://client.example'
    );
    expect(redirectTarget('http://127.0.0.1:3334/cb')).toBe(
      'http://127.0.0.1:3334'
    );
  });
});
