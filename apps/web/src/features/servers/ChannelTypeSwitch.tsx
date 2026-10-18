import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from 'react';
import './channel-type-switch.css';

type Kind = 'text' | 'voice';
type Props = {
  id: string;
  value: Kind;
  disabled: boolean;
  onChange: (kind: Kind) => void;
};
type Gesture = {
  pointerId: number;
  startX: number;
  position: number;
  travel: number;
  moved: boolean;
};

export function ChannelTypeSwitch({ id, value, disabled, onChange }: Props) {
  const swipe = useTypeSwipe(value, disabled, onChange);
  const position = swipe.position ?? (value === 'voice' ? 1 : 0);
  return (
    <>
      <button
        id={id}
        ref={swipe.control}
        type="button"
        role="switch"
        className="channel-type-switch"
        aria-label="Canal de voz"
        aria-checked={value === 'voice'}
        aria-describedby={`${id}-description`}
        disabled={disabled}
        data-dragging={swipe.position !== null || undefined}
        data-preview={position >= 0.5 ? 'voice' : 'text'}
        style={{ '--type-position': position } as CSSProperties}
        {...swipe.handlers}
        onKeyDown={(event) => {
          const next = switchKey(event.key);
          if (next) {
            event.preventDefault();
            swipe.cancel();
            onChange(next);
          }
        }}
      >
        <span className="channel-type-thumb" aria-hidden="true" />
        <span className="channel-type-label" aria-hidden="true">
          Texto
        </span>
        <span className="channel-type-label" aria-hidden="true">
          Voz
        </span>
      </button>
      <span id={`${id}-description`} className="visually-hidden">
        Desactivado: texto. Activado: voz.
      </span>
    </>
  );
}

/** Preview thumb movement locally; only pointer release commits a new type.
 * Native click supplies tap/Space/Enter. A completed swipe consumes its generated
 * click so the type does not toggle twice. Canceled gestures and pending submits
 * discard the preview, while pan-y leaves vertical touch scrolling available.
 */
function useTypeSwipe(
  value: Kind,
  disabled: boolean,
  onChange: Props['onChange'],
) {
  const control = useRef<HTMLButtonElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const suppressClick = useRef(false);
  const [position, setPosition] = useState<number | null>(null);
  const cancel = useCallback(() => {
    const current = gesture.current;
    gesture.current = null;
    setPosition(null);
    if (current && control.current?.hasPointerCapture(current.pointerId))
      control.current.releasePointerCapture(current.pointerId);
  }, []);
  useEffect(() => {
    if (disabled) cancel();
  }, [disabled, cancel]);
  const handlers = {
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      if (disabled || !event.isPrimary || event.button !== 0) return;
      suppressClick.current = false;
      gesture.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        position: value === 'voice' ? 1 : 0,
        travel: (event.currentTarget.getBoundingClientRect().width - 6) / 2,
        moved: false,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
      event.currentTarget.focus();
    },
    onPointerMove: (event: PointerEvent<HTMLButtonElement>) => {
      const current = gesture.current;
      if (!current || current.pointerId !== event.pointerId) return;
      if (Math.abs(event.clientX - current.startX) < 5 && !current.moved)
        return;
      current.moved = true;
      setPosition(swipePosition(current, event.clientX));
    },
    onPointerUp: (event: PointerEvent<HTMLButtonElement>) => {
      const current = gesture.current;
      if (!current || current.pointerId !== event.pointerId) return;
      cancel();
      if (current.moved && !disabled) {
        suppressClick.current = true;
        onChange(
          swipePosition(current, event.clientX) >= 0.5 ? 'voice' : 'text',
        );
      }
    },
    onPointerCancel: cancel,
    onLostPointerCapture: () => {
      if (gesture.current) cancel();
    },
    onClick: (event: { detail: number }) => {
      if (suppressClick.current && event.detail > 0) {
        suppressClick.current = false;
        return;
      }
      suppressClick.current = false;
      if (!disabled) onChange(value === 'text' ? 'voice' : 'text');
    },
  };
  return { control, position, cancel, handlers };
}

function swipePosition(gesture: Gesture, x: number) {
  return Math.min(
    1,
    Math.max(
      0,
      gesture.position + (x - gesture.startX) / Math.max(1, gesture.travel),
    ),
  );
}

function switchKey(key: string): Kind | undefined {
  if (['ArrowLeft', 'ArrowDown', 'Home'].includes(key)) return 'text';
  if (['ArrowRight', 'ArrowUp', 'End'].includes(key)) return 'voice';
}
