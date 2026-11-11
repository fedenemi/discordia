import { StyleSheet, Text, View } from 'react-native';
import { MotionPressable } from './MotionPressable';
import { theme } from './theme';

export type IconName =
  | 'back'
  | 'close'
  | 'plus'
  | 'edit'
  | 'send'
  | 'attachment'
  | 'more'
  | 'channels'
  | 'settings'
  | 'user'
  | 'microphone'
  | 'headphones'
  | 'hangup'
  | 'check'
  | 'warning'
  | 'trash';

/** Small native line icons keep Android and Web controls visually related without
 * adding a font or native dependency to the installed application. */
export function Icon({
  name,
  color = theme.colors.muted,
  size = 22,
  muted = false,
}: {
  name: IconName;
  color?: string;
  size?: number;
  muted?: boolean;
}) {
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size }}>
      <View
        style={{
          width: 24,
          height: 24,
          transform: [{ scale: size / 24 }],
          transformOrigin: 'top left',
        }}>
        <IconShape name={name} color={color} />
        {muted && <View style={[s.slash, { backgroundColor: color }]} />}
      </View>
    </View>
  );
}

const symbolGlyphs = {
  back: '\u2039',
  close: '\u00d7',
  plus: '+',
  edit: '\u270e',
  send: '\u27a4',
  more: '\u22ef',
  channels: '#',
  settings: '\u2699',
  check: '\u2713',
  warning: '!',
};

function IconShape({ name, color }: { name: IconName; color: string }) {
  const line = { borderColor: color };
  if (name === 'attachment')
    return (
      <View style={s.attachment}>
        <View style={[s.clipOuter, line]} />
        <View style={[s.clipTurn, line]} />
        <View style={[s.clipInner, line]} />
      </View>
    );
  if (name === 'user')
    return (
      <>
        <View style={[s.head, line]} />
        <View style={[s.shoulders, line]} />
      </>
    );
  if (name === 'microphone')
    return (
      <>
        <View style={[s.mic, line]} />
        <View style={[s.micBase, line]} />
        <View style={[s.micStem, { backgroundColor: color }]} />
      </>
    );
  if (name === 'headphones')
    return (
      <>
        <View style={[s.headphones, line]} />
        <View style={[s.earLeft, line]} />
        <View style={[s.earRight, line]} />
      </>
    );
  if (name === 'hangup') return <View style={[s.phone, line]} />;
  if (name === 'trash')
    return (
      <>
        <View style={[s.bin, line]} />
        <View style={[s.binLid, line]} />
        <View style={[s.binHandle, line]} />
      </>
    );
  return <Text style={[s.symbol, { color }]}>{symbolGlyphs[name]}</Text>;
}

export function IconButton({
  icon,
  label,
  onPress,
  disabled,
  selected,
  danger,
  muted,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  selected?: boolean;
  danger?: boolean;
  muted?: boolean;
}) {
  return (
    <MotionPressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, ...(selected === undefined ? {} : { selected }) }}
      disabled={disabled}
      onPress={onPress}
      style={[
        s.button,
        selected && s.selected,
        danger && s.danger,
        disabled && s.disabled,
      ]}>
      <Icon
        name={icon}
        muted={muted}
        color={
          danger ? theme.colors.danger : selected ? theme.colors.brand : theme.colors.text
        }
      />
    </MotionPressable>
  );
}

const s = StyleSheet.create({
  button: {
    width: 48,
    minWidth: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
  },
  selected: { backgroundColor: theme.colors.brandSoft },
  danger: { backgroundColor: '#40202D' },
  disabled: { opacity: 0.45 },
  symbol: {
    width: 24,
    height: 28,
    marginTop: -3,
    textAlign: 'center',
    fontSize: 26,
    lineHeight: 28,
    fontWeight: '500',
  },
  // The open ends overlap on the same vertical strokes before rotation.
  attachment: {
    width: 24,
    height: 24,
    transform: [{ rotate: '42deg' }],
  },
  clipOuter: {
    position: 'absolute',
    left: 5,
    top: 6,
    width: 14,
    height: 16,
    borderWidth: 1.7,
    borderTopWidth: 0,
    borderBottomLeftRadius: 7,
    borderBottomRightRadius: 7,
  },
  clipTurn: {
    position: 'absolute',
    left: 9,
    top: 2,
    width: 10,
    height: 11,
    borderWidth: 1.7,
    borderBottomWidth: 0,
    borderTopLeftRadius: 5,
    borderTopRightRadius: 5,
  },
  clipInner: {
    position: 'absolute',
    left: 9,
    top: 10,
    width: 6,
    height: 8,
    borderWidth: 1.7,
    borderTopWidth: 0,
    borderBottomLeftRadius: 3,
    borderBottomRightRadius: 3,
  },
  head: {
    position: 'absolute',
    top: 3,
    left: 8,
    width: 8,
    height: 8,
    borderWidth: 1.7,
    borderRadius: 5,
  },
  shoulders: {
    position: 'absolute',
    top: 14,
    left: 4,
    width: 16,
    height: 8,
    borderWidth: 1.7,
    borderTopLeftRadius: 9,
    borderTopRightRadius: 9,
    borderBottomWidth: 0,
  },
  mic: {
    position: 'absolute',
    top: 2,
    left: 8,
    width: 8,
    height: 13,
    borderWidth: 1.7,
    borderRadius: 5,
  },
  micBase: {
    position: 'absolute',
    top: 9,
    left: 5,
    width: 14,
    height: 10,
    borderWidth: 1.7,
    borderTopWidth: 0,
    borderBottomLeftRadius: 8,
    borderBottomRightRadius: 8,
  },
  micStem: { position: 'absolute', top: 18, left: 11, width: 2, height: 4 },
  headphones: {
    position: 'absolute',
    top: 3,
    left: 3,
    width: 18,
    height: 17,
    borderWidth: 1.7,
    borderBottomWidth: 0,
    borderTopLeftRadius: 10,
    borderTopRightRadius: 10,
  },
  earLeft: {
    position: 'absolute',
    left: 3,
    top: 12,
    width: 5,
    height: 9,
    borderWidth: 1.7,
    borderRadius: 2,
  },
  earRight: {
    position: 'absolute',
    right: 3,
    top: 12,
    width: 5,
    height: 9,
    borderWidth: 1.7,
    borderRadius: 2,
  },
  phone: {
    position: 'absolute',
    left: 2,
    top: 8,
    width: 20,
    height: 9,
    borderWidth: 3,
    borderBottomWidth: 0,
    borderTopLeftRadius: 12,
    borderTopRightRadius: 12,
  },
  slash: {
    position: 'absolute',
    left: 11,
    top: 0,
    width: 2,
    height: 26,
    transform: [{ rotate: '-45deg' }],
    borderRadius: 2,
  },
  bin: {
    position: 'absolute',
    left: 6,
    top: 8,
    width: 12,
    height: 13,
    borderWidth: 1.7,
    borderRadius: 2,
  },
  binLid: { position: 'absolute', left: 4, top: 5, width: 16, borderTopWidth: 1.7 },
  binHandle: {
    position: 'absolute',
    left: 9,
    top: 2,
    width: 6,
    height: 4,
    borderWidth: 1.7,
    borderBottomWidth: 0,
    borderRadius: 2,
  },
});
