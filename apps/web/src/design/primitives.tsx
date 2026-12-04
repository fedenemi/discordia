import { AnimatePresence, motion } from 'motion/react';
import {
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

import { popIn, spring } from './motion';
import './primitives.css';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'ghost' | 'danger';
  busy?: boolean;
};

/** Primary uses the accent gradient; ghost and danger stay flat and compact. */
export function Button({
  variant = 'primary',
  busy = false,
  disabled,
  children,
  className = '',
  ...rest
}: ButtonProps) {
  return (
    <button
      type="button"
      {...rest}
      className={`ui-button ui-button--${variant} ${className}`}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
    >
      {busy ? <span className="ui-spinner" aria-hidden="true" /> : null}
      <span className="ui-button__label">{children}</span>
    </button>
  );
}

type IconButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  active?: boolean;
  danger?: boolean;
  children: ReactNode;
};

/** Square icon control. `label` is both the accessible name and the tooltip. */
export function IconButton({
  label,
  active = false,
  danger = false,
  children,
  className = '',
  ...rest
}: IconButtonProps) {
  return (
    <Tooltip label={label}>
      <button
        type="button"
        {...rest}
        aria-label={label}
        aria-pressed={rest['aria-pressed'] ?? (active || undefined)}
        className={`ui-icon-button ${active ? 'is-active' : ''} ${danger ? 'is-danger' : ''} ${className}`}
      >
        {children}
      </button>
    </Tooltip>
  );
}

type FieldProps = InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  error?: string;
};

/** Labelled input whose error stays beside the field and is announced. */
export function Field({ label, error, id, ...rest }: FieldProps) {
  const generated = useId();
  const inputId = id ?? generated;
  const errorId = `${inputId}-error`;
  return (
    <div className={`ui-field ${error ? 'has-error' : ''}`}>
      <label htmlFor={inputId}>{label}</label>
      <input
        {...rest}
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
      />
      <AnimatePresence initial={false}>
        {error ? (
          <motion.p
            id={errorId}
            role="alert"
            className="ui-field__error"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
          >
            {error}
          </motion.p>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

type TooltipProps = {
  label: string;
  side?: 'top' | 'right';
  children: ReactNode;
};

/**
 * Hover and keyboard-focus tooltip. It is decorative (`aria-hidden`): the
 * wrapped control must carry its own accessible name, so screen readers never
 * hear the label twice.
 */
export function Tooltip({ label, side = 'top', children }: TooltipProps) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number }>();

  function show() {
    const rect = anchor.current?.getBoundingClientRect();
    if (!rect) return;
    setPosition(
      side === 'right'
        ? { left: rect.right + 10, top: rect.top + rect.height / 2 }
        : { left: rect.left + rect.width / 2, top: rect.top - 6 },
    );
  }

  const popup = (
    <AnimatePresence>
      {position ? (
        <motion.span
          aria-hidden="true"
          className={`ui-tooltip ui-tooltip--${side}`}
          style={{ left: position.left, top: position.top }}
          variants={popIn}
          initial="hidden"
          animate="visible"
          exit="exit"
        >
          {label}
        </motion.span>
      ) : null}
    </AnimatePresence>
  );

  return (
    <span
      ref={anchor}
      className="ui-tooltip-anchor"
      onMouseEnter={show}
      onMouseLeave={() => setPosition(undefined)}
      onFocus={show}
      onBlur={() => setPosition(undefined)}
    >
      {children}
      {typeof document === 'undefined'
        ? popup
        : createPortal(popup, document.body)}
    </span>
  );
}

export type PresenceTone = 'online' | 'idle' | 'busy' | 'offline';

type AvatarProps = {
  name: string;
  src?: string | null;
  size?: number;
  presence?: PresenceTone;
};

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.slice(0, 2).map((word) => [...word][0] ?? '');
  return letters.join('').toLocaleUpperCase('es-AR') || '?';
}

/** Hue derived from the name so a missing image still looks intentional. */
function hueFor(name: string): number {
  let hash = 0;
  for (const char of name)
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 360;
  return hash;
}

/** Squircle avatar with an optional presence dot that morphs between states. */
export function Avatar({ name, src, size = 32, presence }: AvatarProps) {
  return (
    <span className="ui-avatar" style={{ width: size, height: size }}>
      {src ? (
        <img src={src} alt="" loading="lazy" />
      ) : (
        <span
          className="ui-avatar__fallback"
          style={{
            background: `hsl(${hueFor(name)} 62% 46%)`,
            fontSize: size * 0.4,
          }}
        >
          {initials(name)}
        </span>
      )}
      {presence ? (
        <motion.span
          layout
          transition={spring('snappy')}
          className={`ui-presence ui-presence--${presence}`}
          role="img"
          aria-label={presenceLabel[presence]}
        />
      ) : null}
    </span>
  );
}

const presenceLabel: Record<PresenceTone, string> = {
  online: 'En línea',
  idle: 'Ausente',
  busy: 'No molestar',
  offline: 'Desconectado',
};

/** Shimmering placeholder sized like the content it stands in for. */
export function Skeleton({
  width = '100%',
  height = 12,
}: {
  width?: number | string;
  height?: number;
}) {
  return (
    <span
      className="ui-skeleton"
      style={{ width, height }}
      aria-hidden="true"
    />
  );
}

/** Small count or dot badge; `count` 0 renders nothing. */
export function Badge({ count, label }: { count: number; label: string }) {
  return (
    <AnimatePresence>
      {count > 0 ? (
        <motion.span
          className="ui-badge"
          aria-label={label}
          initial={{ scale: 0 }}
          animate={{ scale: 1 }}
          exit={{ scale: 0 }}
          transition={spring('bouncy')}
        >
          {count > 99 ? '99+' : count}
        </motion.span>
      ) : null}
    </AnimatePresence>
  );
}

/** "@" marker for a pending mention; nothing is rendered when inactive. */
export function MentionBadge({
  active = false,
  label,
}: {
  active?: boolean;
  label: string;
}) {
  return (
    <AnimatePresence>
      {active ? (
        <motion.span
          className="ui-badge"
          role="img"
          aria-label={label}
          initial={{ scale: 0 }}
          animate={{ scale: 1 }}
          exit={{ scale: 0 }}
          transition={spring('bouncy')}
        >
          @
        </motion.span>
      ) : null}
    </AnimatePresence>
  );
}

type SegmentedProps<T extends string> = {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
};

/** Small set of mutually exclusive choices shown side by side. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: SegmentedProps<T>) {
  return (
    <div className="ui-segmented" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          className={option.value === value ? 'is-selected' : ''}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
