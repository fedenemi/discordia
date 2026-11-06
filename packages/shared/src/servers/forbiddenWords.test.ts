import { describe, expect, it } from 'vitest';
import {
  parseForbiddenWords,
  validateForbiddenWord,
  validateForbiddenWords,
} from './forbiddenWords';
const id = '10000000-0000-4000-8000-000000000001';
const wire = {
  server_id: id,
  words: ['sol'],
  forbidden_words_version: '9223372036854775807',
};
describe('forbidden word contract', () => {
  it.each([
    'Sol',
    ' solución ',
    'Straße',
    'e\u0301',
    '猫',
    '１２３',
    'a'.repeat(128),
  ])(
    'accepts input syntax %s without approximating backend case folding',
    (word) => {
      expect(validateForbiddenWord(word)).toBeUndefined();
    },
  );
  it.each([
    '',
    ' ',
    'two words',
    'a-b',
    '\u0301a',
    'a\nb',
    '\tsol',
    '\u0085sol',
    '\ufeffsol',
    'a'.repeat(129),
  ])('rejects invalid input %s', (word) => {
    expect(validateForbiddenWord(word)).toBeTruthy();
  });
  it('bounds the pre-deduplication list and accepts clearing it', () => {
    expect(validateForbiddenWords([])).toBeUndefined();
    expect(validateForbiddenWords(Array(501).fill('sol'))).toBeTruthy();
  });
  it('preserves the complete lossless revision and permits additive fields', () => {
    expect(parseForbiddenWords({ ...wire, extra: true }, id)).toEqual({
      serverId: id,
      words: ['sol'],
      version: wire.forbidden_words_version,
    });
  });
  it.each([
    null,
    { ...wire, server_id: 'other' },
    { ...wire, forbidden_words_version: 1 },
    { ...wire, forbidden_words_version: '0' },
    { ...wire, forbidden_words_version: '9223372036854775808' },
    { ...wire, words: [' sol'] },
    { ...wire, words: ['e\u0301'] },
    { ...wire, words: [3] },
    { ...wire, words: ['a'.repeat(65)] },
    { ...wire, words: ['sol', 'sol'] },
    { ...wire, words: Array(501).fill('sol') },
  ])('rejects malformed authoritative snapshots', (value) => {
    expect(() => parseForbiddenWords(value, id)).toThrow();
  });
});
