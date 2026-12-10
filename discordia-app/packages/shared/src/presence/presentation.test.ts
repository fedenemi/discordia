import { describe, expect, it } from 'vitest';
import {
  ACTIVITY_PREFERENCE_OPTIONS,
  getActivityPreferenceLabel,
  getOwnActivityLabel,
  getPresencePresentation,
} from './presentation';

describe('getPresencePresentation', () => {
  it('maps online status with distinct symbol and accessible label', () => {
    const pres = getPresencePresentation('online');
    expect(pres.status).toBe('online');
    expect(pres.label).toBe('En línea');
    expect(pres.symbol).toBe('●');
    expect(pres.ariaLabel).toBe('En línea');
    expect(pres.colorKey).toBe('online');
  });

  it('maps idle status with distinct symbol and accessible label', () => {
    const pres = getPresencePresentation('idle');
    expect(pres.status).toBe('idle');
    expect(pres.label).toBe('Ausente');
    expect(pres.symbol).toBe('☾');
    expect(pres.ariaLabel).toBe('Ausente');
    expect(pres.colorKey).toBe('idle');
  });

  it('maps do_not_disturb status with distinct symbol and accessible label', () => {
    const pres = getPresencePresentation('do_not_disturb');
    expect(pres.status).toBe('do_not_disturb');
    expect(pres.label).toBe('No molestar');
    expect(pres.symbol).toBe('⊝');
    expect(pres.ariaLabel).toBe('No molestar');
    expect(pres.colorKey).toBe('do_not_disturb');
  });

  it('maps offline status with distinct symbol and accessible label', () => {
    const pres = getPresencePresentation('offline');
    expect(pres.status).toBe('offline');
    expect(pres.label).toBe('Desconectado');
    expect(pres.symbol).toBe('○');
    expect(pres.ariaLabel).toBe('Desconectado');
    expect(pres.colorKey).toBe('offline');
  });

  it('maps undefined or null status to unavailable without converting to offline', () => {
    const fromUndefined = getPresencePresentation(undefined);
    expect(fromUndefined.status).toBe('unavailable');
    expect(fromUndefined.label).toBe('Estado no disponible');
    expect(fromUndefined.symbol).toBe('◌');
    expect(fromUndefined.ariaLabel).toBe('Estado no disponible');

    const fromNull = getPresencePresentation(null);
    expect(fromNull.status).toBe('unavailable');
    expect(fromNull.label).toBe('Estado no disponible');
  });

  it('all visual statuses have distinct non-empty symbols', () => {
    const statuses = [
      'online',
      'idle',
      'do_not_disturb',
      'offline',
      undefined,
    ] as const;
    const symbols = statuses.map((s) => getPresencePresentation(s).symbol);
    const uniqueSymbols = new Set(symbols);
    expect(uniqueSymbols.size).toBe(statuses.length);
  });
});

describe('ACTIVITY_PREFERENCE_OPTIONS', () => {
  it('exposes automatic, do_not_disturb, and invisible options', () => {
    expect(ACTIVITY_PREFERENCE_OPTIONS.map((opt) => opt.value)).toEqual([
      'automatic',
      'do_not_disturb',
      'invisible',
    ]);
  });

  it('maps preferences to human readable labels', () => {
    expect(getActivityPreferenceLabel('automatic')).toBe('Automático');
    expect(getActivityPreferenceLabel('do_not_disturb')).toBe('No molestar');
    expect(getActivityPreferenceLabel('invisible')).toBe('Invisible');
    expect(getActivityPreferenceLabel(null)).toBe('No disponible');
  });
});

describe('getOwnActivityLabel', () => {
  it('names a manual preference whatever others observe', () => {
    expect(getOwnActivityLabel('invisible', 'offline')).toBe('Invisible');
    expect(getOwnActivityLabel('do_not_disturb', undefined)).toBe(
      'No molestar',
    );
  });

  it('shows the effective presence for the automatic preference', () => {
    expect(getOwnActivityLabel('automatic', 'online')).toBe('En línea');
    expect(getOwnActivityLabel('automatic', 'idle')).toBe('Ausente');
    expect(getOwnActivityLabel(undefined, 'online')).toBe('En línea');
  });

  it('does not invent a status while presence is unknown', () => {
    expect(getOwnActivityLabel('automatic', undefined)).toBe(
      'Estado no disponible',
    );
  });
});
