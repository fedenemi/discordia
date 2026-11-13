import { useLayoutEffect, useRef, type PropsWithChildren } from 'react';
/** This surface borrows views only; closing it must never end the call. Native
 * dialog focus containment and restore keep workspace controls out of the tab order. */
export function ExpandedCall({
  onBack,
  children,
}: PropsWithChildren<{ onBack: () => void }>) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = ref.current!;
    const previous = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="private-call-expanded-dialog"
      aria-label="Llamada ampliada"
      onCancel={(event) => {
        event.preventDefault();
        onBack();
      }}
    >
      {children}
    </dialog>
  );
}
