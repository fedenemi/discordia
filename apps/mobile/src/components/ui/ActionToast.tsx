import {
  createContext,
  useContext,
  useEffect,
  useId,
  useState,
  type ReactNode,
} from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import {
  ActionToastProvider,
  useActionToasts,
  useActionToastMessage,
  useActionToastExpiry,
  useCopyActionError,
  type ActionToast as Notice,
} from '@discordia/shared';

type Layers = { active: string[]; register: (id: string) => () => void };
const LayerContext = createContext<Layers | null>(null);

/** Native Modals have separate windows. Only the top visible window presents
 * feedback, while the application provider retains it across dismissal. */
export function ToastProvider({ children }: { children?: ReactNode }) {
  return (
    <ActionToastProvider>
      <ToastLayers>{children}</ToastLayers>
    </ActionToastProvider>
  );
}
function ToastLayers({ children }: { children?: ReactNode }) {
  const [active, setActive] = useState<string[]>([]);
  const [register] = useState(() => (id: string) => {
    setActive(current => [...current, id]);
    return () => setActive(current => current.filter(value => value !== id));
  });
  useActionToastExpiry();
  return (
    <LayerContext.Provider value={{ active, register }}>
      <View style={s.root}>
        {children}
        <ToastViewport />
      </View>
    </LayerContext.Provider>
  );
}
export function ToastSurface({ visible = true }: { visible?: boolean }) {
  const layers = useContext(LayerContext);
  const register = layers?.register;
  const id = useId();
  useEffect(() => {
    if (visible) return register?.(id);
  }, [visible, register, id]);
  return visible ? <ToastViewport surface={id} /> : null;
}
export function ActionToast({
  message,
  tone = 'error',
}: {
  message?: string;
  tone?: Notice['tone'];
}) {
  const toasts = useActionToasts();
  if (!toasts)
    return (
      <ToastProvider>
        <Publish message={message} tone={tone} />
      </ToastProvider>
    );
  return <Publish message={message} tone={tone} />;
}
function Publish({ message, tone }: { message?: string; tone: Notice['tone'] }) {
  useActionToastMessage(message, tone);
  return null;
}
export function ToastViewport({ surface }: { surface?: string }) {
  const toasts = useActionToasts();
  const layers = useContext(LayerContext);
  if (layers?.active.at(-1) !== surface || !toasts?.items.length) return null;
  return (
    <KeyboardAvoidingView
      pointerEvents="box-none"
      style={s.overlay}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <View pointerEvents="box-none" style={s.viewport}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.stack}>
          {toasts.items.slice(0, 1).map(item => (
            <ToastCard
              key={item.id}
              item={item}
              dismiss={() => toasts.dismiss(item.id)}
            />
          ))}
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  );
}
function ToastCard({ item, dismiss }: { item: Notice; dismiss: () => void }) {
  const {
    feedback: copy,
    pending,
    copy: copyError,
  } = useCopyActionError(
    item.message,
    Clipboard.setStringAsync,
    'No se pudo copiar. Mantené presionado el mensaje para copiarlo.',
  );
  const error = item.tone === 'error';
  const isMention = item.source === 'notification-mention';
  return (
    <View style={[s.card, error && s.error, isMention && s.mentionCard]}>
      <Text
        accessible={false}
        style={[s.icon, error && s.errorText, isMention && s.mentionIcon]}>
        {isMention ? '@' : error ? '!' : '✓'}
      </Text>
      <View style={s.content}>
        <Text
          selectable
          accessibilityRole={error ? 'alert' : undefined}
          accessibilityLiveRegion="polite"
          style={[s.text, error && s.errorText, isMention && s.mentionText]}>
          {item.message}
        </Text>
        {!!copy && (
          <Text accessibilityLiveRegion="polite" style={s.errorText}>
            {copy}
          </Text>
        )}
      </View>
      {error && <ErrorActions pending={pending} copy={copyError} dismiss={dismiss} />}
    </View>
  );
}
const s = StyleSheet.create({
  root: { flex: 1 },
  overlay: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 1400,
    elevation: 24,
  },
  viewport: {
    position: 'absolute',
    zIndex: 1400,
    elevation: 24,
    bottom: 32,
    left: 12,
    right: 12,
    maxHeight: '45%',
  },
  stack: { gap: 8, alignItems: 'center' },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    maxWidth: 560,
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#285C48',
    backgroundColor: '#14251F',
  },
  error: { borderColor: '#A85060', backgroundColor: '#24161E' },
  mentionCard: { borderColor: '#7C5CFC', backgroundColor: '#1C192E' },
  icon: { color: '#8FE0B7', fontSize: 18, fontWeight: '700' },
  mentionIcon: { color: '#B69EFF', fontSize: 18, fontWeight: '700' },
  text: { color: '#8FE0B7', fontSize: 14, lineHeight: 20 },
  mentionText: { color: '#E0D8FF' },
  errorText: { color: '#FFB0B5' },
  content: { flexShrink: 1 },
  button: {
    minHeight: 48,
    minWidth: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#A85060',
  },
});

function ErrorActions({
  pending,
  copy,
  dismiss,
}: {
  pending: boolean;
  copy: () => Promise<void>;
  dismiss: () => void;
}) {
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Copiar error"
        disabled={pending}
        onPress={() => void copy()}
        style={s.button}>
        <Text style={s.errorText}>⧉</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Cerrar notificación"
        onPress={dismiss}
        style={s.button}>
        <Text style={s.errorText}>×</Text>
      </Pressable>
    </>
  );
}
