import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '@supabase/supabase-js';
import { SUPABASE_CLIENT } from '../../config/supabase.provider';
import { SupabaseAuthService } from './supabase-auth.service';
import { takeEmailLinkRequest } from './email-link-requests';
import { SupabaseSessionService } from './supabase-session.service';

describe('SupabaseAuthService changePasswordWithCurrentPassword', () => {
  let service: SupabaseAuthService;
  let signInWithPasswordMock: ReturnType<typeof vi.fn>;
  let resetPasswordForEmailMock: ReturnType<typeof vi.fn>;
  let signUpMock: ReturnType<typeof vi.fn>;
  let updateUserMock: ReturnType<typeof vi.fn>;
  let clearSessionMock: ReturnType<typeof vi.fn>;
  let clearPasswordRecoveryPendingMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    signInWithPasswordMock = vi.fn();
    resetPasswordForEmailMock = vi.fn();
    signUpMock = vi.fn();
    updateUserMock = vi.fn();
    clearSessionMock = vi.fn();
    clearPasswordRecoveryPendingMock = vi.fn();

    TestBed.configureTestingModule({
      providers: [
        SupabaseAuthService,
        {
          provide: SUPABASE_CLIENT,
          useValue: {
            auth: {
              resetPasswordForEmail: resetPasswordForEmailMock,
              signUp: signUpMock,
              signInWithPassword: signInWithPasswordMock,
              updateUser: updateUserMock,
            },
          },
        },
        {
          provide: SupabaseSessionService,
          useValue: {
            user: () => createUser(),
            clearSession: clearSessionMock,
            clearPasswordRecoveryPending: clearPasswordRecoveryPendingMock,
            refreshUser: vi.fn(async () => undefined),
            signOut: vi.fn(async () => undefined),
          },
        },
      ],
    });

    service = TestBed.inject(SupabaseAuthService);
  });

  it('sends password reset emails to the update-password screen', async () => {
    resetPasswordForEmailMock.mockResolvedValue({ error: null });

    await service.sendPasswordReset('user@tickist.dev');

    expect(resetPasswordForEmailMock).toHaveBeenCalledWith('user@tickist.dev', {
      redirectTo: `${window.location.origin}/auth/update-password`,
    });
  });

  it('forwards the captcha token to password reset requests', async () => {
    resetPasswordForEmailMock.mockResolvedValue({ error: null });

    await service.sendPasswordReset('user@tickist.dev', 'captcha-token');

    expect(resetPasswordForEmailMock).toHaveBeenCalledWith('user@tickist.dev', {
      redirectTo: `${window.location.origin}/auth/update-password`,
      captchaToken: 'captcha-token',
    });
  });

  it('stores the browser timezone in signup metadata', async () => {
    signUpMock.mockResolvedValue({ data: {}, error: null });

    await service.signUpWithPassword({
      email: 'user@tickist.dev',
      password: 'Password123!',
      timezone: 'Europe/Warsaw',
      legalVersion: 'test-v1',
      termsAccepted: true,
    });

    expect(signUpMock).toHaveBeenCalledWith({
      email: 'user@tickist.dev',
      password: 'Password123!',
      options: {
        data: {
          timezone: 'Europe/Warsaw',
          legal_version: 'test-v1',
          terms_accepted: true,
        },
      },
    });
  });

  it('remembers that this browser asked for the sign-up and reset links', async () => {
    localStorage.clear();
    signUpMock.mockResolvedValue({ data: {}, error: null });
    resetPasswordForEmailMock.mockResolvedValue({ error: null });

    await service.signUpWithPassword({
      email: 'New@tickist.dev',
      password: 'Password123!',
      timezone: 'Europe/Warsaw',
      legalVersion: 'test-v1',
      termsAccepted: true,
    });
    await service.sendPasswordReset('reset@tickist.dev');

    expect(takeEmailLinkRequest('new@tickist.dev')).toBe(true);
    expect(takeEmailLinkRequest('reset@tickist.dev')).toBe(true);
  });

  it('does not remember a sign-up that Supabase Auth refused', async () => {
    localStorage.clear();
    signUpMock.mockResolvedValue({ data: {}, error: { message: 'captcha' } });

    await service.signUpWithPassword({
      email: 'refused@tickist.dev',
      password: 'Password123!',
      timezone: 'Europe/Warsaw',
      legalVersion: 'test-v1',
      termsAccepted: true,
    });

    expect(takeEmailLinkRequest('refused@tickist.dev')).toBe(false);
  });

  it('falls back to Warsaw for an invalid signup timezone', async () => {
    signUpMock.mockResolvedValue({ data: {}, error: null });

    await service.signUpWithPassword({
      email: 'user@tickist.dev',
      password: 'Password123!',
      timezone: 'invalid/timezone',
      legalVersion: 'test-v1',
      termsAccepted: true,
    });

    expect(signUpMock).toHaveBeenCalledWith(
      expect.objectContaining({
        options: {
          data: {
            timezone: 'Europe/Warsaw',
            legal_version: 'test-v1',
            terms_accepted: true,
          },
        },
      })
    );
  });

  it('does not register without accepting a version of the terms', async () => {
    await expect(
      service.signUpWithPassword({
        email: 'user@tickist.dev',
        password: 'Password123!',
        timezone: 'Europe/Warsaw',
        legalVersion: 'test-v1',
        termsAccepted: false,
      })
    ).rejects.toThrow('Accept the Terms');
    expect(signUpMock).not.toHaveBeenCalled();
  });

  it('verifies current password before updating to a new one', async () => {
    signInWithPasswordMock.mockResolvedValue({ error: null });
    updateUserMock.mockResolvedValue({ error: null });

    await service.changePasswordWithCurrentPassword({
      currentPassword: 'Current123!',
      newPassword: 'Updated123!',
      captchaToken: 'captcha-token',
    });

    expect(signInWithPasswordMock).toHaveBeenCalledWith({
      email: 'user@tickist.dev',
      password: 'Current123!',
      options: { captchaToken: 'captcha-token' },
    });
    expect(updateUserMock).toHaveBeenCalledWith({
      password: 'Updated123!',
      current_password: 'Current123!',
    });
    expect(signInWithPasswordMock.mock.invocationCallOrder[0]).toBeLessThan(
      updateUserMock.mock.invocationCallOrder[0]
    );
  });

  it('rejects when Supabase Auth refuses the current password', async () => {
    signInWithPasswordMock.mockResolvedValue({ error: null });
    updateUserMock.mockResolvedValue({
      error: new Error('Current password required when setting new password.'),
    });

    await expect(
      service.changePasswordWithCurrentPassword({
        currentPassword: 'Current123!',
        newPassword: 'Updated123!',
      })
    ).rejects.toThrow('Current password required');
  });

  it('does not clear the session when current password verification fails', async () => {
    signInWithPasswordMock.mockResolvedValue({
      error: new Error('Invalid login credentials'),
    });

    await expect(
      service.changePasswordWithCurrentPassword({
        currentPassword: 'Wrong123!',
        newPassword: 'Updated123!',
      })
    ).rejects.toThrow('Current password is incorrect.');

    expect(updateUserMock).not.toHaveBeenCalled();
    expect(clearSessionMock).not.toHaveBeenCalled();
  });
});

function createUser(): User {
  return {
    id: 'user-1',
    app_metadata: {},
    user_metadata: {},
    aud: 'authenticated',
    created_at: '2026-03-09T00:00:00.000Z',
    email: 'user@tickist.dev',
  };
}
