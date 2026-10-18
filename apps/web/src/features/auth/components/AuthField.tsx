type AuthFieldProps = Readonly<{
  autoComplete?: string;
  error?: string;
  disabled?: boolean;
  label: string;
  name: string;
  onChange: (value: string) => void;
  type?: 'email' | 'password' | 'text';
  value: string;
}>;

export function AuthField({
  autoComplete,
  error,
  disabled,
  label,
  name,
  onChange,
  type = 'text',
  value,
}: AuthFieldProps) {
  const errorId = `${name}-error`;
  return (
    <div className="field">
      <label htmlFor={name}>{label}</label>
      <input
        aria-describedby={error ? errorId : undefined}
        aria-invalid={Boolean(error)}
        autoComplete={autoComplete}
        disabled={disabled}
        id={name}
        name={name}
        onChange={(event) => onChange(event.target.value)}
        type={type}
        value={value}
      />
      {error ? (
        <p className="field__error" id={errorId}>
          {error}
        </p>
      ) : null}
    </div>
  );
}
