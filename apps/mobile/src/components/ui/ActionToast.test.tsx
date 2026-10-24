import { act } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import * as Clipboard from 'expo-clipboard';
import { ActionToast, ToastProvider } from './ActionToast';
import { MotionModal } from './MotionModal';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const roots: Root[] = [];
afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount();
  });
  vi.useRealTimers();
  vi.clearAllMocks();
});
function text(root: TestInstance): string {
  return root.children
    .map(child => (typeof child === 'string' ? child : text(child)))
    .join(' ');
}
async function open(message = 'Error seguro') {
  const view = createRoot({ textComponentTypes: ['Text'] });
  roots.push(view);
  await act(async () =>
    view.render(
      <ToastProvider>
        <ActionToast message={message} />
      </ToastProvider>,
    ),
  );
  return view;
}
const control = (root: TestInstance, label: string) =>
  root.queryAll(
    node => node.type === 'Pressable' && node.props.accessibilityLabel === label,
  )[0];

it('keeps errors after the originating screen leaves and requires an explicit close', async () => {
  vi.useFakeTimers();
  const view = await open();
  await act(async () => view.render(<ToastProvider />));
  await act(async () => vi.advanceTimersByTime(60000));
  expect(text(view.container)).toContain('Error seguro');
  await act(async () => control(view.container, 'Cerrar notificación').props.onPress());
  expect(text(view.container)).not.toContain('Error seguro');
});

it('expires successes after 3.5 seconds', async () => {
  vi.useFakeTimers();
  const view = createRoot({ textComponentTypes: ['Text'] });
  roots.push(view);
  await act(async () =>
    view.render(
      <ToastProvider>
        <ActionToast message="Guardado" tone="success" />
      </ToastProvider>,
    ),
  );
  expect(text(view.container)).toContain('Guardado');
  await act(async () => vi.advanceTimersByTime(3500));
  expect(text(view.container)).not.toContain('Guardado');
});

it.each(['success', 'false', 'rejected'] as const)(
  'handles native clipboard %s without dismissing the error',
  async result => {
    if (result === 'rejected')
      vi.mocked(Clipboard.setStringAsync).mockRejectedValueOnce(new Error('denied'));
    else vi.mocked(Clipboard.setStringAsync).mockResolvedValueOnce(result === 'success');
    const view = await open();
    await act(async () => control(view.container, 'Copiar error').props.onPress());
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith('Error seguro');
    expect(text(view.container)).toContain(
      result === 'success' ? 'Error copiado' : 'No se pudo copiar',
    );
    expect(text(view.container)).toContain('Error seguro');
    expect(control(view.container, 'Cerrar notificación')).toBeDefined();
  },
);

it('renders one toast in the top native modal and returns it to the application on dismissal', async () => {
  const view = await open();
  await act(async () =>
    view.render(
      <ToastProvider>
        <MotionModal visible>
          <ActionToast message="Dentro del modal" />
        </MotionModal>
      </ToastProvider>,
    ),
  );
  const modal = view.container.queryAll(node => node.type === 'Modal')[0];
  expect(text(modal)).toContain('Error seguro');
  expect(text(modal)).not.toContain('Dentro del modal');
  await act(async () => control(view.container, 'Cerrar notificación').props.onPress());
  expect(text(modal)).toContain('Dentro del modal');
  expect(
    view.container.queryAll(
      node => node.type === 'Text' && node.children.includes('Dentro del modal'),
    ),
  ).toHaveLength(1);
  await act(async () => view.render(<ToastProvider />));
  expect(text(view.container)).toContain('Dentro del modal');
  expect(text(view.container)).not.toContain('Error seguro');
});

it('starts the length-aware success timer only when the queued notice becomes visible', async () => {
  vi.useFakeTimers();
  const message = `Canal ${'n'.repeat(100)} creado.`;
  const view = await open();
  await act(async () =>
    view.render(
      <ToastProvider>
        <ActionToast message={message} tone="success" />
      </ToastProvider>,
    ),
  );
  await act(async () => vi.advanceTimersByTime(60000));
  expect(text(view.container)).not.toContain(message);
  await act(async () => control(view.container, 'Cerrar notificación').props.onPress());
  expect(text(view.container)).toContain(message);
  await act(async () => vi.advanceTimersByTime(3500));
  expect(text(view.container)).toContain(message);
  await act(async () => vi.advanceTimersByTime(1000 + message.length * 50 - 3500));
  expect(text(view.container)).not.toContain(message);
});
