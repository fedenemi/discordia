/**
 * Geometry of the three-pane deck: a horizontal strip made of the left drawer
 * (servers and channels), the conversation and the right drawer (members).
 * The strip is translated by `-offset`, so each pane has one resting offset.
 * Kept free of React Native so the snapping rule can be tested directly.
 */

export type Pane = 'left' | 'center' | 'right';

/** Side drawers leave a sliver of the conversation visible as a way back. */
export const DRAWER_RATIO = 0.86;
/** A fling faster than this (px/s) moves one pane regardless of distance. */
export const FLING_VELOCITY = 600;

export type DeckLayout = Readonly<{
  drawerWidth: number;
  offsets: Readonly<Record<Pane, number>>;
}>;

export function deckLayout(screenWidth: number): DeckLayout {
  const drawerWidth = Math.round(screenWidth * DRAWER_RATIO);
  return {
    drawerWidth,
    offsets: { left: 0, center: drawerWidth, right: drawerWidth * 2 },
  };
}

const ORDER: readonly Pane[] = ['left', 'center', 'right'];

/** Keep a dragged offset inside the strip. */
export function clampOffset(offset: number, layout: DeckLayout): number {
  'worklet';
  return Math.min(layout.offsets.right, Math.max(layout.offsets.left, offset));
}

/**
 * Decide where a released drag settles. A fast fling advances exactly one pane
 * from where the drag started, so a quick swipe never skips the conversation;
 * otherwise the nearest resting offset wins.
 *
 * `velocityX` is the finger velocity: positive means moving right, which
 * reveals the pane on the left.
 */
export function settlePane(
  offset: number,
  velocityX: number,
  from: Pane,
  layout: DeckLayout,
): Pane {
  'worklet';
  if (Math.abs(velocityX) >= FLING_VELOCITY) {
    const step = velocityX > 0 ? -1 : 1;
    const index = ORDER.indexOf(from) + step;
    return ORDER[Math.min(ORDER.length - 1, Math.max(0, index))];
  }
  return ORDER.reduce((nearest, pane) =>
    Math.abs(layout.offsets[pane] - offset) < Math.abs(layout.offsets[nearest] - offset)
      ? pane
      : nearest,
  );
}
