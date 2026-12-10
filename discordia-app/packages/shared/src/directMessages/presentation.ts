import type { MessageAttachment } from '../messages/attachments';
import type { MessageAttachmentUpload } from '../messages/attachmentUpload';
/** Presentation contract for direct messages. Transport and authorization belong
 * to the session owner; views must preserve the order supplied by that owner. */
export type DirectRecipient = {
  userId: string;
  name: string;
  avatarUrl?: string | null;
};
export type DirectConversation = { id: string; recipient: DirectRecipient };
export type DirectMessage = {
  id: string;
  authorId?: string;
  author: string;
  content: string;
  createdAt?: string;
  attachments?: readonly MessageAttachment[];
  own: boolean;
  edited?: boolean;
  deleted?: boolean;
  pending?: boolean;
};
export type DirectConnection =
  'connecting' | 'connected' | 'disconnected' | 'recovering';
export type DirectMessagesViewModel = {
  conversationId?: string;
  conversations: DirectConversation[];
  selected: DirectRecipient | null;
  messages: DirectMessage[];
  connection: DirectConnection;
  loadingConversations: boolean;
  loadingHistory: boolean;
  loadingMore: boolean;
  hasMoreConversations: boolean;
  hasMoreHistory: boolean;
  pending: boolean;
  uncertain: boolean;
  error: string | null;
  draft: string;
  select: (recipient: DirectRecipient) => void;
  back: () => void;
  loadMoreConversations: () => void;
  loadMoreHistory: () => void;
  setDraft: (value: string) => void;
  send: () => void;
  sendAttachments?: (upload: MessageAttachmentUpload) => Promise<void>;
  retry: () => void;
  edit: (id: string, content: string) => void;
  delete: (id: string) => void;
};
