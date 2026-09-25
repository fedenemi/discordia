import { parseRecoveryCredentials, type RecoveryCredentials } from '@discordia/shared';

// Router replacement remounts the screen, so the proof must outlive that route.
// Keep it only in process memory and discard it after a successful reset.
let recoveryProof: RecoveryCredentials | undefined;

export function rememberNativeRecoveryProof(
  url: string,
): RecoveryCredentials | undefined {
  const parsed = parseRecoveryCredentials(url);
  if (parsed) recoveryProof = parsed;
  return parsed;
}

export function readNativeRecoveryProof(): RecoveryCredentials | undefined {
  return recoveryProof;
}

export function clearNativeRecoveryProof(): void {
  recoveryProof = undefined;
}
