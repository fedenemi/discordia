import { describe, expect, it } from 'vitest';

import {
  CENTERED_CROP,
  chartBars,
  PERMISSION_LABELS,
  planBannerCrop,
  shortDateTime,
  togglePermission,
  parseDeletionReferences,
  withDeletionReference,
  PERMISSION_ORDER,
} from './adminModel';

describe('permissions', () => {
  it('names every permission the server knows', () => {
    expect(new Set(PERMISSION_ORDER).size).toBe(Object.keys(PERMISSION_LABELS).length);
    for (const permission of PERMISSION_ORDER) {
      expect(PERMISSION_LABELS[permission]).toBeTruthy();
    }
  });

  it('grants and revokes without duplicates', () => {
    const granted = togglePermission(['speak'], 'speak', true);
    expect(granted).toEqual(['speak']);
    expect(togglePermission(granted, 'send_messages', true)).toEqual([
      'speak',
      'send_messages',
    ]);
    expect(togglePermission(granted, 'speak', false)).toEqual([]);
  });
});

describe('metric chart', () => {
  it('scales to the busiest day and keeps unknown days as gaps', () => {
    const bars = chartBars([
      { date: '2026-11-01', count: 5, complete: true },
      { date: '2026-11-02', count: null, complete: false },
      { date: '2026-11-03', count: 10, complete: true },
      { date: '2026-11-04', count: 0, complete: true },
    ]);
    expect(bars.map(bar => bar.height)).toEqual([0.5, null, 1, 0]);
  });

  it('does not divide by zero on an empty period', () => {
    expect(chartBars([{ date: '2026-11-01', count: 0, complete: true }])).toEqual([
      { date: '2026-11-01', count: 0, height: 0 },
    ]);
  });
});

describe('banner crop', () => {
  it('cuts a rectangle inside the image within the allowed shape', () => {
    const plan = planBannerCrop(3000, 1500, CENTERED_CROP);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const { crop, ratio } = plan;
    expect(ratio).toBeGreaterThanOrEqual(2);
    expect(ratio).toBeLessThanOrEqual(4);
    expect(crop.width).toBeGreaterThanOrEqual(960);
    expect(crop.height).toBeGreaterThanOrEqual(320);
    expect(crop.originX + crop.width).toBeLessThanOrEqual(3000);
    expect(crop.originY + crop.height).toBeLessThanOrEqual(1500);
  });

  it('moves and zooms without leaving the image', () => {
    const corner = planBannerCrop(3000, 1500, { shape: 1, zoom: 1, x: 1, y: 1 });
    const wide = planBannerCrop(3000, 1500, { shape: 0, zoom: 0, x: 0, y: 0 });
    expect(corner.ok && wide.ok).toBe(true);
    if (!corner.ok || !wide.ok) return;
    expect(corner.crop.width).toBeLessThan(wide.crop.width);
    expect(corner.crop.originX + corner.crop.width).toBeLessThanOrEqual(3000);
    expect(wide.crop.originX).toBe(0);
    // Out-of-range slider values are clamped rather than trusted.
    expect(planBannerCrop(3000, 1500, { shape: 9, zoom: -3, x: NaN, y: 2 }).ok).toBe(
      true,
    );
  });

  it('explains an image that is too small for a banner', () => {
    const plan = planBannerCrop(500, 200, CENTERED_CROP);
    expect(plan).toMatchObject({ ok: false });
    if (!plan.ok) expect(plan.error).toContain('banner');
  });
});

describe('dates', () => {
  it('formats a timestamp and tolerates missing values', () => {
    expect(shortDateTime('2026-11-17T10:00:00Z')).not.toBe('');
    expect(shortDateTime(null)).toBe('');
    expect(shortDateTime('not a date')).toBe('');
  });
});

describe('deletion references', () => {
  it('reads malformed storage as nothing saved', () => {
    expect(parseDeletionReferences(null)).toEqual({});
    expect(parseDeletionReferences('not json')).toEqual({});
    expect(parseDeletionReferences('[1]')).toEqual({});
    expect(parseDeletionReferences('{"u":[1],"v":["s"]}')).toEqual({ v: ['s'] });
  });

  it('adds a server once and drops a user left without servers', () => {
    const one = withDeletionReference({}, 'u', 's1', true);
    const again = withDeletionReference(one, 'u', 's1', true);
    expect(again).toEqual({ u: ['s1'] });
    const other = withDeletionReference(again, 'v', 's2', true);
    expect(withDeletionReference(other, 'u', 's1', false)).toEqual({ v: ['s2'] });
  });
});
