import type { RefObject } from 'react';
import { type useDeleteRole, type ServerRole } from '@discordia/shared';
import { RoleMessage } from './RoleMessage';
type DeletionState = ReturnType<typeof useDeleteRole>;
type RoleConfirmationProps = {
  role: ServerRole;
  state: DeletionState;
  value: string;
  field: RefObject<HTMLInputElement | null>;
  disabled: boolean;
  success?: string;
  onChange: (value: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
};

function RoleDeletionConsentFeedback({
  state,
  success,
}: {
  state: DeletionState;
  success?: string;
}) {
  return (
    <>
      {state.uncertain && (
        <>
          <RoleMessage
            message="La eliminación anterior pudo haberse completado. Revisá el catálogo antes de volver a intentarlo."
            kind="status"
          />
          <label className="roles-panel__acknowledgement">
            <input
              type="checkbox"
              checked={state.acknowledged}
              disabled={state.busy}
              onChange={(event) =>
                state.setAcknowledged(event.currentTarget.checked)
              }
            />
            Reconozco que la eliminación anterior pudo haberse completado
          </label>
        </>
      )}
      {success && <RoleMessage message={success} kind="status" />}
      {state.error && <RoleMessage message={state.error.message} />}
      {state.refreshError && (
        <RoleMessage message={state.refreshError.message} />
      )}
    </>
  );
}

function RoleConfirmationActions({
  state,
  canConfirm,
  onCancel,
  onConfirm,
}: Pick<RoleConfirmationProps, 'state' | 'onCancel' | 'onConfirm'> & {
  canConfirm: boolean;
}) {
  return (
    <div className="roles-panel__confirmation-actions">
      <button
        className="roles-panel__secondary"
        type="button"
        disabled={state.busy}
        onClick={onCancel}
      >
        Cancelar eliminación
      </button>
      <button
        className="roles-panel__destructive"
        type="button"
        disabled={!canConfirm}
        onClick={onConfirm}
      >
        {state.busy ? 'Eliminando rol…' : 'Confirmar eliminación'}
      </button>
    </div>
  );
}

export function RoleConfirmation({
  role,
  state,
  value,
  field,
  disabled,
  onChange,
  onCancel,
  onConfirm,
}: RoleConfirmationProps) {
  const canConfirm =
    !disabled &&
    !state.busy &&
    value === role.name &&
    (!state.uncertain || state.acknowledged);
  return (
    <section
      className="roles-panel__confirmation"
      role="region"
      aria-label="Confirmar eliminación de rol"
      aria-busy={state.busy}
    >
      <h3>Eliminar rol</h3>
      <p className="roles-panel__role-name">{role.name}</p>
      <p id="delete-role-warning" className="roles-panel__hint">
        Se eliminarán sus asignaciones y permisos asociados.
      </p>
      <RoleDeletionConsentFeedback state={state} />
      <label htmlFor="delete-role-name">Nombre del rol a eliminar</label>
      <input
        ref={field}
        id="delete-role-name"
        type="text"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        readOnly={state.busy || disabled}
        value={value}
        aria-describedby="delete-role-warning"
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      <RoleConfirmationActions
        state={state}
        canConfirm={canConfirm}
        onCancel={onCancel}
        onConfirm={onConfirm}
      />
    </section>
  );
}
