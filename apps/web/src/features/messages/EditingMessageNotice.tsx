import { useLayoutEffect, useState, type RefObject } from 'react';

type Side = 'top' | 'bottom';
type Props = {
  listRef: RefObject<HTMLDivElement | null>;
  messageId?: string;
  messageCount: number;
};

/** Observe the existing message scroller instead of creating another scroll
 * owner. Intersection changes cover reflow; scroll also catches a jump from
 * one offscreen side to the other without an intermediate visible frame.
 */
function useEditedMessageSide({ listRef, messageId, messageCount }: Props) {
  const [side, setSide] = useState<Side>();
  useLayoutEffect(() => {
    const list = listRef.current;
    const row = messageId && document.getElementById(`message-${messageId}`);
    if (!list || !row) {
      setSide(undefined);
      return;
    }
    const update = () => {
      const viewport = list.getBoundingClientRect();
      const bounds = row.getBoundingClientRect();
      const top = Math.max(0, viewport.top);
      const bottom = Math.min(window.innerHeight, viewport.bottom);
      setSide(
        bounds.bottom <= top
          ? 'top'
          : bounds.top >= bottom
            ? 'bottom'
            : undefined,
      );
    };
    const intersection = new IntersectionObserver(update, { root: list });
    const resize = new ResizeObserver(update);
    intersection.observe(row);
    resize.observe(list);
    resize.observe(row);
    list.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    update();
    return () => {
      intersection.disconnect();
      resize.disconnect();
      list.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [listRef, messageId, messageCount]);
  return side;
}

function returnToEditedMessage(messageId: string) {
  const row = document.getElementById(`message-${messageId}`);
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  row?.scrollIntoView({
    block: 'center',
    behavior: reduced ? 'auto' : 'smooth',
  });
  document
    .getElementById(`edit-input-${messageId}`)
    ?.focus({ preventScroll: true });
}

export function EditingMessageNotice(props: Props) {
  const side = useEditedMessageSide(props);
  const messageId = props.messageId;
  if (!messageId || !side) return null;
  return (
    <div
      className={`message-edit-notice message-edit-notice--${side}`}
      role="status"
    >
      <button type="button" onClick={() => returnToEditedMessage(messageId)}>
        <span aria-hidden="true">{side === 'top' ? '↑' : '↓'}</span>
        Estás editando un mensaje más {side === 'top' ? 'arriba' : 'abajo'}.
        Volver al mensaje
      </button>
    </div>
  );
}
