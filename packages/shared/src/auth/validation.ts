const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateEmail(value: string): string | undefined {
  if (!value.trim()) return 'Ingresá tu correo electrónico.';
  if (!EMAIL_PATTERN.test(value.trim())) {
    return 'Ingresá un correo electrónico válido.';
  }
  return undefined;
}

export function validateUsername(value: string): string | undefined {
  return value.trim() ? undefined : 'Ingresá un nombre de usuario.';
}

export function validateRequiredPassword(value: string): string | undefined {
  return value ? undefined : 'Ingresá tu contraseña.';
}

export function validateSecurePassword(value: string): string | undefined {
  if (!value) return 'Ingresá una contraseña.';
  if (
    value.length < 8 ||
    !/[a-z]/.test(value) ||
    !/[A-Z]/.test(value) ||
    !/\d/.test(value)
  ) {
    return 'Usá al menos 8 caracteres, una mayúscula, una minúscula y un número.';
  }
  return undefined;
}

export function validatePasswordConfirmation(
  password: string,
  confirmation: string,
): string | undefined {
  if (!confirmation) return 'Confirmá tu contraseña.';
  return password === confirmation
    ? undefined
    : 'Las contraseñas no coinciden.';
}
