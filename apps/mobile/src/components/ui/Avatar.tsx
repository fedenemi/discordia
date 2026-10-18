import { useState } from 'react';
import { Image, View } from 'react-native';
import { Icon } from './Icon';
import { theme } from './theme';

export function Avatar({ uri, size = 36 }: { uri?: string | null; size?: number }) {
  const [failed, setFailed] = useState<string>();
  return (
    <View
      accessible={false}
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: theme.colors.brandSoft,
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
      }}>
      {uri && uri !== failed ? (
        <Image
          source={{ uri }}
          style={{ width: size, height: size }}
          onError={() => setFailed(uri)}
        />
      ) : (
        <Icon name="user" color={theme.colors.muted} size={size * 0.6} />
      )}
    </View>
  );
}
