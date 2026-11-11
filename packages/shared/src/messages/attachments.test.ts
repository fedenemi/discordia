import { describe, expect, it } from 'vitest';
import {
  parseMessageAttachments,
  validAttachmentIds,
  validAttachmentMetadata,
  MAX_MESSAGE_ATTACHMENT_BYTES,
} from './attachments';
import { attachment, attachmentId } from './attachments.test-support';
import { parseChannelMessage } from './channelMessageWire';
import { parseDirectRow } from '../directMessages/protocol';
import { row, me } from '../directMessages/fixtures.test-support';
import { parseMessageSearchPage } from './messageSearchWire';
import { wireItem, serverId } from './messageSearch.testFixtures';
import { validateMentionContent } from './mentionComposer';

describe('private message attachment contract', () => {
  it('normalizes legacy rows and enforces five unique, private references', () => {
    expect(parseMessageAttachments(undefined)).toEqual([]);
    expect(parseMessageAttachments([attachment])).toEqual([attachment]);
    for (const invalid of [
      null,
      {},
      [attachment, attachment],
      Array(6).fill(attachment),
      [{ ...attachment, url: 'https://provider.test/private.pdf' }],
      [{ ...attachment, url: '/api/v1/users/me' }],
      [{ ...attachment, url: `${attachment.url}?token=secret` }],
      [{ ...attachment, id: 'invalid' }],
      [{ ...attachment, content_type: 'image/gif' }],
      [{ ...attachment, filename: '../notes.pdf' }],
    ]) {
      expect(parseMessageAttachments(invalid)).toBeUndefined();
    }
    expect(
      validAttachmentIds(Array.from({ length: 5 }, (_, n) => attachmentId(n))),
    ).toBe(true);
    expect(validAttachmentIds([attachment.id, attachment.id])).toBe(false);
    expect(validAttachmentIds(['invalid'])).toBe(false);
  });
  it('accepts the exact byte boundary and rejects empty, oversized and invalid names', () => {
    expect(
      validAttachmentMetadata({
        ...attachment,
        size: MAX_MESSAGE_ATTACHMENT_BYTES,
      }),
    ).toBe(true);
    for (const change of [
      { size: 0 },
      { size: MAX_MESSAGE_ATTACHMENT_BYTES + 1 },
      { filename: 'x\n.pdf' },
      { filename: '.' },
      { filename: 'x'.repeat(256) },
    ])
      expect(validAttachmentMetadata({ ...attachment, ...change })).toBe(false);
  });
  it('reads attachment-only channel, DM and search rows, including empty edits', () => {
    const channel = {
      id: 'message',
      server_id: 'server',
      channel_id: 'channel',
      author_id: me,
      client_message_id: 'client',
      sequence: 1,
      content: '',
      created_at: row().created_at,
      attachments: [attachment],
    };
    const context = { serverId: 'server', channelId: 'channel', userId: me };
    expect(parseChannelMessage(channel, context)?.attachments).toEqual([
      attachment,
    ]);
    expect(
      parseChannelMessage({ ...channel, attachments: [] }, context),
    ).toBeUndefined();
    expect(
      parseChannelMessage(
        {
          ...channel,
          content: null,
          revision: 1,
          deleted_at: row().created_at,
        },
        context,
      ),
    ).toBeUndefined();
    expect(
      parseDirectRow({ ...row(), content: '', attachments: [attachment] }, me)
        .attachments,
    ).toEqual([attachment]);
    expect(() =>
      parseDirectRow({ ...row(), content: '', attachments: [] }, me),
    ).toThrow();
    expect(() =>
      parseDirectRow(
        {
          ...row(),
          content: null,
          revision: 1,
          deleted_at: row().created_at,
          attachments: [attachment],
        },
        me,
      ),
    ).toThrow();
    const page = {
      items: [{ ...wireItem, content: '', attachments: [attachment] }],
      has_more: false,
      next_cursor: null,
    };
    expect(
      parseMessageSearchPage(page, {
        serverId,
        signal: new AbortController().signal,
      }),
    ).toBeDefined();
  });
  it('retains mention and text validation while allowing files to replace text', () => {
    expect(validateMentionContent(' ', 1)).toBeUndefined();
    expect(validateMentionContent(' ')).toBeDefined();
    expect(validateMentionContent('\0', 1)).toBeDefined();
    expect(validateMentionContent('x'.repeat(2001), 1)).toBeDefined();
  });
});
