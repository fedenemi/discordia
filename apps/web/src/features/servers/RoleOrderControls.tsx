import {
  roleOrderReasonMessage,
  type ServerRole,
  type useRoleOrdering,
} from '@discordia/shared';
import { useEffect, useRef, type RefObject } from 'react';

type Ordering = ReturnType<typeof useRoleOrdering>;

export function RoleOrderFeedback({ ordering }: { ordering: Ordering }) {
  return (
    <div className="roles-panel__order-feedback" aria-live="polite">
      {(ordering.busy || ordering.reconciling) && (
        <p role="status">
          {ordering.reconciling
            ? 'Consultando el orden confirmado…'
            : 'Guardando el nuevo orden…'}
        </p>
      )}
      {ordering.status && <p role="status">{ordering.status}</p>}
      {ordering.error && <p role="alert">{ordering.error.message}</p>}
    </div>
  );
}

/** Keyboard controls are the primary interaction. A future drag affordance may
 * call the same shared proposal, but ordering never depends on pointer input. */
export function RoleOrderControls({
  role,
  ordering,
  locked,
  roleFocusRef,
}: {
  role: ServerRole;
  ordering: Ordering;
  locked: boolean;
  roleFocusRef: RefObject<HTMLButtonElement | null>;
}) {
  const up = ordering.availability(role.id, 'up');
  const down = ordering.availability(role.id, 'down');
  const upRef = useRef<HTMLButtonElement>(null);
  const downRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const lastDirection = useRef<'up' | 'down'>('up');
  const intent =
    ordering.intent?.roleId === role.id ? ordering.intent : undefined;

  useEffect(() => {
    if (intent) confirmRef.current?.focus();
  }, [intent]);
  useEffect(() => {
    if (ordering.settledRoleId !== role.id) return;
    requestAnimationFrame(() => {
      const preferred =
        (lastDirection.current === 'up' ? upRef : downRef).current ?? null;
      const alternative =
        (lastDirection.current === 'up' ? downRef : upRef).current ?? null;
      const target =
        preferred && !preferred.disabled
          ? preferred
          : alternative && !alternative.disabled
            ? alternative
            : roleFocusRef.current;
      target?.focus();
    });
  }, [ordering.settledRoleId, ordering.settledSequence, role.id, roleFocusRef]);

  const reason =
    roleOrderReasonMessage(
      up.reason !== 'edge'
        ? up.reason
        : down.reason !== 'edge'
          ? down.reason
          : undefined,
    ) ??
    (!up.proposal && !down.proposal
      ? 'No hay otro rol administrable en esa dirección.'
      : undefined);
  const disabled = locked || ordering.pending;
  return (
    <div
      className="roles-panel__order"
      aria-label={`Jerarquía de ${role.name}`}
    >
      <div className="roles-panel__order-summary">
        <span>Jerarquía {role.hierarchyPosition}</span>
        {reason && <span>{reason}</span>}
      </div>
      {(up.proposal || down.proposal) && (
        <div className="roles-panel__order-actions">
          <button
            ref={upRef}
            type="button"
            className="roles-panel__secondary"
            aria-label={`Mover ${role.name} hacia arriba`}
            disabled={disabled || !up.proposal}
            onClick={() => {
              lastDirection.current = 'up';
              ordering.request(role.id, 'up');
            }}
          >
            Mover arriba
          </button>
          <button
            ref={downRef}
            type="button"
            className="roles-panel__secondary"
            aria-label={`Mover ${role.name} hacia abajo`}
            disabled={disabled || !down.proposal}
            onClick={() => {
              lastDirection.current = 'down';
              ordering.request(role.id, 'down');
            }}
          >
            Mover abajo
          </button>
        </div>
      )}
      {intent && (
        <section
          className="roles-panel__order-confirmation"
          role="region"
          aria-label={`Confirmar movimiento de ${role.name}`}
        >
          <p>
            ¿Confirmás mover <strong>{role.name}</strong>{' '}
            {intent.destinationLabel}?
          </p>
          <div className="roles-panel__confirmation-actions">
            <button
              type="button"
              className="roles-panel__secondary"
              disabled={ordering.busy}
              onClick={ordering.cancel}
            >
              Cancelar movimiento
            </button>
            <button
              ref={confirmRef}
              type="button"
              disabled={ordering.busy}
              onClick={() => void ordering.confirm()}
            >
              {ordering.busy ? 'Moviendo rol…' : 'Confirmar movimiento'}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
