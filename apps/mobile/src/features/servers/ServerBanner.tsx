import { useState } from 'react';
import { Image } from 'react-native';
/** A missing/failed banner occupies no header space and never blocks navigation. */
export function ServerBanner({ url }: { url?: string }) {
  const [failed, setFailed] = useState<string>();
  const [ratio, setRatio] = useState(3);
  if (!url || failed === url) return null;
  return (
    <Image
      key={url}
      source={{ uri: url }}
      accessible={false}
      resizeMode="contain"
      onLoad={event => {
        const { width, height } = event.nativeEvent.source;
        if (width > 0 && height > 0) setRatio(width / height);
      }}
      onError={() => setFailed(url)}
      style={{ width: '100%', aspectRatio: ratio, borderRadius: 12, marginBottom: 12 }}
    />
  );
}
