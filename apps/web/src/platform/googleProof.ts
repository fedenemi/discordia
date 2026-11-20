import { GoogleLoginError, type GoogleProofProvider } from '@discordia/shared';

const SCRIPT_URL = 'https://accounts.google.com/gsi/client';

type CredentialResponse = { credential?: string };
type GoogleIdentity = {
  initialize(options: {
    client_id: string;
    nonce: string;
    callback: (response: CredentialResponse) => void;
  }): void;
  renderButton(parent: HTMLElement, options: Record<string, string>): void;
  cancel(): void;
};

declare global {
  interface Window {
    google?: { accounts: { id: GoogleIdentity } };
  }
}

let loading: Promise<GoogleIdentity> | undefined;

/** Load Google Identity Services once; a failed load may be retried. */
function loadIdentity(): Promise<GoogleIdentity> {
  if (window.google) return Promise.resolve(window.google.accounts.id);
  loading ??= new Promise<GoogleIdentity>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () =>
      window.google
        ? resolve(window.google.accounts.id)
        : reject(new GoogleLoginError('unavailable'));
    script.onerror = () => {
      loading = undefined;
      script.remove();
      reject(new GoogleLoginError('unavailable'));
    };
    document.head.append(script);
  });
  return loading;
}

function buildOverlay(onCancel: () => void) {
  const overlay = document.createElement('div');
  overlay.className = 'google-proof';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'Continuar con Google');
  const card = document.createElement('div');
  card.className = 'google-proof__card';
  const slot = document.createElement('div');
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'auth__link';
  cancel.textContent = 'Cancelar';
  cancel.addEventListener('click', onCancel);
  card.append(slot, cancel);
  overlay.append(card);
  return { overlay, slot };
}

/**
 * Obtain a Google ID token bound to the server nonce.
 *
 * Google only issues a credential from its own button, and the nonce is known
 * only after the server challenge, so the button cannot be on the login card in
 * advance. The provider therefore shows Google's rendered button in a small
 * dialog for this one attempt and removes it on success, cancel or abort. Only
 * the token leaves this module; Users decides which account it belongs to.
 */
export function createGoogleProofProvider(
  clientId: string,
): GoogleProofProvider {
  return async (nonce, signal) => {
    const identity = await loadIdentity();
    return new Promise<string>((resolve, reject) => {
      const close = () => {
        signal.removeEventListener('abort', cancel);
        identity.cancel();
        overlay.remove();
      };
      const cancel = () => {
        close();
        reject(new GoogleLoginError('cancelled'));
      };
      const { overlay, slot } = buildOverlay(cancel);
      identity.initialize({
        client_id: clientId,
        nonce,
        callback: ({ credential }) => {
          close();
          if (credential) resolve(credential);
          else reject(new GoogleLoginError('failed'));
        },
      });
      identity.renderButton(slot, {
        theme: 'filled_black',
        size: 'large',
        shape: 'pill',
        text: 'continue_with',
        locale: 'es-419',
      });
      signal.addEventListener('abort', cancel, { once: true });
      document.body.append(overlay);
    });
  };
}
