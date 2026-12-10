import { describe, expect, it } from 'vitest';

import {
  clampOffset,
  deckLayout,
  DRAWER_RATIO,
  FLING_VELOCITY,
  settlePane,
} from './paneMath';

const layout = deckLayout(400);

describe('pane deck geometry', () => {
  it('derives drawer width and resting offsets from the screen width', () => {
    expect(layout.drawerWidth).toBe(Math.round(400 * DRAWER_RATIO));
    expect(layout.offsets).toEqual({
      left: 0,
      center: layout.drawerWidth,
      right: layout.drawerWidth * 2,
    });
  });

  it('keeps a dragged offset inside the strip', () => {
    expect(clampOffset(-50, layout)).toBe(0);
    expect(clampOffset(10_000, layout)).toBe(layout.offsets.right);
    expect(clampOffset(120, layout)).toBe(120);
  });

  it('settles a slow drag on the nearest pane', () => {
    expect(settlePane(40, 0, 'center', layout)).toBe('left');
    expect(settlePane(layout.drawerWidth - 30, 0, 'left', layout)).toBe('center');
    expect(settlePane(layout.drawerWidth * 1.7, 0, 'center', layout)).toBe('right');
  });

  it('moves exactly one pane on a fling and never past the ends', () => {
    expect(settlePane(layout.offsets.center, FLING_VELOCITY, 'center', layout)).toBe(
      'left',
    );
    expect(settlePane(layout.offsets.center, -FLING_VELOCITY, 'center', layout)).toBe(
      'right',
    );
    expect(settlePane(0, FLING_VELOCITY, 'left', layout)).toBe('left');
    expect(settlePane(layout.offsets.right, -FLING_VELOCITY * 3, 'left', layout)).toBe(
      'center',
    );
  });
});
