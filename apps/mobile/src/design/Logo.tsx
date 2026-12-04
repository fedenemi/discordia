import { brandMark, palette } from '@discordia/shared';
import { useId } from 'react';
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

/**
 * The Discordia logo: the shared brand mark on its gradient squircle tile, the
 * same shape the Web client, the launcher icon and the splash draw. It is
 * decorative (the product name is printed next to it), so it is hidden from
 * accessibility services.
 */
export function Logo({ size = 64 }: { size?: number }) {
  const gradient = useId();
  const side = brandMark.viewBox;
  return (
    <Svg
      width={size}
      height={size}
      viewBox={`0 0 ${side} ${side}`}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      <Defs>
        <LinearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0" stopColor={palette.accentStart} />
          <Stop offset="0.55" stopColor={palette.accentMid} />
          <Stop offset="1" stopColor={palette.accentEnd} />
        </LinearGradient>
      </Defs>
      <Rect
        width={side}
        height={side}
        rx={brandMark.tileRadius}
        fill={`url(#${gradient})`}
      />
      <Path fill="#fff" fillRule="evenodd" d={brandMark.path} />
    </Svg>
  );
}
