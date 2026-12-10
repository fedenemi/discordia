import { describe, expect, it } from 'vitest';
import {
  CHANNEL_MESSAGE_MAX_LENGTH,
  ChannelMessagesError,
  channelMessagesErrorMessage,
  mergeChannelMessage,
  validateChannelMessage,
  type ChannelMessage,
} from './channelMessages';

function message(
  sequence: number,
  overrides: Partial<ChannelMessage> = {},
): ChannelMessage {
  return {
    id: `message-${sequence}`,
    serverId: 'server-1',
    channelId: 'channel-1',
    authorId: 'author-1',
    clientMessageId: `client-${sequence}`,
    sequence,
    content: `Mensaje ${sequence}`,
    createdAt: `2026-09-18T20:00:0${sequence}.000Z`,
    own: true,
    ...overrides,
  };
}

describe('channel message contract', () => {
  it('accepts visible multiline content at the backend length boundary', () => {
    expect(validateChannelMessage('hola\nmundo')).toBeUndefined();
    expect(
      validateChannelMessage('a'.repeat(CHANNEL_MESSAGE_MAX_LENGTH)),
    ).toBeUndefined();
    expect(
      validateChannelMessage('😀'.repeat(CHANNEL_MESSAGE_MAX_LENGTH)),
    ).toBeUndefined();
    expect(
      validateChannelMessage('😀'.repeat(CHANNEL_MESSAGE_MAX_LENGTH + 1)),
    ).toBe('El mensaje puede tener hasta 2000 caracteres.');
  });

  it.each([
    ['', 'Escribí un mensaje antes de enviarlo.'],
    ['   \n', 'Escribí un mensaje antes de enviarlo.'],
    ['hola\0mundo', 'El mensaje contiene un carácter no válido.'],
    [
      'a'.repeat(CHANNEL_MESSAGE_MAX_LENGTH + 1),
      'El mensaje puede tener hasta 2000 caracteres.',
    ],
  ])('rejects invalid content before transport', (value, expected) => {
    expect(validateChannelMessage(value)).toBe(expected);
  });

  it('orders persisted messages and ignores acknowledgement/broadcast duplicates', () => {
    const second = message(2);
    const first = message(1);
    const ordered = mergeChannelMessage([second], first);
    expect(ordered.map(({ sequence }) => sequence)).toEqual([1, 2]);
    expect(mergeChannelMessage(ordered, { ...first })).toBe(ordered);
    expect(mergeChannelMessage(ordered, message(1, { id: 'another-id' }))).toBe(
      ordered,
    );
  });

  it('deduplicates a client id for one author while retaining another author', () => {
    const first = message(1);
    const repeated = message(2, {
      clientMessageId: first.clientMessageId,
      content: first.content,
    });
    expect(mergeChannelMessage([first], repeated)).toEqual([first]);

    const otherAuthor = message(2, {
      authorId: 'author-2',
      clientMessageId: first.clientMessageId,
    });
    expect(mergeChannelMessage([first], otherAuthor)).toEqual([
      first,
      otherAuthor,
    ]);
  });

  it('keeps transport details private unless they are already safe client errors', () => {
    expect(
      channelMessagesErrorMessage(
        new ChannelMessagesError(
          'No tenés permiso para escribir acá.',
          'forbidden',
        ),
      ),
    ).toBe('No tenés permiso para usar este canal.');
    expect(channelMessagesErrorMessage(new Error('socket secret'))).toBe(
      'No pudimos completar la operación. Intentá nuevamente.',
    );
  });

  it('does not display raw details carried by a typed adapter error', () => {
    expect(
      channelMessagesErrorMessage(
        new ChannelMessagesError('private upstream response', 'forbidden'),
      ),
    ).toBe('No tenés permiso para usar este canal.');
  });
});
