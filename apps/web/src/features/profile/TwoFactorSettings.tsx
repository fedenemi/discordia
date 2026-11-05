import { useMemo, useState, type FormEvent } from 'react';
import {
  createTwoFactorQrMatrix,
  TOTP_CODE_LENGTH,
  useTwoFactorManagement,
  type QrMatrix,
  type TwoFactorAdapter,
} from '@discordia/shared';

import './two-factor-settings.css';

type Props = Readonly<{
  adapter?: TwoFactorAdapter;
  sessionKey?: string;
}>;

function QrCode({ matrix }: { matrix: QrMatrix }) {
  const quiet = 4;
  const size = matrix.size + quiet * 2;
  return (
    <svg
      aria-label="Código QR para configurar la aplicación autenticadora"
      className="two-factor-qr"
      role="img"
      shapeRendering="crispEdges"
      viewBox={`0 0 ${size} ${size}`}
    >
      <rect width={size} height={size} fill="#fff" />
      {matrix.modules.flatMap((row, y) =>
        row.map((dark, x) =>
          dark ? (
            <rect
              key={`${x}:${y}`}
              x={x + quiet}
              y={y + quiet}
              width="1"
              height="1"
              fill="#080a12"
            />
          ) : null,
        ),
      )}
    </svg>
  );
}

function Setup({ flow }: { flow: ReturnType<typeof useTwoFactorManagement> }) {
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState('');
  const enrollment = flow.enrollment!;
  const matrix = useMemo(
    () => createTwoFactorQrMatrix(enrollment.provisioningUri),
    [enrollment.provisioningUri],
  );
  async function copyManualKey() {
    try {
      await navigator.clipboard.writeText(enrollment.manualKey);
      setCopied('Clave copiada.');
    } catch {
      setCopied('No pudimos copiarla. Seleccioná la clave manualmente.');
    }
  }

  return (
    <section
      aria-labelledby="two-factor-setup-title"
      className="two-factor-step"
    >
      <h3 id="two-factor-setup-title">Vinculá tu app autenticadora</h3>
      <p>Escaneá el QR o ingresá la clave manual en la misma aplicación.</p>
      <QrCode matrix={matrix} />
      <div className="two-factor-manual-key">
        <span>Clave manual</span>
        <code tabIndex={0}>{enrollment.manualKey}</code>
        <button
          className="secondary-button"
          disabled={flow.busy}
          onClick={() => void copyManualKey()}
          type="button"
        >
          Copiar clave
        </button>
        {copied && <p role="status">{copied}</p>}
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void flow.confirm(code);
        }}
      >
        <label htmlFor="two-factor-confirmation-code">
          Código de seis dígitos
        </label>
        <input
          autoComplete="one-time-code"
          disabled={flow.busy}
          id="two-factor-confirmation-code"
          inputMode="numeric"
          maxLength={TOTP_CODE_LENGTH}
          onChange={(event) => setCode(event.currentTarget.value)}
          value={code}
        />
        <div className="two-factor-actions">
          <button
            className="secondary-button"
            disabled={flow.busy}
            onClick={flow.cancelSetup}
            type="button"
          >
            Cancelar
          </button>
          <button className="primary-button" disabled={flow.busy}>
            {flow.busy ? 'Confirmando…' : 'Confirmar activación'}
          </button>
        </div>
      </form>
    </section>
  );
}

