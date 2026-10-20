import { GoogleLoginError, type GoogleProofProvider } from '@discordia/shared';

type GoogleIdentity = {
  accounts: {
    id: {
      initialize(options: {
        client_id: string;
        nonce: string;
        auto_select: boolean;
        callback: (response: { credential: string }) => void;
      }): void;
      renderButton(
        element: HTMLElement,
        options: { theme: string; size: string; text: string },
      ): void;
    };
  };
};
let loading: Promise<GoogleIdentity> | undefined;

/** Load only Google's official identity UI; credential values never enter markup or URLs. */
function loadGoogle(): Promise<GoogleIdentity> {
  const current = (window as Window & { google?: GoogleIdentity }).google;
  if (current) return Promise.resolve(current);
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    const timeout = window.setTimeout(() => finish(), 10_000);
    function finish(value?: GoogleIdentity) {
      window.clearTimeout(timeout);
      script.onload = null;
      script.onerror = null;
      if (value) resolve(value);
      else {
        script.remove();
        loading = undefined;
        reject(new GoogleLoginError('unavailable'));
      }
    }
    script.onload = () =>
      finish((window as Window & { google?: GoogleIdentity }).google);
    script.onerror = () => finish();
    document.head.append(script);
  });
  return loading;
}

/** Build the provider chooser's accessible DOM without handling credential lifetime. */
function googleDialog() {
  const dialog = document.createElement('dialog');
  dialog.className = 'google-signin-dialog';
  const title = document.createElement('h2');
  title.id = 'google-signin-title';
  title.textContent = 'Ingresar con Google';
  dialog.setAttribute('aria-labelledby', title.id);
  const button = document.createElement('div');
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'text-link';
  cancel.textContent = 'Cancelar';
  dialog.append(title, button, cancel);
  return { dialog, button, cancel };
}

function initializeButton(
  google: GoogleIdentity,
  clientId: string,
  nonce: string,
  button: HTMLElement,
  finish: (credential?: string) => void,
) {
  google.accounts.id.initialize({
    client_id: clientId,
    nonce,
    auto_select: false,
    callback: ({ credential }) => finish(credential),
  });
  google.accounts.id.renderButton(button, {
    theme: 'outline',
    size: 'large',
    text: 'continue_with',
  });
}

/**
 * Give GIS an official button inside a cancellable, focus-contained dialog.
 * The extra explicit click allows GIS to open its account popup after asynchronous
 * challenge creation and script loading, without relying on popup permissions.
 */
export function createWebGoogleProof(clientId: string): GoogleProofProvider {
  return async (nonce, signal) => {
    const google = await loadGoogle();
    if (signal.aborted) throw new GoogleLoginError('cancelled');
    return new Promise<string>((resolve, reject) => {
      const { dialog, button, cancel } = googleDialog();
      const timeout = window.setTimeout(() => finish(), 240_000);
      function finish(
        credential?: string,
        failure: 'cancelled' | 'unavailable' = 'cancelled',
      ) {
        window.clearTimeout(timeout);
        signal.removeEventListener('abort', abort);
        dialog.close();
        dialog.remove();
        if (credential && !signal.aborted) resolve(credential);
        else reject(new GoogleLoginError(failure));
      }
      const abort = () => finish();
      signal.addEventListener('abort', abort, { once: true });
      cancel.onclick = abort;
      dialog.oncancel = (event) => {
        event.preventDefault();
        finish();
      };
      document.body.append(dialog);
      try {
        initializeButton(google, clientId, nonce, button, finish);
        dialog.showModal();
      } catch {
        finish(undefined, 'unavailable');
      }
    });
  };
}
