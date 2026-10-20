import { afterEach, expect, it, vi } from 'vitest';
import { AppState } from 'react-native';
import { createMobileGoogleProof } from './mobileGoogleLogin';

const native = vi.hoisted(() => ({
  configure: vi.fn(),
  checkPlayServices: vi.fn(),
  presentExplicitSignIn: vi.fn(),
}));
vi.mock('react-native', () => ({
  AppState: { currentState: 'active' },
  Platform: { OS: 'android' },
}));
vi.mock('./mobileGatewaySession', () => ({
  mobileGatewaySession: { acceptSession: vi.fn() },
}));
vi.mock('react-native-nitro-google-signin', () => ({
  GoogleOneTapSignIn: native,
  isSuccessResponse: (value: { type: string }) => value.type === 'success',
}));
afterEach(() => {
  vi.clearAllMocks();
  AppState.currentState = 'active';
});

it('requests nonce-bound identity without offline Google API access', async () => {
  native.presentExplicitSignIn.mockResolvedValue({
    type: 'success',
    data: { idToken: 'provider-proof' },
  });
  const provider = createMobileGoogleProof('learner.apps.googleusercontent.com');
  expect(await provider('a'.repeat(64), new AbortController().signal)).toBe(
    'provider-proof',
  );
  expect(native.configure).toHaveBeenCalledWith({
    webClientId: 'learner.apps.googleusercontent.com',
    nonce: 'a'.repeat(64),
    offlineAccess: false,
  });
});

it('ignores a proof delivered after the native login was cancelled', async () => {
  const controller = new AbortController();
  native.presentExplicitSignIn.mockImplementation(async () => {
    controller.abort();
    return { type: 'success', data: { idToken: 'late' } };
  });
  await expect(
    createMobileGoogleProof('public-id')('nonce', controller.signal),
  ).rejects.toMatchObject({ code: 'cancelled' });
});

it('does not open the picker when the route leaves during the Play Services check', async () => {
  const controller = new AbortController();
  let finishCheck!: () => void;
  native.checkPlayServices.mockImplementationOnce(
    () =>
      new Promise<void>(resolve => {
        finishCheck = resolve;
      }),
  );
  const result = createMobileGoogleProof('public-id')('nonce', controller.signal);
  await vi.waitFor(() => expect(native.checkPlayServices).toHaveBeenCalled());
  controller.abort();
  finishCheck();
  await expect(result).rejects.toMatchObject({ code: 'cancelled' });
  expect(native.presentExplicitSignIn).not.toHaveBeenCalled();
});

it('allows the provider activity to return while AppState catches up and translates Play Services failure', async () => {
  AppState.currentState = 'background';
  native.presentExplicitSignIn.mockResolvedValue({
    type: 'success',
    data: { idToken: 'late' },
  });
  await expect(
    createMobileGoogleProof('public-id')('nonce', new AbortController().signal),
  ).resolves.toBe('late');
  AppState.currentState = 'active';
  native.checkPlayServices.mockRejectedValueOnce(new Error('native diagnostics'));
  await expect(
    createMobileGoogleProof('public-id')('nonce', new AbortController().signal),
  ).rejects.toMatchObject({ code: 'unavailable' });
});
