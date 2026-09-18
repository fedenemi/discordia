export function profileInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const characters =
    words.length > 1
      ? words.slice(0, 2).map(word => [...word][0])
      : [...(words[0] ?? '')].slice(0, 2);
  return characters.join('').toLocaleUpperCase('es-AR') || '?';
}

export function profileDescription(value: string | null): string {
  return value?.trim() || 'Todavía no agregaste una descripción.';
}

export function profileRegistrationDate(value: string | null): string {
  if (!value) return 'Fecha no disponible';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Fecha no disponible'
    : new Intl.DateTimeFormat('es-AR', {
        dateStyle: 'long',
        timeZone: 'UTC',
      }).format(date);
}
