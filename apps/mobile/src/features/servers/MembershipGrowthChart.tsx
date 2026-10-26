import { useState } from 'react';
import { Text, View, StyleSheet } from 'react-native';
import { membershipChartPoints, type ServerIndicator } from '@discordia/shared';
import { theme } from '../../components/ui/theme';

export function MembershipGrowthChart({ metric }: { metric: ServerIndicator }) {
  const [width, setWidth] = useState(0);
  const { points, segments, maximum } = membershipChartPoints(metric);
  return (
    <View importantForAccessibility="no-hide-descendants">
      <Text style={styles.text}>Miembros · 0–{maximum}</Text>
      <View
        style={styles.chart}
        onLayout={event => setWidth(event.nativeEvent.layout.width)}>
        <View style={styles.axis} />
        {segments.map(({ from, to }) => {
          const dx = ((to.x - from.x) * width) / 100;
          const dy = ((to.y - from.y) * 160) / 100;
          return (
            <View
              key={to.date}
              style={[
                styles.line,
                {
                  left: `${from.x}%`,
                  top: `${from.y}%`,
                  width: Math.hypot(dx, dy),
                  transform: [{ rotate: `${Math.atan2(dy, dx)}rad` }],
                },
              ]}
            />
          );
        })}
        {points.map(point => (
          <View
            key={point.date}
            style={[styles.point, { left: `${point.x}%`, top: `${point.y}%` }]}
          />
        ))}
      </View>
      <View style={styles.dates}>
        <Text style={styles.text}>{metric.daily[0]?.date}</Text>
        <Text style={styles.text}>{metric.daily.at(-1)?.date}</Text>
      </View>
    </View>
  );
}
const styles = StyleSheet.create({
  text: { color: theme.colors.text, flexShrink: 1 },
  chart: { height: 160 },
  dates: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  axis: {
    position: 'absolute',
    left: '8%',
    right: '8%',
    top: '92%',
    height: 1,
    backgroundColor: theme.colors.border,
  },
  line: {
    position: 'absolute',
    height: 2,
    backgroundColor: theme.colors.brand,
    transformOrigin: 'left center',
  },
  point: {
    position: 'absolute',
    width: 6,
    height: 6,
    marginLeft: -3,
    marginTop: -3,
    borderRadius: 3,
    backgroundColor: theme.colors.brand,
  },
});
