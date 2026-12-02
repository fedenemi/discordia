import type { ReactNode } from 'react';

/**
 * In-repo icon set: 20×20 stroke icons drawn with `currentColor`, so an icon
 * takes the colour and transitions of the control that contains it.
 */
const paths = {
  hash: <path d="M7.5 3 6 17M14 3l-1.5 14M3.5 7.5h14M2.5 12.5h14" />,
  volume: (
    <>
      <path d="M3 8v4h3l4 3.5v-11L6 8H3Z" />
      <path d="M13 7.5a3.5 3.5 0 0 1 0 5M15 5a7 7 0 0 1 0 10" />
    </>
  ),
  plus: <path d="M10 4v12M4 10h12" />,
  chevron: <path d="m6 8 4 4 4-4" />,
  message: (
    <path d="M3.5 5.5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-3.5 3v-3a2 2 0 0 1-2-2v-6Z" />
  ),
  bell: (
    <>
      <path d="M5 8.5a5 5 0 0 1 10 0c0 3.5 1.5 4.5 1.5 4.5h-13S5 12 5 8.5Z" />
      <path d="M8.5 15.5a1.6 1.6 0 0 0 3 0" />
    </>
  ),
  user: (
    <>
      <circle cx="10" cy="6.8" r="3" />
      <path d="M4.2 16.5c.6-3.1 2.8-4.7 5.8-4.7s5.2 1.6 5.8 4.7" />
    </>
  ),
  users: (
    <>
      <circle cx="7.5" cy="7" r="2.6" />
      <path d="M2.5 16c.4-2.6 2.4-4 5-4s4.6 1.4 5 4" />
      <path d="M13 4.6a2.6 2.6 0 0 1 0 4.8M14.5 12.3c1.7.5 2.7 1.8 3 3.7" />
    </>
  ),
  search: (
    <>
      <circle cx="9" cy="9" r="5" />
      <path d="m13 13 4 4" />
    </>
  ),
  settings: (
    <>
      <circle cx="10" cy="10" r="2.5" />
      <path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4" />
    </>
  ),
  mic: (
    <>
      <rect x="7.5" y="2.5" width="5" height="9" rx="2.5" />
      <path d="M4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v2.5" />
    </>
  ),
  micOff: (
    <>
      <path d="M7.5 6V5a2.5 2.5 0 0 1 5 0v4.5M12.5 11.2a2.5 2.5 0 0 1-5-.2V9.5" />
      <path d="M4.5 9.5a5.5 5.5 0 0 0 8.8 4.4M15.5 9.5c0 .8-.2 1.6-.5 2.3M10 15v2.5M3 3l14 14" />
    </>
  ),
  headphones: (
    <>
      <path d="M3.5 12V10a6.5 6.5 0 0 1 13 0v2" />
      <rect x="3" y="11.5" width="3.5" height="5" rx="1.2" />
      <rect x="13.5" y="11.5" width="3.5" height="5" rx="1.2" />
    </>
  ),
  headphonesOff: (
    <>
      <path d="M3.5 12V10a6.5 6.5 0 0 1 2.2-4.9M8.4 3.7A6.5 6.5 0 0 1 16.5 10v2" />
      <rect x="3" y="11.5" width="3.5" height="5" rx="1.2" />
      <path d="M13.5 13.5v1.8a1.2 1.2 0 0 0 1.2 1.2h1.1a1.2 1.2 0 0 0 1.2-1.2v-2.6a1.2 1.2 0 0 0-1.2-1.2h-1.1" />
      <path d="M3 3l14 14" />
    </>
  ),
  sun: (
    <>
      <circle cx="10" cy="10" r="3.2" />
      <path d="M10 2.5v1.8M10 15.7v1.8M2.5 10h1.8M15.7 10h1.8M4.7 4.7 6 6M14 14l1.3 1.3M4.7 15.3 6 14M14 6l1.3-1.3" />
    </>
  ),
  moon: <path d="M16 11.5A6.5 6.5 0 0 1 8.5 4a6.5 6.5 0 1 0 7.5 7.5Z" />,
  close: <path d="m5 5 10 10M15 5 5 15" />,
  bellOff: (
    <>
      <path d="M5 8a5 5 0 0 1 8-4M15 9.5c0 3 1.5 4.5 1.5 4.5H7M3.5 14S5 12.5 5 9.5" />
      <path d="M8.5 16.5a1.6 1.6 0 0 0 3 0M3 3l14 14" />
    </>
  ),
  file: (
    <>
      <path d="M5.5 2.5h6l3 3v12h-9z" />
      <path d="M11.5 2.5v3h3" />
    </>
  ),
  edit: <path d="m4 16 1-4 8.5-8.5 3 3L8 15z" />,
  trash: <path d="M4 6h12M8 6V3.5h4V6M6 6l.8 10.5h6.4L14 6" />,
  more: (
    <>
      <circle cx="5" cy="10" r="1" />
      <circle cx="10" cy="10" r="1" />
      <circle cx="15" cy="10" r="1" />
    </>
  ),
  attach: (
    <path d="M14.5 9.5 9 15a3.2 3.2 0 0 1-4.5-4.5l6-6a2.1 2.1 0 0 1 3 3l-6 6a1 1 0 0 1-1.5-1.5L11.5 6.5" />
  ),
  smile: (
    <>
      <circle cx="10" cy="10" r="7" />
      <path d="M7 12a3.6 3.6 0 0 0 6 0M7.5 8h.01M12.5 8h.01" />
    </>
  ),
  send: <path d="m3 10 14-6-5 13-2.5-5.5z" />,
  camera: (
    <>
      <rect x="2.5" y="5.5" width="10.5" height="9" rx="2" />
      <path d="m13 9 4.5-2.5v7L13 11" />
    </>
  ),
  screen: (
    <>
      <rect x="2.5" y="3.5" width="15" height="10" rx="1.5" />
      <path d="M7 16.5h6M10 13.5v3M10 10.5v-4M8 8.5l2-2 2 2" />
    </>
  ),
  phone: (
    <path d="M4 3.5h3l1.5 4-2 1.2a9 9 0 0 0 4.8 4.8l1.2-2 4 1.5v3A1.5 1.5 0 0 1 15 17.5 12.5 12.5 0 0 1 2.5 5 1.5 1.5 0 0 1 4 3.5Z" />
  ),
  logout: (
    <>
      <path d="M8 3.5H5a1.5 1.5 0 0 0-1.5 1.5v10A1.5 1.5 0 0 0 5 16.5h3" />
      <path d="M12.5 6.5 16 10l-3.5 3.5M16 10H8" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof paths;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {paths[name]}
    </svg>
  );
}
