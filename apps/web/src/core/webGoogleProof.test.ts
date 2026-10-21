import { afterEach, expect, it, vi } from 'vitest';
import { createWebGoogleProof } from './webGoogleProof';

let callback: (value: { credential: string }) => void;
function google() {
  const initialize = vi.fn().mockImplementation((options) => {
    callback = options.callback;
  });
  const renderButton = vi.fn();
  vi.stubGlobal('google', { accounts: { id: { initialize, renderButton } } });
  vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(
    () => {},
  );
  vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(() => {});
  return { initialize, renderButton };
}
afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('binds the official browser UI to the server nonce and cleans up after proof', async () => {
  const api = google();
  const promise = createWebGoogleProof('public-client')(
    'a'.repeat(64),
    new AbortController().signal,
  );
  await Promise.resolve();
  expect(api.initialize.mock.calls[0][0].nonce).toBe('a'.repeat(64));
  expect(api.renderButton).toHaveBeenCalled();
  callback({ credential: 'provider-proof' });
  await expect(promise).resolves.toBe('provider-proof');
  expect(document.querySelector('dialog')).toBeNull();
  expect(document.body.textContent).not.toContain('provider-proof');
});

it('cancels the chooser when its owning view retires', async () => {
  google();
  const controller = new AbortController();
  const promise = createWebGoogleProof('public-client')(
    'nonce',
    controller.signal,
  );
  await Promise.resolve();
  controller.abort();
  await expect(promise).rejects.toMatchObject({ code: 'cancelled' });
  expect(document.querySelector('dialog')).toBeNull();
});

it('removes provider UI after an SDK initialization failure', async () => {
  const api = google();
  api.initialize.mockImplementation(() => {
    throw new Error('SDK diagnostics');
  });
  await expect(
    createWebGoogleProof('public-client')(
      'nonce',
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: 'unavailable' });
  expect(document.querySelector('dialog')).toBeNull();
});