function RecoveryCodes({
  codes,
  acknowledge,
}: {
  codes: readonly string[];
  acknowledge: () => void;
}) {
  const [copyStatus, setCopyStatus] = useState('');
  async function copyAll() {
    try {
      await navigator.clipboard.writeText(codes.join('\n'));
      setCopyStatus('Códigos copiados. Guardalos fuera de Discordia.');
    } catch {
      setCopyStatus(
        'No pudimos copiarlos. Seleccionalos y guardalos manualmente.',
      );
    }
  }
  return (
    <section aria-labelledby="recovery-codes-title" className="two-factor-step">
      <h3 id="recovery-codes-title">Guardá tus códigos de recuperación</h3>
      <p role="alert">
        Se muestran una sola vez. Guardalos ahora fuera de Discordia; cada
        código sirve para un único acceso.
      </p>
      <ul className="two-factor-codes">
        {codes.map((code) => (
          <li key={code}>
            <code>{code}</code>
          </li>
        ))}
      </ul>
      {copyStatus && <p role="status">{copyStatus}</p>}
      <div className="two-factor-actions">
        <button className="secondary-button" onClick={() => void copyAll()}>
          Copiar todos
        </button>
        <button className="primary-button" onClick={acknowledge}>
          Ya los guardé
        </button>
      </div>
    </section>
  );
}

function DisableForm({
  busy,
  cancel,
  disable,
}: {
  busy: boolean;
  cancel: () => void;
  disable: (password: string) => Promise<void>;
}) {
  const [password, setPassword] = useState('');
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void disable(password);
  }
  return (
    <form className="two-factor-disable" onSubmit={submit}>
      <p>Confirmá la desactivación con tu contraseña actual.</p>
      <label htmlFor="two-factor-current-password">Contraseña actual</label>
      <input
        autoComplete="current-password"
        disabled={busy}
        id="two-factor-current-password"
        onChange={(event) => setPassword(event.currentTarget.value)}
        type="password"
        value={password}
      />
      <div className="two-factor-actions">
        <button
          className="secondary-button"
          disabled={busy}
          onClick={cancel}
          type="button"
        >
          Cancelar
        </button>
        <button className="danger-button" disabled={busy}>
          {busy ? 'Desactivando…' : 'Desactivar 2FA'}
        </button>
      </div>
    </form>
  );
}

function ReadySettings({
  flow,
}: {
  flow: ReturnType<typeof useTwoFactorManagement>;
}) {
  const [disabling, setDisabling] = useState(false);

  if (flow.state.status !== 'ready') return null;
  return (
    <section
      aria-labelledby="two-factor-settings-title"
      className="two-factor-step"
    >
      <h2 id="two-factor-settings-title">Autenticación en dos pasos</h2>
      <p>
        Estado:{' '}
        <strong>{flow.state.value.enabled ? 'Activa' : 'Desactivada'}</strong>
      </p>
      {flow.actionError && <p role="alert">{flow.actionError}</p>}
      {flow.state.value.enabled ? (
        disabling ? (
          <DisableForm
            busy={flow.busy}
            cancel={() => setDisabling(false)}
            disable={flow.disable}
          />
        ) : (
          <button
            className="secondary-button"
            disabled={flow.busy}
            onClick={() => setDisabling(true)}
          >
            Desactivar 2FA
          </button>
        )
      ) : (
        <button
          className="primary-button"
          disabled={flow.busy}
          onClick={() => void flow.start()}
        >
          {flow.busy ? 'Preparando…' : 'Activar 2FA'}
        </button>
      )}
    </section>
  );
}

export function TwoFactorSettings({ adapter, sessionKey }: Props) {
  const flow = useTwoFactorManagement(adapter, sessionKey);

  if (flow.state.status === 'loading') {
    return <p role="status">Consultando autenticación en dos pasos…</p>;
  }
  if (flow.state.status === 'error') {
    return (
      <div className="two-factor-feedback">
        <p role="alert">{flow.state.message}</p>
        <button className="secondary-button" onClick={() => void flow.retry()}>
          Reintentar
        </button>
      </div>
    );
  }
  if (flow.recoveryCodes) {
    return (
      <RecoveryCodes
        codes={flow.recoveryCodes}
        acknowledge={flow.acknowledgeRecoveryCodes}
      />
    );
  }
  if (flow.enrollment) return <Setup flow={flow} />;

  return (
    <ReadySettings
      key={`${sessionKey}:${flow.state.value.enabled}:${flow.state.value.confirmedAt ?? ''}`}
      flow={flow}
    />
  );
}
