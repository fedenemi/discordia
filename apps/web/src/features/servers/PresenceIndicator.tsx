import {
  getPresencePresentation,
  type PresenceStatus,
} from '@discordia/shared';

export type PresenceIndicatorProps = Readonly<{
  status?: PresenceStatus | null;
  className?: string;
}>;

export function PresenceIndicator({
  status,
  className = '',
}: PresenceIndicatorProps) {
  const presentation = getPresencePresentation(status);
  const classes = [
    'presence-indicator',
    `presence-indicator--${presentation.colorKey}`,
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <span
      className={classes}
      role="status"
      aria-label={presentation.ariaLabel}
      title={presentation.label}
    >
      <span className="presence-indicator__symbol" aria-hidden="true">
        {presentation.symbol}
      </span>
      <span className="presence-indicator__label">{presentation.label}</span>
    </span>
  );
}
