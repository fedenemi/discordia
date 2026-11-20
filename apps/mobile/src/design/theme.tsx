import {
  layout,
  motion,
  palette,
  radius,
  spacing,
  themes,
  typography,
  type ThemeColors,
  type ThemeName,
} from '@discordia/shared';
import * as SecureStore from 'expo-secure-store';
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

/**
 * The shared "Neon Dusk" tokens as one React Native theme object. Components
 * read colours from here instead of literals, so Android stays in step with the
 * Web client, which binds the same token module to CSS custom properties.
 */
export type Theme = Readonly<{
  name: ThemeName;
  colors: ThemeColors & typeof palette;
  spacing: typeof spacing;
  radius: typeof radius;
  layout: typeof layout;
  motion: typeof motion;
  fontSize: (step: keyof typeof typography.scale) => number;
  toggle: () => void;
}>;

export function buildTheme(name: ThemeName, toggle: () => void): Theme {
  return {
    name,
    colors: { ...themes[name], ...palette },
    spacing,
    radius,
    layout,
    motion,
    fontSize: step => Math.round(typography.nativeBase * typography.scale[step]),
    toggle,
  };
}

const ThemeContext = createContext<Theme>(buildTheme('dark', () => undefined));

const THEME_KEY = 'discordia.theme';

/**
 * The saved choice, read synchronously so the first frame already has the right
 * colours and the app never flashes dark before turning light. Storage being
 * unavailable is not worth an error: the dark default applies.
 */
function readSavedTheme(): ThemeName {
  try {
    return SecureStore.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

function saveTheme(name: ThemeName): void {
  try {
    SecureStore.setItem(THEME_KEY, name);
  } catch {
    // The choice still applies for this run.
  }
}

/** Dark-first; the user's choice is kept on the device across restarts. */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [name, setName] = useState<ThemeName>(readSavedTheme);
  const theme = useMemo(
    () =>
      buildTheme(name, () => {
        const next = name === 'dark' ? 'light' : 'dark';
        saveTheme(next);
        setName(next);
      }),
    [name],
  );
  return <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>;
}

export function useTheme(): Theme {
  return useContext(ThemeContext);
}
