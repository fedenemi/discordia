import { act, fireEvent } from '@testing-library/react';

/**
 * Minimal user gestures for tests. Each one dispatches the single DOM event the
 * components listen to, inside an async `act` so state updates that follow a
 * resolved promise (a login request, for example) are flushed before the test
 * continues. This keeps the suite free of an extra dependency.
 */
export const user = {
  async click(element: Element): Promise<void> {
    await act(async () => {
      fireEvent.click(element);
    });
  },
  async type(element: Element, text: string): Promise<void> {
    await act(async () => {
      fireEvent.change(element, { target: { value: text } });
    });
  },
  async hover(element: Element): Promise<void> {
    await act(async () => {
      fireEvent.mouseEnter(element);
    });
  },
};
