import {
  roleDropReference,
  roleOrderReasonMessage,
  type ServerRole,
} from '@discordia/shared';
import { motion } from 'motion/react';
import { useState, type DragEvent } from 'react';

import { Icon } from '../../../../design/icons';
import { spring } from '../../../../design/motion';
import { Button, IconButton, Skeleton } from '../../../../design/primitives';
import type { RolesModel } from './RolesSection';

const DRAG_TYPE = 'application/x-discordia-role';

/** The role being dragged, shared by every row so each can preview its drop. */
type DragState = {
  draggedId: string | undefined;
  setDraggedId: (id: string | undefined) => void;
};

type RowProps = { role: ServerRole; model: RolesModel };
type DragRowProps = RowProps & { drag: DragState };

/** Up/down controls: the keyboard path, one position per press. */
function MoveButtons({ role, model }: RowProps) {
  const { ordering } = model;
  const up = ordering.availability(role.id, 'up');
  const down = ordering.availability(role.id, 'down');
  const blocked = ordering.pending || model.editor.rowActionsDisabled;
  return (
    <>
      <IconButton
        label={`Subir ${role.name}`}
        disabled={blocked || !up.proposal}
        onClick={() => ordering.request(role.id, 'up')}
      >
        <span className="people-flip">
          <Icon name="chevron" size={14} />
        </span>
      </IconButton>
      <IconButton
        label={`Bajar ${role.name}`}
        disabled={blocked || !down.proposal}
        onClick={() => ordering.request(role.id, 'down')}
      >
        <Icon name="chevron" size={14} />
      </IconButton>
    </>
  );
}

/**
 * Drag wiring for one row. It can be picked up unless it is the fixed base
 * role, and it accepts another role dropped on it: the dragged role takes this
 * row's place, however far away it started. The shared rule decides whether
 * that move is allowed, so a row the role may not reach shows no indicator and
 * refuses the drop instead of opening a confirmation that would fail.
 */
function useRoleDrop(role: ServerRole, model: RolesModel, drag: DragState) {
  const [over, setOver] = useState(false);
  const { draggedId } = drag;
  const reference =
    draggedId === undefined
      ? undefined
      : roleDropReference(model.roles, draggedId, role.id);
  const proposal =
    draggedId === undefined || reference === undefined
      ? undefined
      : model.ordering.moveAvailability(draggedId, reference).proposal;
  return {
    /** Edge of this row where the dragged role would land, while hovered. */
    edge: over && proposal ? proposal.direction : undefined,
    source: {
      onDragStart(event: DragEvent) {
        event.dataTransfer.setData(DRAG_TYPE, role.id);
        event.dataTransfer.effectAllowed = 'move';
        drag.setDraggedId(role.id);
      },
      onDragEnd: () => drag.setDraggedId(undefined),
    },
    target: {
      onDragOver(event: DragEvent) {
        if (!proposal) return;
        event.preventDefault();
        setOver(true);
      },
      onDragLeave: () => setOver(false),
      onDrop(event: DragEvent) {
        event.preventDefault();
        setOver(false);
        drag.setDraggedId(undefined);
        if (proposal && draggedId !== undefined && reference !== undefined) {
          model.ordering.requestMove(draggedId, reference);
        }
      },
    },
  };
}

function RoleRow({ role, model, drag }: DragRowProps) {
  const { editor, deletion, ordering } = model;
  const drop = useRoleDrop(role, model, drag);
  const selected = editor.selected?.id === role.id;
  const fixed = roleOrderReasonMessage(
    ordering.availability(role.id, 'up').reason,
  );
  return (
    <motion.li
      layout
      transition={spring('smooth')}
      className={`admin-row people-role ${selected ? 'is-selected' : ''} ${
        drop.edge ? `is-drop-${drop.edge}` : ''
      } ${drag.draggedId === role.id ? 'is-dragging' : ''}`}
      draggable={role.hierarchyPosition > 0 && !ordering.pending}
      onDragStart={(event) =>
        drop.source.onDragStart(event as unknown as DragEvent)
      }
      onDragEnd={drop.source.onDragEnd}
      {...drop.target}
    >
      <button
        type="button"
        className="admin-row__grow people-role__name"
        aria-current={selected ? 'true' : undefined}
        title={fixed}
        onClick={() => editor.select(role)}
      >
        {role.name}
        {role.isDefault ? <small> · predeterminado</small> : null}
      </button>
      <MoveButtons role={role} model={model} />
      <IconButton
        label={`Eliminar ${role.name}`}
        disabled={role.isDefault || editor.rowActionsDisabled}
        onClick={() => deletion.select(role)}
      >
        <Icon name="trash" size={14} />
      </IconButton>
    </motion.li>
  );
}

/**
 * The role hierarchy, strongest first. A role can be dragged onto any other
 * row to take its place, or moved one position with its arrow buttons; either
 * way the shared ordering owner turns that into one proposal the user must
 * confirm, and Servers applies it as a single command.
 */
export function RoleList({ model }: { model: RolesModel }) {
  const { catalog, roles } = model;
  const [draggedId, setDraggedId] = useState<string>();
  const drag = { draggedId, setDraggedId };
  if (!catalog.loaded && catalog.loading) {
    return (
      <div className="people-list" role="status" aria-label="Cargando roles">
        <Skeleton width="70%" />
        <Skeleton width="50%" />
      </div>
    );
  }
  return (
    <div className="people-list">
      <ul className="admin-list" aria-label="Roles">
        {roles.map((role) => (
          <RoleRow key={role.id} role={role} model={model} drag={drag} />
        ))}
      </ul>
      {catalog.hasMore ? (
        <Button
          variant="ghost"
          busy={catalog.loadingMore}
          onClick={() => model.editor.loadMore()}
        >
          Cargar más roles
        </Button>
      ) : null}
      {catalog.complete ? null : (
        <p className="admin-hint">
          Cargá todos los roles para poder ordenarlos.
        </p>
      )}
    </div>
  );
}
