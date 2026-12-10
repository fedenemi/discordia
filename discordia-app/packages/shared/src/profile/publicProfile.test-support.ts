import { vi } from 'vitest';
import type { DirectMessagesViewModel } from '../index';
import type { PublicProfileAdapter } from './publicProfile';

export const publicTarget = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export function publicReaderFixture() {
  return {
    readProfile: vi
      .fn<PublicProfileAdapter['readProfile']>()
      .mockImplementation(async (userId) => ({
        userId,
        displayName: 'Ada public',
        avatarUrl: null,
        description: 'Public biography',
      })),
    readMutualServers: vi
      .fn<PublicProfileAdapter['readMutualServers']>()
      .mockResolvedValue({ servers: [], nextCursor: null }),
  };
}
export function directProfileFixture(): DirectMessagesViewModel {
  return {
    conversations: [],
    selected: { userId: publicTarget, name: 'Ada' },
    messages: [],
    connection: 'connected',
    loadingConversations: false,
    loadingHistory: false,
    loadingMore: false,
    hasMoreConversations: false,
    hasMoreHistory: false,
    pending: false,
    uncertain: false,
    error: null,
    draft: '',
    select: vi.fn(),
    back: vi.fn(),
    loadMoreConversations: vi.fn(),
    loadMoreHistory: vi.fn(),
    setDraft: vi.fn(),
    send: vi.fn(),
    retry: vi.fn(),
    edit: vi.fn(),
    delete: vi.fn(),
  };
}
