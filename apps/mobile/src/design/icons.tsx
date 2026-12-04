import type { ReactNode } from 'react';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

import { useTheme } from './theme';

/**
 * In-repo icon set: 20×20 stroke icons with the same names and paths as the
 * Web client's set, so both apps draw the same glyphs. The names after the
 * marker exist only here, for touch chrome the Web layout does not have.
 * Emoji stay reserved for reactions and user content.
 */
const paths = {
  hash: <Path d="M7.5 3 6 17M14 3l-1.5 14M3.5 7.5h14M2.5 12.5h14" />,
  volume: (
    <>
      <Path d="M3 8v4h3l4 3.5v-11L6 8H3Z" />
      <Path d="M13 7.5a3.5 3.5 0 0 1 0 5M15 5a7 7 0 0 1 0 10" />
    </>
  ),
  plus: <Path d="M10 4v12M4 10h12" />,
  chevron: <Path d="m6 8 4 4 4-4" />,
  message: (
    <Path d="M3.5 5.5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-3.5 3v-3a2 2 0 0 1-2-2v-6Z" />
  ),
  bell: (
    <>
      <Path d="M5 8.5a5 5 0 0 1 10 0c0 3.5 1.5 4.5 1.5 4.5h-13S5 12 5 8.5Z" />
      <Path d="M8.5 15.5a1.6 1.6 0 0 0 3 0" />
    </>
  ),
  users: (
    <>
      <Circle cx="7.5" cy="7" r="2.6" />
      <Path d="M2.5 16c.4-2.6 2.4-4 5-4s4.6 1.4 5 4" />
      <Path d="M13 4.6a2.6 2.6 0 0 1 0 4.8M14.5 12.3c1.7.5 2.7 1.8 3 3.7" />
    </>
  ),
  search: (
    <>
      <Circle cx="9" cy="9" r="5" />
      <Path d="m13 13 4 4" />
    </>
  ),
  settings: (
    <>
      <Circle cx="10" cy="10" r="2.5" />
      <Path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4" />
    </>
  ),
  mic: (
    <>
      <Rect x="7.5" y="2.5" width="5" height="9" rx="2.5" />
      <Path d="M4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v2.5" />
    </>
  ),
  headphones: (
    <>
      <Path d="M3.5 12V10a6.5 6.5 0 0 1 13 0v2" />
      <Rect x="3" y="11.5" width="3.5" height="5" rx="1.2" />
      <Rect x="13.5" y="11.5" width="3.5" height="5" rx="1.2" />
    </>
  ),
  sun: (
    <>
      <Circle cx="10" cy="10" r="3.2" />
      <Path d="M10 2.5v1.8M10 15.7v1.8M2.5 10h1.8M15.7 10h1.8M4.7 4.7 6 6M14 14l1.3 1.3M4.7 15.3 6 14M14 6l1.3-1.3" />
    </>
  ),
  moon: <Path d="M16 11.5A6.5 6.5 0 0 1 8.5 4a6.5 6.5 0 1 0 7.5 7.5Z" />,
  close: <Path d="m5 5 10 10M15 5 5 15" />,
  bellOff: (
    <>
      <Path d="M5 8a5 5 0 0 1 8-4M15 9.5c0 3 1.5 4.5 1.5 4.5H7M3.5 14S5 12.5 5 9.5" />
      <Path d="M8.5 16.5a1.6 1.6 0 0 0 3 0M3 3l14 14" />
    </>
  ),
  file: (
    <>
      <Path d="M5.5 2.5h6l3 3v12h-9z" />
      <Path d="M11.5 2.5v3h3" />
    </>
  ),
  edit: <Path d="m4 16 1-4 8.5-8.5 3 3L8 15z" />,
  trash: <Path d="M4 6h12M8 6V3.5h4V6M6 6l.8 10.5h6.4L14 6" />,
  more: (
    <>
      <Circle cx="5" cy="10" r="1" />
      <Circle cx="10" cy="10" r="1" />
      <Circle cx="15" cy="10" r="1" />
    </>
  ),
  attach: (
    <Path d="M14.5 9.5 9 15a3.2 3.2 0 0 1-4.5-4.5l6-6a2.1 2.1 0 0 1 3 3l-6 6a1 1 0 0 1-1.5-1.5L11.5 6.5" />
  ),
  smile: (
    <>
      <Circle cx="10" cy="10" r="7" />
      <Path d="M7 12a3.6 3.6 0 0 0 6 0M7.5 8h.01M12.5 8h.01" />
    </>
  ),
  send: <Path d="m3 10 14-6-5 13-2.5-5.5z" />,
  phone: (
    <Path d="M4 3.5h3l1.5 4-2 1.2a9 9 0 0 0 4.8 4.8l1.2-2 4 1.5v3A1.5 1.5 0 0 1 15 17.5 12.5 12.5 0 0 1 2.5 5 1.5 1.5 0 0 1 4 3.5Z" />
  ),
  logout: (
    <>
      <Path d="M8 3.5H5a1.5 1.5 0 0 0-1.5 1.5v10A1.5 1.5 0 0 0 5 16.5h3" />
      <Path d="M12.5 6.5 16 10l-3.5 3.5M16 10H8" />
    </>
  ),
  // Android-only chrome from here on.
  cloud: <Path d="M5.5 15.5h9a3.5 3.5 0 0 0 .4-7 5 5 0 0 0-9.5 1 3 3 0 0 0 .1 6Z" />,
  computer: (
    <>
      <Rect x="2.5" y="3.5" width="15" height="10" rx="1.5" />
      <Path d="M10 13.5v3m-3 0h6" />
    </>
  ),
  back: <Path d="m12 4-6 6 6 6" />,
  chevronUp: <Path d="m6 12 4-4 4 4" />,
  menu: <Path d="M3.5 5.5h13M3.5 10h13M3.5 14.5h13" />,
  check: <Path d="m4 10.5 4 4 8-9" />,
  minus: <Path d="M4 10h12" />,
  arrowUp: <Path d="M10 16V4M5 9l5-5 5 5" />,
  arrowDown: <Path d="M10 4v12M5 11l5 5 5-5" />,
  reorder: <Path d="M6.5 16V4M3.5 7l3-3 3 3M13.5 4v12M10.5 13l3 3 3-3" />,
  copy: (
    <>
      <Rect x="7" y="7" width="9.5" height="9.5" rx="1.5" />
      <Path d="M13 7V5a1.5 1.5 0 0 0-1.5-1.5H5A1.5 1.5 0 0 0 3.5 5v6.5A1.5 1.5 0 0 0 5 13h2" />
    </>
  ),
  lock: (
    <>
      <Rect x="4.5" y="9" width="11" height="8" rx="1.5" />
      <Path d="M7 9V6.5a3 3 0 0 1 6 0V9" />
    </>
  ),
  block: (
    <>
      <Circle cx="10" cy="10" r="7" />
      <Path d="m5 5 10 10" />
    </>
  ),
  grid: (
    <>
      <Rect x="3" y="3" width="6" height="6" rx="1.5" />
      <Rect x="11" y="3" width="6" height="6" rx="1.5" />
      <Rect x="3" y="11" width="6" height="6" rx="1.5" />
      <Rect x="11" y="11" width="6" height="6" rx="1.5" />
    </>
  ),
  user: (
    <>
      <Circle cx="10" cy="7" r="3" />
      <Path d="M4 17c.5-3 2.8-4.5 6-4.5s5.5 1.5 6 4.5" />
    </>
  ),
  list: <Path d="M7 5.5h9.5M7 10h9.5M7 14.5h9.5M3.5 5.5h.01M3.5 10h.01M3.5 14.5h.01" />,
  join: (
    <>
      <Path d="M12 3.5h3A1.5 1.5 0 0 1 16.5 5v10a1.5 1.5 0 0 1-1.5 1.5h-3" />
      <Path d="M8.5 6.5 12 10l-3.5 3.5M12 10H4" />
    </>
  ),
  micOff: (
    <>
      <Path d="M7.5 7V5a2.5 2.5 0 0 1 5 0v4M12.5 11a2.5 2.5 0 0 1-4.5.5" />
      <Path d="M4.5 9.5a5.5 5.5 0 0 0 9.5 3.8M15.5 9.5v.5M10 15v2.5M3 3l14 14" />
    </>
  ),
  headphonesOff: (
    <>
      <Path d="M3.5 12V10a6.5 6.5 0 0 1 2-4.7M8 3.8A6.5 6.5 0 0 1 16.5 10v2" />
      <Rect x="3" y="11.5" width="3.5" height="5" rx="1.2" />
      <Path d="M13.5 13v2.3a1.2 1.2 0 0 0 1.2 1.2h1.1M3 3l14 14" />
    </>
  ),
  phoneOff: (
    <Path d="M2.5 11.5c4.5-4 10.5-4 15 0l-1.8 2.3-3-1.3v-2.2a8 8 0 0 0-5.4 0v2.2l-3 1.3z" />
  ),
  flag: <Path d="M5 17.5V3.5M5 4h9l-1.5 3.5L14 11H5" />,
  at: (
    <>
      <Circle cx="10" cy="10" r="3" />
      <Path d="M13 7v4.2a1.8 1.8 0 0 0 3.5 0V10a6.5 6.5 0 1 0-2.6 5.2" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof paths;

type IconProps = {
  name: IconName;
  size?: number;
  /** Defaults to the theme's body text colour. */
  color?: string;
};

/**
 * Decorative by default: the control that contains an icon carries the
 * accessible label, so the drawing itself is hidden from screen readers.
 */
export function Icon({ name, size = 20, color }: IconProps) {
  const { colors } = useTheme();
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke={color ?? colors.text}
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      {paths[name]}
    </Svg>
  );
}
