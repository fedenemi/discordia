import { useDefaultRole } from '@discordia/shared';
import { AnimatePresence } from 'motion/react';
import { useEffect, useRef } from 'react';

import { Modal } from '../../../../design/overlays';
import { Button, Field } from '../../../../design/primitives';
import { DialogActions, DialogError } from '../../../servers/ServerDialogs';
import type { RolesModel } from './RolesSection';

type Props = { model: RolesModel };

/**
 * Typed-name confirmation for deleting a role. After an unconfirmed deletion
 * the shared owner also requires an explicit acknowledgement before a retry,
 * because the role may already be gone.
 */
export function DeleteRoleDialog({ model }: Props) {
  const { deletion } = model;
  const intent = deletion.intent;
  const state = deletion.deletion;
  return (
    <AnimatePresence>
      {intent ? (
        <Modal
          key="delete-role"
          title={`Eliminar ${intent.name}`}
          onClose={deletion.cancel}
        >
          <p className="ui-modal__hint">
            Quienes tengan este rol pierden sus permisos. No se puede deshacer.
          </p>
          <Field
            label={`Escribí ${intent.name} para confirmar`}
            value={deletion.confirmation}
            onChange={(event) => deletion.edit(event.target.value)}
            autoComplete="off"
            autoFocus
          />
          {state.uncertain ? (
            <label className="people-check">
              <input
                type="checkbox"
                checked={state.acknowledged}
                onChange={(event) => deletion.acknowledge(event.target.checked)}
              />
              Entiendo que el rol puede haberse eliminado igual
            </label>
          ) : null}
          <DialogError
            message={state.error?.message ?? state.refreshError?.message}
          />
          <DialogActions onClose={deletion.cancel}>
            <Button
              variant="danger"
              busy={state.busy}
              disabled={deletion.confirmation !== intent.name}
              onClick={deletion.confirm}
            >
              Eliminar rol
            </Button>
          </DialogActions>
        </Modal>
      ) : null}
    </AnimatePresence>
  );
}

/** Confirmation of one proposed move in the hierarchy. */
export function OrderDialog({ model }: Props) {
  const { ordering } = model;
  const intent = ordering.intent;
  return (
    <AnimatePresence>
      {intent ? (
        <Modal
          key="order-role"
          title="Cambiar la jerarquía"
          onClose={ordering.cancel}
        >
          <p className="ui-modal__hint">
            Vas a mover {intent.roleName} {intent.destinationLabel}. La
            jerarquía decide a quién puede administrar cada rol.
          </p>
          <DialogError message={ordering.error?.message} />
          <DialogActions onClose={ordering.cancel}>
            <Button
              busy={ordering.busy}
              onClick={() => void ordering.confirm()}
            >
              Mover rol
            </Button>
          </DialogActions>
        </Modal>
      ) : null}
    </AnimatePresence>
  );
}

/**
 * The role every new member receives. The shared owner reads the current
 * default itself and only reports it once the server confirmed it; after a
 * confirmed change the catalog is re-read so the list shows the new marker.
 */
export function DefaultRolePicker({ model }: Props) {
  const choice = useDefaultRole(model.serverId, model.adapter);
  const { refresh } = model.catalog;
  const confirmed = choice.selectedDefault?.id;
  const seen = useRef(confirmed);
  useEffect(() => {
    if (confirmed && confirmed !== seen.current) void refresh();
    seen.current = confirmed;
  }, [confirmed, refresh]);

  const current = choice.selectedRoleId ?? choice.defaultRole?.id ?? '';
  return (
    <div className="admin-toolbar">
      <label className="ui-field">
        <span>Rol predeterminado</span>
        <select
          className="people-select"
          value={current}
          disabled={choice.busy || !choice.loaded}
          onChange={(event) => choice.setSelectedRoleId(event.target.value)}
        >
          <option value="" disabled>
            {choice.loading ? 'Cargando…' : 'Elegí un rol'}
          </option>
          {choice.roles.map((role) => (
            <option key={role.id} value={role.id}>
              {role.name}
            </option>
          ))}
        </select>
      </label>
      <Button
        variant="ghost"
        busy={choice.busy}
        disabled={!choice.selectedRoleId}
        onClick={() => void choice.submit()}
      >
        Guardar predeterminado
      </Button>
      {choice.selectionError || choice.error || choice.catalogError ? (
        <p className="admin-error" role="alert">
          {choice.selectionError ??
            choice.error?.message ??
            choice.catalogError?.message}
        </p>
      ) : null}
    </div>
  );
}
