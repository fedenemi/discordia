import { theme } from '../../../components/ui/theme';
import { StyleSheet, View } from 'react-native';

export function BrandMark() {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={styles.brandMark}>
      <View style={styles.brandBubble}>
        <View style={styles.brandBubbleTail} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  brandMark: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 14,
    backgroundColor: theme.colors.action,
    shadowColor: theme.colors.action,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.28,
    shadowRadius: 16,
    elevation: 2,
  },
  brandBubble: {
    width: 25,
    height: 20,
    borderWidth: 2,
    borderColor: '#FFFFFF',
    borderRadius: 6,
  },
  brandBubbleTail: {
    position: 'absolute',
    bottom: -6,
    left: 5,
    width: 9,
    height: 9,
    borderBottomWidth: 3,
    borderLeftWidth: 3,
    borderColor: '#FFFFFF',
    transform: [{ skewY: '-35deg' }],
  },
});
