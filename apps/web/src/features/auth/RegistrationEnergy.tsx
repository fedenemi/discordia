import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react';
import './registration-energy.css';

type Origin = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;
type Celebrate = (
  origin: Origin | undefined,
  reveal: () => void,
  dashboard?: boolean,
) => void;
type DashboardPhase = 'idle' | 'waiting' | 'assembling' | 'complete';
const RegistrationDashboard = createContext({
  phase: 'idle' as DashboardPhase,
  cancel: () => {},
});
export const useRegistrationDashboardReveal = () =>
  useContext(RegistrationDashboard);
const RegistrationEnergy = createContext<Celebrate>((_origin, reveal) =>
  reveal(),
);
export const useRegistrationEnergy = () => useContext(RegistrationEnergy);

/** Keep the effect above routes: session activation never waits on CSS events. */
export function RegistrationEnergyProvider({
  children,
}: {
  children: ReactNode;
}) {
  const sequence = useRegistrationSequence();
  const content = useRef<HTMLDivElement>(null);
  useRegistrationEffects(sequence, content);
  const celebrate: Celebrate = (rect, next, dashboard = false) =>
    startRegistration(sequence, rect, next, dashboard);
  return (
    <RegistrationEnergy.Provider value={celebrate}>
      <RegistrationDashboard.Provider
        value={{ phase: sequence.phase, cancel: sequence.cancel }}
      >
        <div
          ref={content}
          style={{
            display: 'contents',
            pointerEvents: sequence.blocked ? 'none' : undefined,
          }}
          inert={sequence.blocked}
        >
          {children}
        </div>
        {sequence.origin && (
          <RegistrationBurst x={sequence.origin.x} y={sequence.origin.y} />
        )}
      </RegistrationDashboard.Provider>
    </RegistrationEnergy.Provider>
  );
}

/** Own bounded presentation work independently of the mounted route and session.
 * Completion retains its phase so existing CSS entrances cannot restart; route
 * departure retires that arrival. Cancellation never replays pending navigation.
 */
function useRegistrationSequence() {
  const [origin, setOrigin] = useState<{ x: number; y: number }>();
  const [phase, setPhase] = useState<DashboardPhase>('idle');
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const reveal = useRef<(() => void) | undefined>(undefined);
  const finishNavigation = useCallback(() => {
    const next = reveal.current;
    reveal.current = undefined;
    next?.();
  }, []);
  const cancel = useCallback(() => {
    timers.current.forEach(clearTimeout);
    reveal.current = undefined;
    setOrigin(undefined);
    setPhase('idle');
  }, []);
  const blocked =
    Boolean(origin) || phase === 'waiting' || phase === 'assembling';
  return {
    origin,
    setOrigin,
    phase,
    setPhase,
    timers,
    reveal,
    finishNavigation,
    cancel,
    blocked,
  };
}

/** Release focus only after inert is removed; preference changes settle at once. */
function useRegistrationEffects(
  {
    phase,
    blocked,
    timers,
    finishNavigation,
    cancel,
  }: ReturnType<typeof useRegistrationSequence>,
  content: RefObject<HTMLDivElement | null>,
) {
  const wasDashboardBlocked = useRef(false);
  useEffect(() => {
    if (wasDashboardBlocked.current && !blocked)
      content.current
        ?.querySelector<HTMLElement>('[data-dashboard-heading]')
        ?.focus();
    wasDashboardBlocked.current = phase === 'waiting' || phase === 'assembling';
  }, [blocked, phase, content]);
  useEffect(() => {
    const preference = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    function reduce() {
      if (!preference?.matches) return;
      finishNavigation();
      cancel();
    }
    preference?.addEventListener('change', reduce);
    return () => {
      timers.current.forEach(clearTimeout);
      preference?.removeEventListener('change', reduce);
    };
  }, [cancel, finishNavigation, timers]);
}

