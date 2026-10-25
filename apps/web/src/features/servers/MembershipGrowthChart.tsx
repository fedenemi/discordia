import { membershipChartPoints, type ServerIndicator } from '@discordia/shared';

export function MembershipGrowthChart({ metric }: { metric: ServerIndicator }) {
  const { points, segments, maximum } = membershipChartPoints(metric);
  return (
    <div className="membership-growth-chart" aria-hidden="true">
      <span>Miembros · 0–{maximum}</span>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none">
        <line x1="8" y1="92" x2="92" y2="92" className="membership-axis" />
        {segments.map(({ from, to }) => (
          <line key={to.date} x1={from.x} y1={from.y} x2={to.x} y2={to.y} />
        ))}
        {points.map((point) => (
          <ellipse key={point.date} cx={point.x} cy={point.y} rx="0.7" ry="2" />
        ))}
      </svg>
      <div className="membership-chart-dates">
        <span>{metric.daily[0]?.date}</span>
        <span>{metric.daily.at(-1)?.date}</span>
      </div>
    </div>
  );
}
