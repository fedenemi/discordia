import { useEffect, useRef, useState, type DragEvent } from 'react';
import type { ServerChannel } from '@discordia/shared';
export type Move = (categoryId: string | null) => Promise<void>;
type Group = { id: string | null; name: string };
type Dragged = { channel: ServerChannel; move: Move };
export type Dragging = ReturnType<typeof useChannelDragging>;
/** Keep drag identity inside its mounted surface; external payloads never dispatch.
 * Both drop and keyboard placement use the existing versioned move hook. Only
 * acknowledged navigation refreshes change grouping; failures retain the source
 * row and its error, and a synchronous lock prevents overlapping surface moves.
 */
export function useChannelDragging(disabled: boolean) {
  const [dragged, setDragged] = useState<Dragged | null>(null);
  const [over, setOver] = useState<string | null>();
  const [movingId, setMovingId] = useState<string>();
  const locked = useRef(false);
  useEffect(() => {
    if (disabled) {
      setDragged(null);
      setOver(undefined);
    }
  }, [disabled]);
  const end = () => {
    setDragged(null);
    setOver(undefined);
  };
  const move = async (
    id: string,
    operation: Move,
    destination: string | null,
  ) => {
    if (disabled || locked.current) return;
    locked.current = true;
    setMovingId(id);
    end();
    try {
      await operation(destination);
    } finally {
      locked.current = false;
      setMovingId(undefined);
    }
  };
  const drop = (event: DragEvent, group: Group) => {
    event.preventDefault();
    if (dragged && (dragged.channel.categoryId ?? null) !== group.id)
      void move(dragged.channel.id, dragged.move, group.id);
    else end();
  };
  return { dragged, setDragged, over, setOver, movingId, move, drop, end };
}

export function sectionDropHandlers(
  drag: Dragging,
  group: Group,
  canDrop: boolean,
) {
  return {
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!canDrop) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      drag.setOver(group.id);
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (
        !(event.relatedTarget instanceof Node) ||
        !event.currentTarget.contains(event.relatedTarget)
      )
        drag.setOver(undefined);
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      if (canDrop) drag.drop(event, group);
    },
  };
}

export function channelDragHandlers(
  channel: ServerChannel,
  drag: Dragging,
  move: Move,
  allowed: boolean,
) {
  return {
    onDragStart: (event: DragEvent<HTMLElement>) => {
      if (
        !allowed ||
        (event.target instanceof HTMLElement && event.target.closest('select'))
      ) {
        event.preventDefault();
        return;
      }
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('application/x-discordia-channel', channel.id);
      drag.setDragged({ channel, move });
    },
    onDragEnd: drag.end,
  };
}
