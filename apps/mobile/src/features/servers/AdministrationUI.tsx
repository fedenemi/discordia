import { ActivityTextInput as TextInput } from '../../components/ui/ActivityTextInput';
import { useState } from 'react';
import { Image, Keyboard, ScrollView, StyleSheet, Text, View } from 'react-native';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { theme } from '../../components/ui/theme';

export function MemberAvatar({ name, uri }: { name: string; uri?: string | null }) {
  const [failed, setFailed] = useState<string>();
  return (
    <View style={admin.avatar} accessible={false}>
      {uri && failed !== uri ? (
        <Image
          source={{ uri }}
          style={admin.avatarImage}
          onError={() => setFailed(uri)}
        />
      ) : (
        <Text style={admin.avatarText}>{name.trim().slice(0, 2).toUpperCase()}</Text>
      )}
    </View>
  );
}

type Icon = 'edit' | 'delete' | 'move' | 'close' | 'up' | 'down' | 'back';

export function AdminIconButton({
  icon,
  label,
  onPress,
  disabled = false,
}: {
  icon: Icon;
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[admin.iconButton, disabled && admin.disabled]}>
      {icon === 'delete' ? (
        <View accessible={false} style={admin.trash}>
          <View style={admin.trashLid} />
          <View style={admin.trashHandle} />
        </View>
      ) : (
        <Text accessible={false} style={admin.iconText}>
          {{ edit: '✎', move: '↕', close: '×', up: '⌃', down: '⌄', back: '‹' }[icon]}
        </Text>
      )}
    </Pressable>
  );
}

export type SearchOption = { id: string; label: string; avatarUrl?: string | null };

/** Keep search within the loaded page; paging remains owned by the feature hook. */
export function AdminSearchSelect({
  label,
  valueLabel,
  options,
  onSelect,
  disabled = false,
  people = false,
}: {
  label: string;
  options: readonly SearchOption[];
  onSelect: (id: string) => void;
  disabled?: boolean;
  people?: boolean;
  valueLabel?: string;
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const matches = options.filter(option =>
    option.label.toLocaleLowerCase('es').includes(query.toLocaleLowerCase('es')),
  );
  return (
    <View style={admin.searchSelect}>
      <TextInput
        accessibilityLabel={label}
        placeholder={valueLabel ?? label}
        value={query}
        placeholderTextColor={theme.colors.muted}
        editable={!disabled}
        onFocus={() => setOpen(true)}
        onChangeText={value => {
          setQuery(value);
          setOpen(true);
        }}
        style={admin.input}
        autoCorrect={false}
      />
      {open && !disabled && (
        <View style={admin.dropdown}>
          <ScrollView
            nestedScrollEnabled
            keyboardShouldPersistTaps="handled"
            style={admin.options}>
            {matches.map(option => (
              <Pressable
                key={option.id}
                accessibilityRole="button"
                accessibilityLabel={option.label}
                style={admin.option}
                onPress={() => {
                  Keyboard.dismiss();
                  onSelect(option.id);
                  setQuery('');
                  setOpen(false);
                }}>
                {people && <MemberAvatar name={option.label} uri={option.avatarUrl} />}
                <Text style={admin.body}>{option.label}</Text>
              </Pressable>
            ))}
            {!matches.length && (
              <Text style={[admin.muted, admin.option]}>
                Sin resultados en la lista cargada.
              </Text>
            )}
          </ScrollView>
          <Pressable
            accessibilityRole="button"
            onPress={() => setOpen(false)}
            style={admin.option}>
            <Text style={admin.muted}>Cerrar</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

export const admin = StyleSheet.create({
  workspace: { gap: 12, minWidth: 0 },
  card: {
    gap: 10,
    minWidth: 0,
    padding: 12,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  grow: { flex: 1, minWidth: 0 },
  title: { color: theme.colors.text, fontSize: 18, fontWeight: '700', flexShrink: 1 },
  body: { color: theme.colors.text, fontSize: 15, lineHeight: 21, flexShrink: 1 },
  muted: { color: theme.colors.muted, fontSize: 13, lineHeight: 19, flexShrink: 1 },
  error: { color: '#FFB1B9', fontSize: 14, lineHeight: 21 },
  divider: {
    gap: 10,
    paddingTop: 12,
    borderTopWidth: 1,
    borderColor: theme.colors.border,
  },
  input: {
    minHeight: 48,
    minWidth: 0,
    color: theme.colors.text,
    fontSize: 15,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.background,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  dashed: {
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
    borderStyle: 'dashed',
    borderWidth: 1,
    borderColor: '#777496',
    borderRadius: 12,
  },
  plus: { color: '#C4C1FF', fontSize: 28, lineHeight: 34 },
  badge: {
    color: '#D1CEFF',
    backgroundColor: theme.colors.brandSoft,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 20,
    fontSize: 11,
    fontWeight: '600',
    overflow: 'hidden',
  },
  iconButton: {
    width: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
  },
  iconText: { fontSize: 24, lineHeight: 30, color: theme.colors.muted },
  trash: {
    width: 14,
    height: 16,
    borderWidth: 1.5,
    borderColor: '#E8A4AD',
    borderRadius: 2,
    marginTop: 4,
  },
  trashLid: {
    position: 'absolute',
    top: -4,
    left: -3,
    width: 18,
    height: 1.5,
    backgroundColor: '#E8A4AD',
  },
  trashHandle: {
    position: 'absolute',
    top: -7,
    left: 3,
    width: 6,
    height: 3,
    borderWidth: 1.5,
    borderBottomWidth: 0,
    borderColor: '#E8A4AD',
    borderTopLeftRadius: 2,
    borderTopRightRadius: 2,
  },
  avatar: {
    width: 30,
    height: 30,
    borderRadius: 10,
    backgroundColor: theme.colors.brandSoft,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarImage: { width: '100%', height: '100%' },
  avatarText: { color: '#D1CEFF', fontSize: 11, fontWeight: '700' },
  searchSelect: { gap: 4, minWidth: 0 },
  dropdown: {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 12,
    backgroundColor: theme.colors.raised,
    overflow: 'hidden',
  },
  options: { maxHeight: 240 },
  option: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  disabled: { opacity: 0.45 },
});
