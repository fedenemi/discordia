type RoleMessageProps = {
  id?: string;
  message?: string;
  kind?: 'error' | 'status';
};

export function RoleMessage({ id, message, kind = 'error' }: RoleMessageProps) {
  if (!message) return null;
  return (
    <p
      id={id}
      className={
        kind === 'status' ? 'roles-panel__status' : 'roles-panel__error'
      }
      role={kind === 'status' ? 'status' : 'alert'}
      aria-live={kind === 'status' ? 'polite' : 'assertive'}
    >
      {message}
    </p>
  );
}
