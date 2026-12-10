import type { ChannelMessage } from '@discordia/shared';
import { describe, expect, it } from 'vitest';

import {
  attachmentPickError,
  buildConversationRows,
  composerField,
  composerProblem,
  dayLabel,
  isImageAttachment,
  sizeLabel,
  toHex,
} from './messageModel';

function message(id: string, authorId: string, at: Date, extra = {}): ChannelMessage {
  return {
    id,
    serverId: 's1',
    channelId: 'c1',
    authorId,
    clientMessageId: id,
    sequence: Number(id.slice(1)),
    content: id,
    createdAt: at.toISOString(),
    own: false,
    ...extra,
  };
}

const now = new Date(2026, 10, 17, 15, 0, 0);
const at = (minutes: number, daysAgo = 0) =>
  new Date(2026, 10, 17 - daysAgo, 12, minutes, 0);

describe('conversation rows', () => {
  it('groups a run by author and separates days', () => {
    const rows = buildConversationRows(
      [
        message('m1', 'ana', at(0, 1)),
        message('m2', 'ana', at(1)),
        message('m3', 'ana', at(3)),
        message('m4', 'beto', at(4)),
        message('m5', 'beto', at(30)),
      ],
      now,
    );
    expect(rows.map(row => (row.kind === 'day' ? row.label : row.head))).toEqual([
      'Ayer',
      true,
      'Hoy',
      true,
      false,
      true,
      true,
    ]);
  });

  it('breaks a run around a deleted message', () => {
    const rows = buildConversationRows(
      [
        message('m1', 'ana', at(0)),
        message('m2', 'ana', at(1), { deletedAt: at(2).toISOString(), content: null }),
        message('m3', 'ana', at(2)),
      ],
      now,
    );
    expect(rows.flatMap(row => (row.kind === 'message' ? [row.head] : []))).toEqual([
      true,
      true,
      true,
    ]);
  });

  it('labels older days with the full date', () => {
    expect(dayLabel(new Date(2026, 0, 5), now)).toContain('2026');
    expect(buildConversationRows([], now)).toEqual([]);
  });
});

describe('attachment checks', () => {
  it('accepts supported files within the size limit', () => {
    expect(
      attachmentPickError({ name: 'a.png', mimeType: 'image/png', size: 10 }),
    ).toBeUndefined();
    expect(
      attachmentPickError({ name: 'a.pdf', mimeType: 'application/pdf', size: 10 }),
    ).toBeUndefined();
  });

  it('refuses unknown types, empty files and oversized files', () => {
    expect(attachmentPickError({ name: 'a.gif', mimeType: 'image/gif', size: 10 })).toBe(
      'invalid',
    );
    expect(attachmentPickError({ name: 'a.png', mimeType: 'image/png' })).toBe('invalid');
    expect(
      attachmentPickError({
        name: 'a.png',
        mimeType: 'image/png',
        size: 10 * 1024 * 1024 + 1,
      }),
    ).toBe('too_large');
  });

  it('formats digests, sizes and kinds', () => {
    expect(toHex(new Uint8Array([0, 15, 255]))).toBe('000fff');
    expect(sizeLabel(512)).toBe('512 B');
    expect(sizeLabel(1536)).toBe('1,5 KB');
    expect(sizeLabel(5 * 1024 * 1024)).toBe('5 MB');
    expect(isImageAttachment('image/webp')).toBe(true);
    expect(isImageAttachment('application/pdf')).toBe(false);
  });
});

describe('composer field', () => {
  it('offers the draft and the channel prompt while the member may write', () => {
    expect(composerField(undefined, 'Mensaje en #general', 'hola')).toEqual({
      editable: true,
      placeholder: 'Mensaje en #general',
      value: 'hola',
    });
    expect(composerField('', 'Mensaje en #general', '').editable).toBe(true);
  });

  it('shows the reason instead of the prompt and the draft when writing is blocked', () => {
    expect(
      composerField('Estás silenciado hasta 18:30.', 'Mensaje en #general', 'hola'),
    ).toEqual({
      editable: false,
      placeholder: 'Estás silenciado hasta 18:30.',
      value: '',
    });
  });
});

describe('composer problem', () => {
  const chat = { draftError: '', error: '', status: 'connected' } as const;
  const rejection = 'El mensaje contiene una palabra prohibida por este servidor.';

  it('shows a send the channel rejected while it stays connected', () => {
    expect(composerProblem({ ...chat, error: rejection }, '', false)).toBe(rejection);
    expect(
      composerProblem({ ...chat, error: rejection, status: 'connecting' }, '', false),
    ).toBe(rejection);
  });

  it.each(['error', 'closed'] as const)(
    'leaves a %s connection to the status strip instead of repeating it',
    status => {
      const lost = 'Se perdió la conexión con el canal.';
      expect(composerProblem({ ...chat, error: lost, status }, '', false)).toBe('');
      expect(composerProblem({ ...chat, error: lost, status }, 'Archivo', false)).toBe(
        'Archivo',
      );
    },
  );

  it('prefers the draft error, then the attachment error', () => {
    const all = { ...chat, draftError: 'Borrador', error: rejection };
    expect(composerProblem(all, 'Archivo', false)).toBe('Borrador');
    expect(composerProblem({ ...all, draftError: '' }, 'Archivo', false)).toBe('Archivo');
  });

  it('drops the draft error while writing is blocked', () => {
    expect(composerProblem({ ...chat, draftError: 'Borrador' }, '', true)).toBe('');
  });
});
