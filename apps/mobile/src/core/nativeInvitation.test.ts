import { afterEach, expect, it } from 'vitest';
import { clearActiveSession, setActiveSession } from '@discordia/shared';
import {
  clearNativeInvitation,
  destinationAfterAuthentication,
  readNativeInvitation,
  rememberNativeInvitation,
} from './nativeInvitation';

const token = 'a'.repeat(43);
const session = {
  accessToken: 'access-1',
  tokenType: 'Bearer' as const,
  accessTokenExpiresAt: '2099-01-01T00:00:00Z',
  sessionExpiresAt: '2099-01-02T00:00:00Z',
  identity: { userId: 'user-1', sessionId: 'login-1', isStaff: false },
};

afterEach(() => {
  clearNativeInvitation();
  clearActiveSession();
});

it('keeps an opened link through login and access-token refresh', () => {
  rememberNativeInvitation(`discordia://invite#token=${token}`);
  expect(readNativeInvitation()).toBe(token);
  setActiveSession(session);
  expect(destinationAfterAuthentication()).toBe('/invite');
  expect(readNativeInvitation()).toBe(token);
  setActiveSession({ ...session, accessToken: 'access-2' });
  expect(readNativeInvitation()).toBe(token);
});

it('continues to Home when no link is pending', () => {
  expect(destinationAfterAuthentication()).toBe('/home');
});

it('drops the bearer after logout or a different login', () => {
  setActiveSession(session);
  rememberNativeInvitation(`discordia://invite#token=${token}`);
  setActiveSession({
    ...session,
    identity: { ...session.identity, sessionId: 'login-2' },
  });
  expect(readNativeInvitation()).toBeUndefined();
  rememberNativeInvitation(`discordia://invite#token=${token}`);
  clearActiveSession();
  expect(readNativeInvitation()).toBeUndefined();
});

it('replaces a previous secret with a malformed new link', () => {
  rememberNativeInvitation(`discordia://invite#token=${token}`);
  expect(rememberNativeInvitation('discordia://invite#token=bad')).toBeUndefined();
  expect(readNativeInvitation()).toBeUndefined();
});
