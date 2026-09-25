import { describe, expect, it } from 'vitest';
import {
  profileDescription,
  profileInitials,
  profileRegistrationDate,
} from '../src/features/profile/presentation';

describe('mobile profile presentation', () => {
  it('builds Unicode-aware avatar initials', () => {
    expect(profileInitials('  nacho  ')).toBe('NA');
    expect(profileInitials('🧙 rol')).toBe('🧙R');
    expect(profileInitials('')).toBe('?');
  });

  it('uses safe fallbacks for missing profile fields', () => {
    expect(profileDescription(null)).toBe('Todavía no agregaste una descripción.');
    expect(profileDescription('   ')).toBe('Todavía no agregaste una descripción.');
    expect(profileRegistrationDate(null)).toBe('Fecha no disponible');
    expect(profileRegistrationDate('not-a-date')).toBe('Fecha no disponible');
  });

  it('formats a valid registration date in Argentine Spanish', () => {
    expect(profileRegistrationDate('2026-09-01')).toContain('2026');
  });
});
