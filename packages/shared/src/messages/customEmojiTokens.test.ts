import { describe, expect, it } from 'vitest';
import {
  customEmojiLookup,
  customEmojiSegments,
  customEmojiToken,
  insertCustomEmojiToken,
} from './customEmojiTokens';
import { messageMentionSegments } from './mentions';

const id = (n: number) => `${n}1111111-1111-4111-8111-111111111111`;
const party = {
  id: id(7),
  name: 'party_cat',
  imageUrl: 'https://cdn.test/party.png',
  createdAt: '2026-11-01T00:00:00Z',
};

describe('custom emoji tokens', () => {
  it('formats the token from name and id', () => {
    expect(customEmojiToken(party)).toBe(`<:party_cat:${id(7)}>`);
  });

  it('renders catalog emojis as images and others as :name:', () => {
    const text = `hola <:party_cat:${id(7)}> y <:gone:${id(8)}>!`;
    expect(customEmojiSegments(text, customEmojiLookup([party]))).toEqual([
      { kind: 'text', text: 'hola ' },
      { kind: 'emoji', text: ':party_cat:', emoji: party },
      { kind: 'text', text: ' y :gone:!' },
    ]);
  });

  it('leaves malformed tokens and plain text untouched', () => {
    const text = '<:x:not-a-uuid> <:a b:1> sin emojis';
    expect(customEmojiSegments(text, customEmojiLookup([party]))).toEqual([
      { kind: 'text', text },
    ]);
    expect(customEmojiSegments('', customEmojiLookup())).toEqual([]);
  });

  it('does not interfere with mention tokens', () => {
    const content = `<@${id(1)}> <:party_cat:${id(7)}>`;
    const mentions = messageMentionSegments(
      { content, mentions: [{ kind: 'user', targetId: id(1) }] },
      new Map([[`user:${id(1)}`, 'Ana']]),
    );
    expect(mentions[0]).toMatchObject({ kind: 'mention', text: '@Ana' });
    const tail = mentions[1];
    expect(tail.kind).toBe('text');
    expect(customEmojiSegments(tail.text, customEmojiLookup([party]))).toEqual([
      { kind: 'text', text: ' ' },
      { kind: 'emoji', text: ':party_cat:', emoji: party },
    ]);
  });

  it('inserts at the selection and returns the caret after the token', () => {
    const token = customEmojiToken(party);
    expect(insertCustomEmojiToken('ab', 1, 1, party)).toEqual({
      text: `a${token}b`,
      cursor: 1 + token.length,
    });
    expect(insertCustomEmojiToken('abcd', 3, 1, party).text).toBe(`a${token}d`);
    expect(insertCustomEmojiToken('ab', 99, 99, party).text).toBe(`ab${token}`);
  });
});
