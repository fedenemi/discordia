import { brandMark, palette } from '@discordia/shared';
import { useId } from 'react';

/**
 * The Discordia logo: the shared brand mark on its gradient squircle tile.
 * It is decorative (the product name is always printed next to it or in the
 * page title), so it is hidden from assistive technology. `useId` keeps the
 * gradient id unique when the logo appears more than once on a page.
 */
export function Logo({
  size = 36,
  className,
}: {
  size?: number;
  className?: string;
}) {
  const gradient = useId();
  const side = brandMark.viewBox;
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox={`0 0 ${side} ${side}`}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={palette.accentStart} />
          <stop offset="0.55" stopColor={palette.accentMid} />
          <stop offset="1" stopColor={palette.accentEnd} />
        </linearGradient>
      </defs>
      <rect
        width={side}
        height={side}
        rx={brandMark.tileRadius}
        fill={`url(#${gradient})`}
      />
      <path fill="#fff" fillRule="evenodd" d={brandMark.path} />
    </svg>
  );
}
