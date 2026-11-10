import { StyleSheet } from 'react-native';
import { theme } from '../../components/ui/theme';
export const styles = StyleSheet.create({
  body: { flex: 1, backgroundColor: theme.colors.surface },
  content: { padding: 24, gap: 24 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 12,
  },
  section: { gap: 12 },
  title: { color: theme.colors.text, fontSize: 26, fontWeight: '700', flexShrink: 1 },
  heading: { color: theme.colors.text, fontSize: 18, fontWeight: '600', marginTop: 12 },
  text: { color: theme.colors.text, fontSize: 16, lineHeight: 25 },
  hint: { color: theme.colors.muted, fontSize: 15, lineHeight: 24 },
  server: { flexDirection: 'row', gap: 12, alignItems: 'center', minHeight: 48 },
  serverName: { flex: 1 },
  action: {
    minHeight: 48,
    minWidth: 48,
    padding: 12,
    borderRadius: 12,
    backgroundColor: theme.colors.raised,
    justifyContent: 'center',
  },
  trigger: {
    minHeight: 48,
    minWidth: 48,
    padding: 4,
    justifyContent: 'center',
    borderRadius: 8,
  },
});