/** Navigation happens under coverage; assembly starts during the final fade. */
function startRegistration(
  sequence: ReturnType<typeof useRegistrationSequence>,
  rect: Origin | undefined,
  next: () => void,
  dashboard: boolean,
) {
  const { timers, finishNavigation, cancel, reveal, setPhase, setOrigin } =
    sequence;
  finishNavigation();
  cancel();
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    next();
    return;
  }
  reveal.current = next;
  setPhase(dashboard ? 'waiting' : 'idle');
  setOrigin({
    x: rect ? rect.left + rect.width / 2 : innerWidth / 2,
    y: rect ? rect.top + rect.height / 2 : innerHeight / 2,
  });
  timers.current = [
    setTimeout(finishNavigation, 1600),
    setTimeout(() => setOrigin(undefined), 2800),
    ...(dashboard
      ? [
          setTimeout(() => setPhase('assembling'), 2400),
          setTimeout(() => setPhase('complete'), 3400),
        ]
      : []),
  ];
}

function RegistrationBurst({ x, y }: { x: number; y: number }) {
  return (
    <div
      className="registration-burst"
      role="status"
      aria-label="Cuenta creada. Entrando a tu comunidad…"
      style={
        { '--origin-x': `${x}px`, '--origin-y': `${y}px` } as CSSProperties
      }
    >
      <div aria-hidden="true" className="registration-burst__source">
        <i className="registration-burst__core" />
        {Array.from({ length: 12 }, (_, index) => (
          <i
            key={index}
            className="registration-burst__beam"
            style={
              {
                '--angle': `${index * 30}deg`,
                '--delay': `${(index % 3) * 45}ms`,
              } as CSSProperties
            }
          />
        ))}
        <i className="registration-burst__halo" />
        <i className="registration-burst__halo registration-burst__halo--echo" />
        <i className="registration-burst__wave" />
        {Array.from({ length: 32 }, (_, index) => {
          const angle = (index * 137.508 * Math.PI) / 180;
          const distance = 35 + (index % 5) * 12;
          return (
            <i
              key={index}
              className="registration-burst__particle"
              style={
                {
                  '--travel-x': `${Math.cos(angle) * distance}vmax`,
                  '--travel-y': `${Math.sin(angle) * distance}vmax`,
                  '--delay': `${180 + (index % 6) * 55}ms`,
                  '--size': `${3 + (index % 4) * 2}px`,
                } as CSSProperties
              }
            />
          );
        })}
      </div>
    </div>
  );
}

type ChargeProps = {
  progress: number;
  ready: boolean;
  busy: boolean;
  blocked: boolean;
  complete: boolean;
  buttonRef: Ref<HTMLButtonElement>;
};
export function RegistrationCharge({
  progress,
  ready,
  busy,
  blocked,
  complete,
  buttonRef,
}: ChargeProps) {
  const status = busy
    ? 'Creando cuenta…'
    : complete
      ? '¡Cuenta creada!'
      : blocked
        ? 'Cambiá un dato para volver a intentar.'
        : ready
          ? 'Todo listo para entrar.'
          : 'Completá los cuatro campos para crear tu cuenta.';
  return (
    <div
      className="registration-charge"
      data-ready={ready}
      data-busy={busy}
      data-blocked={blocked}
      style={{ '--charge': progress } as CSSProperties}
    >
      <button
        ref={buttonRef}
        className="registration-charge__button"
        type="submit"
        aria-describedby="registration-charge-status"
        aria-busy={busy}
        disabled={!ready || busy || blocked || complete}
      >
        <span aria-hidden="true" className="registration-charge__fill" />
        <span aria-hidden="true" className="registration-charge__bloom" />
        <span className="registration-charge__label">
          {busy
            ? 'Creando cuenta…'
            : complete
              ? '¡Cuenta creada!'
              : 'Crear cuenta'}
          <span aria-hidden="true">↗</span>
        </span>
      </button>
      <p
        id="registration-charge-status"
        className="registration-charge__status"
        role="status"
      >
        {status}
      </p>
    </div>
  );
}
