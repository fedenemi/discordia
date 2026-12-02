import {
  MAX_MESSAGE_ATTACHMENTS,
  MESSAGE_ATTACHMENT_TYPES,
  MessageAttachmentError,
  type MessageAttachment,
  type MessageAttachmentFile,
  type MessageAttachmentType,
} from '@discordia/shared';
import * as Crypto from 'expo-crypto';
import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';

import { attachmentPickError, toHex } from '../features/messages/messageModel';
import { attachmentsAdapter } from './services';

/**
 * Let the user choose images or PDFs and turn them into upload-ready files.
 * The reservation needs the exact byte length and SHA-256 before anything is
 * sent, so each file is read fully here; the limits are checked first so an
 * oversized file is refused without being loaded into memory.
 */
export async function pickAttachmentFiles(): Promise<readonly MessageAttachmentFile[]> {
  const result = await DocumentPicker.getDocumentAsync({
    type: [...MESSAGE_ATTACHMENT_TYPES],
    multiple: true,
    copyToCacheDirectory: true,
  });
  if (result.canceled) return [];
  if (result.assets.length > MAX_MESSAGE_ATTACHMENTS) {
    throw new MessageAttachmentError('invalid');
  }
  const files: MessageAttachmentFile[] = [];
  for (const asset of result.assets) {
    const refusal = attachmentPickError(asset);
    if (refusal) throw new MessageAttachmentError(refusal);
    const bytes = await new File(asset.uri).bytes();
    const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes);
    files.push({
      filename: asset.name,
      contentType: asset.mimeType as MessageAttachmentType,
      bytes,
      sha256: toHex(new Uint8Array(digest)),
    });
  }
  return files;
}

const EXTENSIONS: Record<MessageAttachmentType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

const pending = new Map<string, Promise<string>>();

/**
 * Local `file://` copy of an attachment. Content is served only to an
 * authenticated member, so it is downloaded with the session's Bearer token
 * through the shared adapter and written to the app cache; a plain image URL
 * would be refused. Concurrent requests for the same attachment share one
 * download, and a failed one may be retried.
 */
export function attachmentFileUri(
  reference: MessageAttachment,
  signal: AbortSignal,
): Promise<string> {
  const known = pending.get(reference.id);
  if (known) return known;
  const file = new File(
    Paths.cache,
    `attachment-${reference.id}.${EXTENSIONS[reference.content_type]}`,
  );
  const task = (async () => {
    if (file.exists && file.size === reference.size) return file.uri;
    const bytes = await attachmentsAdapter.download(reference, signal);
    file.create({ overwrite: true });
    file.write(bytes);
    return file.uri;
  })();
  pending.set(reference.id, task);
  task.catch(() => pending.delete(reference.id));
  return task;
}

/** Save a downloaded attachment to a user-chosen folder on Android, or share on iOS. */
export async function openAttachment(reference: MessageAttachment): Promise<boolean> {
  const uri = await attachmentFileUri(reference, new AbortController().signal);
  if (Platform.OS === 'android') {
    let directory: Directory | undefined;
    try {
      directory = await Directory.pickDirectoryAsync();
    } catch {
      // User dismissed the folder picker without choosing a destination.
      return false;
    }
    if (!directory) return false;
    const bytes = await new File(uri).bytes();
    const target = directory.createFile(reference.filename, reference.content_type);
    target.write(bytes);
    return true;
  }
  await Sharing.shareAsync(uri, {
    mimeType: reference.content_type,
    dialogTitle: reference.filename,
  });
  return true;
}
