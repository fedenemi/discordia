import {
  layout,
  motion,
  palette,
  radius,
  spacing,
  themes,
  typography,
  type ThemeName,
} from '@discordia/shared';

const THEME_STORAGE_KEY = 'discordia.theme';

function kebab(name: string): string {
  return name.replace(/[A-Z]/g, (match) => `-${match.toLowerCase()}`);
}

/**
 * Bind the shared "Neon Dusk" tokens to CSS custom properties on the document
 * root. Stylesheets only ever read `var(--…)`, so the Web client cannot drift
 * from the values Android reads out of the same token module, and switching
 * theme is one synchronous write with no re-render.
 */
export function applyTheme(
  name: ThemeName,
  root: HTMLElement = document.documentElement,
): void {
  const set = (key: string, value: string) =>
    root.style.setProperty(`--${key}`, value);

  Object.entries(themes[name]).forEach(([key, value]) =>
    set(kebab(key), value),
  );
  Object.entries(palette).forEach(([key, value]) => set(kebab(key), value));
  Object.entries(spacing).forEach(([key, value]) =>
    set(`space-${key}`, `${value}px`),
  );
  Object.entries(radius).forEach(([key, value]) =>
    set(`radius-${key}`, `${value}px`),
  );
  Object.entries(layout).forEach(([key, value]) =>
    set(kebab(key), `${value}px`),
  );
  Object.entries(motion.duration).forEach(([key, value]) =>
    set(`duration-${key}`, `${value}ms`),
  );
  Object.entries(motion.easing).forEach(([key, value]) =>
    set(`ease-${key}`, `cubic-bezier(${value.join(', ')})`),
  );
  set(
    'accent-gradient',
    `linear-gradient(135deg, ${palette.accentStart}, ${palette.accentMid} 55%, ${palette.accentEnd})`,
  );
  set(
    'font-sans',
    `'${typography.family}', 'Segoe UI Variable', system-ui, sans-serif`,
  );
  set('font-mono', `'${typography.monoFamily}', ui-monospace, monospace`);
  set('font-size-base', `${typography.webBase}px`);
  root.dataset.theme = name;
  root.style.colorScheme = name;
}

/** The saved theme, defaulting to dark: the design is dark-first. */
export function readStoredTheme(): ThemeName {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'light'
      ? 'light'
      : 'dark';
  } catch {
    // Storage can be blocked (private mode); the default theme still applies.
    return 'dark';
  }
}

export function storeTheme(name: ThemeName): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, name);
  } catch {
    // The choice then lasts for this page only.
  }
}
