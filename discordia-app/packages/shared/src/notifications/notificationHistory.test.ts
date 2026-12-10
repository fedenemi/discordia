import { describe, expect, it, vi } from 'vitest';
import {
  parseHistoryPage,
  readHistoryWindow,
  type NotificationHistoryAdapter,
  type NotificationHistoryItem,
} from './notificationHistory';

const uuid = (n: number) =>
  `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = (day: number) => `2026-11-${String(day).padStart(2, '0')}T12:00:00Z`;
const mention = (id: number, day: number): NotificationHistoryItem => ({
  kind: 'mention',
  id: uuid(id),
  serverId: uuid(101),
  channelId: uuid(102),
  sequence: '9007199254740993',
  createdAt: at(day),
});
const direct = (id: number, day: number): NotificationHistoryItem => ({
  kind: 'direct',
  id: uuid(id),
  conversationId: uuid(103),
  authorId: uuid(104),
  sequence: '1',
  createdAt: at(day),
});
const page = (
  items: NotificationHistoryItem[],
  nextCursor: string | null = null,
) => ({ items, nextCursor, lookbackDays: 30 });

describe('notification history', () => {
  it('orders microsecond source times before applying UUID tie breakers', async () => {
    const newer = {
      ...mention(1, 9),
      createdAt: '2026-11-09T12:00:00.000002Z',
    };
    const older = { ...direct(9, 9), createdAt: '2026-11-09T12:00:00.000001Z' };
    const adapter = {
      readMentions: vi.fn(async () => page([newer])),
      readDirect: vi.fn(async () => page([older])),
    };
    const result = await readHistoryWindow(
      adapter,
      null,
      new AbortController().signal,
    );
    expect(result.items.map((item) => item.id)).toEqual([uuid(1), uuid(9)]);
  });
  it('parses exact source metadata without reading private text or narrowing sequences', () => {
    const raw = {
      items: [
        {
          id: uuid(1),
          server_id: uuid(101),
          channel_id: uuid(102),
          sequence: '9007199254740993',
          created_at: at(8),
        },
      ],
      next_cursor: null,
      lookback_days: 30,
    };
    expect(parseHistoryPage(raw, 'mention').items).toEqual([mention(1, 8)]);
    expect(
      parseHistoryPage(
        { items: [], next_cursor: uuid(2), lookback_days: 30 },
        'mention',
      ).nextCursor,
    ).toBe(uuid(2));
    for (const bad of [
      { ...raw, lookback_days: 7 },
      { ...raw, next_cursor: 'bad' },
      { ...raw, items: [raw.items[0], raw.items[0]] },
      { ...raw, items: [{ ...raw.items[0], sequence: 42 }] },
      { ...raw, items: [{ ...raw.items[0], sequence: '01' }] },
      { ...raw, items: [{ ...raw.items[0], created_at: 'invalid' }] },
      { ...raw, items: [{ ...raw.items[0], id: 'BAD' }] },
    ])
      expect(() => parseHistoryPage(bad, 'mention')).toThrow();
  });

  it('refills each source before consuming older rows and returns chronological windows', async () => {
    const adapter: NotificationHistoryAdapter = {
      readMentions: vi
        .fn()
        .mockResolvedValueOnce(page([mention(1, 9)], uuid(1)))
        .mockResolvedValueOnce(page([mention(2, 7)])),
      readDirect: vi.fn().mockResolvedValue(page([direct(3, 8), direct(4, 6)])),
    };
    const result = await readHistoryWindow(
      adapter,
      null,
      new AbortController().signal,
    );
    expect(result.items.map((item) => item.id)).toEqual([
      uuid(1),
      uuid(3),
      uuid(2),
      uuid(4),
    ]);
    expect(result.hasMore).toBe(false);
    expect(adapter.readMentions).toHaveBeenCalledTimes(2);
  });

  it('continues past filtered empty mention pages without claiming no activity', async () => {
    const adapter: NotificationHistoryAdapter = {
      readMentions: vi
        .fn()
        .mockResolvedValueOnce(page([], uuid(9)))
        .mockResolvedValueOnce(page([mention(1, 7)])),
      readDirect: vi.fn().mockResolvedValue(page([direct(2, 8)])),
    };
    const result = await readHistoryWindow(
      adapter,
      null,
      new AbortController().signal,
    );
    expect(result.items.map((item) => item.id)).toEqual([uuid(2), uuid(1)]);
    expect(result.hasMore).toBe(false);
  });

  it('bounds empty-page work, preserves continuation and refuses source failures', async () => {
    let n = 10;
    const adapter: NotificationHistoryAdapter = {
      readMentions: vi.fn(async () => page([], uuid(n++))),
      readDirect: vi.fn(async () => page([])),
    };
    const result = await readHistoryWindow(
      adapter,
      null,
      new AbortController().signal,
    );
    expect(result.hasMore).toBe(true);
    expect(result.items).toEqual([]);
    expect(adapter.readMentions).toHaveBeenCalledTimes(3);
    const failed = {
      ...adapter,
      readDirect: vi.fn().mockRejectedValue(new Error('unavailable')),
    };
    await expect(
      readHistoryWindow(failed, null, new AbortController().signal),
    ).rejects.toThrow();
  });

  it('rejects a source cursor that does not advance', async () => {
    const adapter: NotificationHistoryAdapter = {
      readMentions: vi.fn(async () => page([], uuid(9))),
      readDirect: vi.fn(async () => page([])),
    };
    await expect(
      readHistoryWindow(adapter, null, new AbortController().signal),
    ).rejects.toThrow();
  });
});
