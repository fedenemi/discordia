import { GoogleLoginError } from '@discordia/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createGoogleProofProvider } from './googleProof';

type Callback = (response: { credential?: string }) => void;

function stubIdentity() {
  let callback: Callback = () => undefined;
  const identity = {
    initialize: vi.fn((options: { callback: Callback }) => {
      callback = options.callback;
    }),
    renderButton: vi.fn(),
    cancel: vi.fn(),
  };
  window.google = { accounts: { id: identity } };
  return {
    identity,
    respond: (credential?: string) => callback({ credential }),
  };
}

const dialog = () => document.querySelector('.google-proof');

afterEach(() => {
  delete window.google;
  document.body.replaceChildren();
});

describe('Google proof provider', () => {
  it('binds the nonce and resolves with the credential', async () => {
    const { identity, respond } = stubIdentity();
    const proof = createGoogleProofProvider('client-1')(
      'nonce-1',
      new AbortController().signal,
    );
    await vi.waitFor(() => expect(dialog()).not.toBeNull());
    expect(identity.initialize).toHaveBeenCalledWith(
      expect.objectContaining({ client_id: 'client-1', nonce: 'nonce-1' }),
    );

    respond('id-token');
    await expect(proof).resolves.toBe('id-token');
    expect(dialog()).toBeNull();
  });

  it('rejects an empty response as a failure', async () => {
    const { respond } = stubIdentity();
    const proof = createGoogleProofProvider('client-1')(
      'nonce-1',
      new AbortController().signal,
    );
    await vi.waitFor(() => expect(dialog()).not.toBeNull());
    respond();
    await expect(proof).rejects.toMatchObject({ code: 'failed' });
  });

  it('closes the dialog on cancel and on abort', async () => {
    stubIdentity();
    const provider = createGoogleProofProvider('client-1');
    const cancelled = provider('n', new AbortController().signal);
    await vi.waitFor(() => expect(dialog()).not.toBeNull());
    document.querySelector<HTMLButtonElement>('.google-proof button')?.click();
    await expect(cancelled).rejects.toBeInstanceOf(GoogleLoginError);
    expect(dialog()).toBeNull();

    const controller = new AbortController();
    const aborted = provider('n', controller.signal);
    await vi.waitFor(() => expect(dialog()).not.toBeNull());
    controller.abort();
    await expect(aborted).rejects.toMatchObject({ code: 'cancelled' });
    expect(dialog()).toBeNull();
  });
});
