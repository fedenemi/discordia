import { useEffect, useRef, useState } from 'react';
import { Image, Pressable, Text, View } from 'react-native';
import {
  MessageAttachmentError,
  createGatewayMessageAttachments,
  type MessageAttachment,
  type useAttachmentDraft,
} from '@discordia/shared';
import { IconButton } from '../../components/ui/Icon';
import { loadMobileConfig } from '../../core/config';
import { prepareMobileMessageAttachment } from '../../core/mobileMessageAttachments';
export function AttachmentPicker({
  draft,
  disabled = false,
}: {
  draft: ReturnType<typeof useAttachmentDraft>;
  disabled?: boolean;
}) {
  return (
    <IconButton
      icon="attachment"
      label="Adjuntar archivos"
      disabled={disabled || draft.busy || draft.locked}
      onPress={() => {
        void draft.add(async signal => {
          const DocumentPicker = await import('expo-document-picker');
          const result = await DocumentPicker.getDocumentAsync({
            multiple: true,
            copyToCacheDirectory: false,
            type: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
          });
          if (result.canceled) return [];
          if (result.assets.length + draft.files.length > 5)
            throw new MessageAttachmentError('invalid');
          // Android grants read access to the original document URI. Keep it
          // read-only: it belongs to the user, not the application's cache.
          return Promise.all(
            result.assets.map(asset =>
              prepareMobileMessageAttachment(asset.uri, asset.name, signal),
            ),
          );
        });
      }}
    />
  );
}

export function AttachmentDraftPreview({
  draft,
}: {
  draft: ReturnType<typeof useAttachmentDraft>;
}) {
  if (!draft.files.length && !draft.busy && !draft.error) return null;
  return (
    <View>
      {draft.files.map((file, index) => (
        <View key={index}>
          <Text style={{ color: '#fff' }}>
            {file.filename} · {Math.ceil(file.bytes.length / 1024)} KiB
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Quitar ${file.filename}`}
            disabled={draft.busy || draft.locked}
            onPress={() => draft.remove(index)}
            style={{ padding: 12 }}>
            <Text style={{ color: '#bca6ff' }}>Quitar</Text>
          </Pressable>
        </View>
      ))}
      {draft.busy && (
        <Text accessibilityLiveRegion="polite" style={{ color: '#fff' }}>
          Preparando o enviando archivos…
        </Text>
      )}
      {!!draft.error && (
        <Text accessibilityRole="alert" style={{ color: '#ffaaaa' }}>
          {draft.error}
        </Text>
      )}
    </View>
  );
}
export function MessageAttachments({
  files = [],
}: {
  files?: readonly MessageAttachment[];
}) {
  return (
    <View>
      {files.map(file => (
        <Attachment key={file.id} file={file} />
      ))}
    </View>
  );
}
function Attachment({ file }: { file: MessageAttachment }) {
  const lifetime = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  const [uri, setUri] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    let cached: import('expo-file-system').File | undefined;
    if (file.content_type.startsWith('image/'))
      void createGatewayMessageAttachments(loadMobileConfig().apiBaseUrl)
        .download(file, controller.signal)
        .then(async bytes => {
          const { File, Paths } = await import('expo-file-system');
          const { randomUUID } = await import('expo-crypto');
          if (controller.signal.aborted) return;
          const temporary = new File(Paths.cache, `attachment-${randomUUID()}`);
          cached = temporary;
          temporary.create();
          temporary.write(bytes);
          setUri(temporary.uri);
        })
        .catch(() => {
          if (!controller.signal.aborted) setError('Adjunto no disponible.');
        });
    return () => {
      controller.abort();
      if (cached?.exists) cached.delete();
    };
  }, [file]);
  async function share() {
    setError('');
    try {
      const Sharing = await import('expo-sharing');
      const { File, Paths } = await import('expo-file-system');
      const { randomUUID } = await import('expo-crypto');
      if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing unavailable');
      const signal = lifetime.current.signal;
      const bytes = await createGatewayMessageAttachments(
        loadMobileConfig().apiBaseUrl,
      ).download(file, signal);
      if (signal.aborted) return;
      const cached = new File(
        Paths.cache,
        `attachment-${randomUUID()}.${file.content_type === 'application/pdf' ? 'pdf' : file.content_type.split('/')[1]}`,
      );
      cached.create();
      cached.write(bytes);
      // Recipients may read after the chooser closes; the OS owns later cache eviction.
      await Sharing.shareAsync(cached.uri, {
        mimeType: file.content_type,
        dialogTitle: file.filename,
      });
    } catch {
      setError('No pudimos abrir el archivo.');
    }
  }
  return (
    <View>
      {!!uri && (
        <Image
          source={{ uri }}
          accessibilityLabel={file.filename}
          style={{ width: 240, maxWidth: '100%', height: 180, resizeMode: 'contain' }}
        />
      )}
      <Pressable
        accessibilityRole="button"
        onPress={() => void share()}
        style={{ padding: 12 }}>
        <Text style={{ color: '#bca6ff' }}>Abrir o guardar {file.filename}</Text>
      </Pressable>
      {!!error && (
        <Text accessibilityRole="alert" style={{ color: '#ffaaaa' }}>
          {error}
        </Text>
      )}
    </View>
  );
}
