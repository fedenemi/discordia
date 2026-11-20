/**
 * "Neon Dusk" design tokens: the single source of the visual language shared by
 * Web and Android. This module is plain data so both platforms can bind it to
 * their own styling system (CSS custom properties on Web, a theme object on
 * Android) without Shared importing React DOM or React Native.
 *
 * Lengths are unitless numbers: Web reads them as CSS pixels and Android as
 * density-independent pixels. Durations are milliseconds. Changing a value here
 * changes both clients, which is the point: the art style must not drift.
 */

export type ThemeName = 'dark' | 'light';

export type ThemeColors = Readonly<{
  /** Deepest layer: the server rail and the window backdrop. */
  surface0: string;
  /** Sidebars and drawers. */
  surface1: string;
  /** The conversation pane and cards. */
  surface2: string;
  /** Raised elements: menus, inputs, hovered rows. */
  surface3: string;
  /** Hairlines between panes. */
  border: string;
  textStrong: string;
  text: string;
  textMuted: string;
  textFaint: string;
  /** Text drawn on top of the accent gradient. */
  onAccent: string;
  scrim: string;
}>;

export const themes: Readonly<Record<ThemeName, ThemeColors>> = {
  dark: {
    surface0: '#0E0F14',
    surface1: '#15171F',
    surface2: '#1C1F2A',
    surface3: '#252938',
    border: '#2E3345',
    textStrong: '#F4F5FA',
    text: '#D5D8E3',
    textMuted: '#9AA0B5',
    textFaint: '#6B7189',
    onAccent: '#FFFFFF',
    scrim: 'rgba(6, 7, 11, 0.72)',
  },
  light: {
    surface0: '#E4E6EF',
    surface1: '#EEF0F6',
    surface2: '#FFFFFF',
    surface3: '#F3F4F9',
    border: '#D3D7E4',
    textStrong: '#12131A',
    text: '#2B2E3B',
    textMuted: '#5A6078',
    textFaint: '#8A90A6',
    onAccent: '#FFFFFF',
    scrim: 'rgba(20, 22, 32, 0.45)',
  },
};

/** Theme-independent colours: the accent gradient and the semantic palette. */
export const palette = {
  accentStart: '#7C5CFF',
  accentMid: '#E052C8',
  accentEnd: '#FF7A59',
  /** Flat accent for places a gradient cannot be drawn (focus rings, links). */
  accent: '#8F73FF',
  success: '#3DDC97',
  warning: '#FFC857',
  danger: '#FF5C7A',
  info: '#5CC8FF',
  presenceOnline: '#3DDC97',
  presenceIdle: '#FFC857',
  presenceBusy: '#FF5C7A',
  presenceOffline: '#6B7189',
} as const;

/** The three accent stops in drawing order, for gradient APIs on both platforms. */
export const accentGradient = [
  palette.accentStart,
  palette.accentMid,
  palette.accentEnd,
] as const;

/** 4-unit grid. Compact layouts use `xs`/`sm`; nothing is spaced off-grid. */
export const spacing = {
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

export const radius = {
  sm: 4,
  md: 8,
  lg: 12,
  /** Squircle corner for a 40-unit avatar or server icon. */
  squircle: 14,
  pill: 999,
} as const;

export const typography = {
  family: 'Manrope',
  monoFamily: 'JetBrains Mono',
  /** Base body size: Web 13 px, Android 14 sp. */
  webBase: 13,
  nativeBase: 14,
  scale: { caption: 0.85, body: 1, title: 1.15, heading: 1.5, display: 2.1 },
  weight: { regular: '400', medium: '500', semibold: '600', bold: '800' },
} as const;

/** Fixed pane and row sizes that give the compact, data-dense layout. */
export const layout = {
  railWidth: 56,
  sidebarWidth: 232,
  sidebarMinWidth: 188,
  sidebarMaxWidth: 360,
  panelWidth: 248,
  topBarHeight: 40,
  webRowHeight: 32,
  nativeRowHeight: 40,
  avatar: 40,
  avatarSmall: 24,
} as const;

/**
 * Motion vocabulary. Springs are expressed as stiffness/damping/mass, which both
 * Motion (Web) and Reanimated (Android) accept, so one preset animates the same
 * way on both. Reduced-motion handling is a platform concern: clients replace
 * these with instant transitions when the user asks for less motion.
 */
export const motion = {
  duration: { instant: 90, fast: 160, base: 240, slow: 420 },
  easing: {
    standard: [0.2, 0, 0, 1],
    exit: [0.4, 0, 1, 1],
    emphasized: [0.2, 0.9, 0.1, 1],
  },
  spring: {
    /** Small, fast feedback: pills, dots, toggles. */
    snappy: { stiffness: 520, damping: 34, mass: 0.7 },
    /** Panels, sheets, list reordering. */
    smooth: { stiffness: 260, damping: 30, mass: 1 },
    /** Playful overshoot: reactions, badges, server icons. */
    bouncy: { stiffness: 420, damping: 16, mass: 0.8 },
  },
} as const;

export type SpringName = keyof typeof motion.spring;
