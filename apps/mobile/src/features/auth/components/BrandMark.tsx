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
    width: 64,
    height: 64,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 18,
    backgroundColor: '#5B63F6',
    shadowColor: '#5B63F6',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.28,
    shadowRadius: 16,
    elevation: 8,
  },
  brandBubble: {
    width: 31,
    height: 25,
    borderWidth: 3,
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
