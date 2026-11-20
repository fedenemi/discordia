import { motion as tokens, type SpringName } from '@discordia/shared';
import type { Transition, Variants } from 'motion/react';

/** A shared spring preset as a Motion transition. */
export function spring(name: SpringName): Transition {
  return { type: 'spring', ...tokens.spring[name] };
}

export const seconds = {
  fast: tokens.duration.fast / 1000,
  base: tokens.duration.base / 1000,
  slow: tokens.duration.slow / 1000,
} as const;

/** Content that enters from slightly below: messages, rows, cards. */
export const riseIn: Variants = {
  hidden: { opacity: 0, y: 8 },
  visible: { opacity: 1, y: 0, transition: spring('smooth') },
  exit: { opacity: 0, y: -4, transition: { duration: seconds.fast } },
};

/** Floating layers: menus, tooltips, modals. */
export const popIn: Variants = {
  hidden: { opacity: 0, scale: 0.94 },
  visible: { opacity: 1, scale: 1, transition: spring('snappy') },
  exit: { opacity: 0, scale: 0.97, transition: { duration: seconds.fast } },
};

/** Parent that reveals its children one after another. */
export const stagger: Variants = {
  hidden: {},
  visible: { transition: { staggerChildren: 0.035, delayChildren: 0.04 } },
};
