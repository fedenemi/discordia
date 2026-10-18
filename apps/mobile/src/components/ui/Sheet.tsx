import type { ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MotionModal } from './MotionModal';
import { IconButton } from './Icon';
import { theme } from './theme';
import { usePortraitLayout } from './usePortraitLayout';

/** Native Back and the scrim share the caller's pending-operation guard. The
 * form remains scrollable above the keyboard; tablets use a centered dialog. */
type SheetProps = {
  title: string;
  children: ReactNode;
  close: () => void;
  locked?: boolean;
};

export function Sheet({ title, children, close, locked = false }: SheetProps) {
  const { width } = useWindowDimensions();
  const centered = usePortraitLayout() || width >= 600;
  const insets = useSafeAreaInsets();
  const dismiss = () => {
    if (!locked) close();
  };
  return (
    <MotionModal visible transparent onRequestClose={dismiss}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={[s.backdrop, centered && s.center, { paddingTop: insets.top + 12 }]}>
        <Pressable
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          onPress={dismiss}
          style={StyleSheet.absoluteFill}
        />
        <View
          accessibilityViewIsModal
          style={[
            s.panel,
            centered && s.tablet,
            { paddingBottom: Math.max(insets.bottom, 12) },
          ]}>
          {!centered && <View accessible={false} style={s.handle} />}
          <SheetHeading title={title} locked={locked} close={dismiss} />
          <ScrollView
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
            keyboardDismissMode="on-drag"
            contentContainerStyle={s.content}>
            {children}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </MotionModal>
  );
}

function SheetHeading({ title, locked, close }: Omit<SheetProps, 'children'>) {
  return (
    <View style={s.header}>
      <Text accessibilityRole="header" style={s.title}>
        {title}
      </Text>
      <IconButton
        icon="close"
        label={`Cerrar ${title.toLocaleLowerCase('es')}`}
        disabled={locked}
        onPress={close}
      />
    </View>
  );
}

const s = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: '#060711B8' },
  center: { justifyContent: 'center', paddingHorizontal: 12, paddingBottom: 12 },
  panel: {
    maxHeight: '92%',
    width: '100%',
    maxWidth: 520,
    alignSelf: 'center',
    flexShrink: 1,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    backgroundColor: theme.colors.surface,
    overflow: 'hidden',
  },
  tablet: { borderRadius: 18 },
  handle: {
    width: 32,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
    backgroundColor: theme.colors.border,
    marginTop: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 16,
    paddingRight: 4,
    gap: 8,
    borderBottomWidth: 1,
    borderColor: theme.colors.border,
    experimental_backgroundImage: 'linear-gradient(115deg, #262842, #151722)',
  },
  title: {
    flex: 1,
    color: theme.colors.text,
    fontSize: 18,
    fontWeight: '700',
    paddingVertical: 12,
  },
  content: { padding: 16, gap: 12 },
});
