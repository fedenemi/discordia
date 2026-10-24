import { type ReactNode } from 'react';

export function SubmitButton({
  busy,
  busyLabel,
  children,
}: Readonly<{
  busy: boolean;
  busyLabel: string;
  children: ReactNode;
}>) {
  return (
    <button className="primary-button" disabled={busy} type="submit">
      {busy ? busyLabel : children}
    </button>
  );
}

export function StatusMessage({
  children,
  tone = 'error',
}: Readonly<{
  children?: ReactNode;
  tone?: 'error' | 'success';
}>) {
  if (!children) return null;
  return (
    <p
      className={`status-message status-message--${tone}`}
      role={tone === 'error' ? 'alert' : 'status'}
    >
      {children}
    </p>
  );
}
