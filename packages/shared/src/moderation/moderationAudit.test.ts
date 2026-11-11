import { describe, expect, it } from 'vitest';
import {
  formatModerationAuditTime,
  moderationAuditActionLabel,
  moderationAuditActions,
} from './moderationAudit';

describe('moderation audit presentation', () => {
  it('provides one human-readable label for every contract action', () => {
    expect(
      moderationAuditActions.map((action) =>
        moderationAuditActionLabel(action),
      ),
    ).toEqual([
      'Mute aplicado',
      'Mute revocado',
      'Usuario baneado',
      'Baneo revocado',
      'Mensaje eliminado por moderación',
    ]);
  });

  it('formats the authoritative instant without accepting another input', () => {
    expect(formatModerationAuditTime('2026-10-31T12:00:00Z')).toMatch(/2026/);
  });
});
