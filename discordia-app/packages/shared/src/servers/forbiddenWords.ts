import {
  isSettingsVersion,
  normalizeSettingsName as trimForbiddenWord,
} from './settings';

// Both contracts use Python str.strip, including its differences from JS trim.
export { trimForbiddenWord };

export type ForbiddenWords = Readonly<{
  serverId: string;
  words: readonly string[];
  version: string;
}>;
export type ForbiddenWordsInput = Readonly<{
  words: readonly string[];
  version: string;
}>;
export type ForbiddenWordsAdapter = Readonly<{
  read(serverId: string, signal?: AbortSignal): Promise<ForbiddenWords>;
  replace(
    serverId: string,
    input: ForbiddenWordsInput,
    signal?: AbortSignal,
  ): Promise<ForbiddenWords>;
}>;
export type ForbiddenWordsErrorCode =
  | 'validation'
  | 'denied'
  | 'unavailable'
  | 'conflict'
  | 'temporary'
  | 'uncertain';

/** Safe failures distinguish a definite refusal from a potentially committed PUT. */
export class ForbiddenWordsError extends Error {
  constructor(public readonly code: ForbiddenWordsErrorCode) {
    const messages: Record<ForbiddenWordsErrorCode, string> = {
      validation: 'Revisá las palabras ingresadas y los límites del filtro.',
      denied: 'Ya no tenés permiso para administrar el filtro.',
      unavailable: 'El filtro de este servidor no está disponible.',
      conflict: 'La lista cambió. Compará tus cambios con la lista vigente.',
      temporary: 'No pudimos consultar el filtro. Intentá nuevamente.',
      uncertain:
        'No pudimos confirmar el guardado. Consultá la lista vigente antes de continuar.',
    };
    super(messages[code]);
    this.name = 'ForbiddenWordsError';
  }
}

/** Validate input syntax only. Servers owns Unicode case folding and normalized length. */
export function validateForbiddenWord(value: unknown): string | undefined {
  if (
    typeof value !== 'string' ||
    [...value].length > 128 ||
    /\p{C}/u.test(value)
  )
    return 'Usá hasta 128 caracteres, sin caracteres de control.';
  const word = trimForbiddenWord(value).normalize('NFC');
  if (!/^[\p{L}\p{N}][\p{L}\p{N}\p{M}]*$/u.test(word))
    return 'Ingresá una sola palabra, sin espacios ni puntuación.';
  return undefined;
}

export function validateForbiddenWords(words: unknown): string | undefined {
  if (!Array.isArray(words)) return 'Ingresá una lista de palabras.';
  if (words.length > 500) return 'La lista admite hasta 500 palabras.';
  return words.map(validateForbiddenWord).find(Boolean);
}

/** Validate the authoritative snapshot without approximating Python's Unicode case folding. */
export function parseForbiddenWords(
  value: unknown,
  serverId: string,
): ForbiddenWords {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new ForbiddenWordsError('temporary');
  const wire = value as Record<string, unknown>;
  if (
    wire.server_id !== serverId ||
    !isSettingsVersion(wire.forbidden_words_version) ||
    !Array.isArray(wire.words) ||
    wire.words.length > 500 ||
    wire.words.some(
      (word: unknown) =>
        typeof word !== 'string' ||
        [...word].length > 64 ||
        validateForbiddenWord(word) ||
        word !== trimForbiddenWord(word).normalize('NFC'),
    ) ||
    new Set(wire.words).size !== wire.words.length
  )
    throw new ForbiddenWordsError('temporary');
  return {
    serverId,
    words: [...wire.words],
    version: wire.forbidden_words_version,
  };
}
