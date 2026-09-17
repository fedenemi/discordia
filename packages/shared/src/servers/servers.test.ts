import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clearActiveSession,
  setAuthenticatedUser,
} from '../auth/activeSession';
import { mockServersAdapter } from './mockServersAdapter';
import { serverInitials, validateServerName } from './servers';

beforeEach(() => {
  clearActiveSession();
  setAuthenticatedUser({ displayName: 'Demo', email: 'demo@example.test' });
});
afterEach(clearActiveSession);

describe('Server fixtures and validation', () => {
  it('matches name boundaries and keeps printable Unicode', () => {
    for (const invalid of [
      '',
      '   ',
      'a'.repeat(101),
      'a\nb',
      'a\tb',
      'a\u0000b',
      'a\u00a0b',
    ])
      expect(validateServerName(invalid)).toBeTruthy();
    for (const valid of [' Comunidad ', 'a'.repeat(100), '🎮'.repeat(100)])
      expect(validateServerName(valid)).toBeUndefined();
    expect(serverInitials(' 🎮 Comunidad ')).toBe('🎮 ');
  });
  it('creates once, opens both channels and clears data across logout', async () => {
    expect(await mockServersAdapter.list()).toEqual([]);
    const created = await mockServersAdapter.create(' Mi comunidad ');
    expect(created.name).toBe('Mi comunidad');
    expect(created.channels.map((channel) => channel.kind)).toEqual([
      'text',
      'voice',
    ]);
    expect(await mockServersAdapter.open(created.id)).toEqual(created);
    expect(await mockServersAdapter.list()).toHaveLength(1);
    clearActiveSession();
    setAuthenticatedUser({ displayName: 'Other', email: 'other@example.test' });
    expect(await mockServersAdapter.list()).toEqual([]);
    await expect(mockServersAdapter.open(created.id)).rejects.toThrow(
      'no está disponible',
    );
    await expect(mockServersAdapter.create('')).rejects.toThrow(
      'Ingresá un nombre',
    );
  });
  it('prevents pending writes from crossing a session boundary', async () => {
    const pending = mockServersAdapter.create('Too late');
    clearActiveSession();
    await expect(pending).rejects.toThrow('La sesión terminó');
    setAuthenticatedUser({ displayName: 'Demo', email: 'demo@example.test' });
    expect(await mockServersAdapter.list()).toEqual([]);
  });
});
