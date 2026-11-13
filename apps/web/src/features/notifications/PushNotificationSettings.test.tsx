import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  PushNotificationsError,
  setActiveSession,
  type PushNotificationsAdapter,
} from '@discordia/shared';
import { PushNotificationSettings } from './PushNotificationSettings';

const fixture = vi.hoisted(() => ({
  register: vi.fn(async () => undefined),
  supported: true,
}));
vi.mock('../../core/webPush', () => ({
  registerWebPushDevice: fixture.register,
  webPushSupported: () => fixture.supported,
}));

const session = {
  accessToken: 'web-push-test-token',
  tokenType: 'Bearer' as const,
  accessTokenExpiresAt: '2099-01-01T00:15:00Z',
  sessionExpiresAt: '2099-01-08T00:00:00Z',
  identity: {
    userId: '12000000-0000-4000-8000-000000000001',
    sessionId: '13000000-0000-4000-8000-000000000001',
    isStaff: false,
  },
};
const config = {
  firebase: { apiKey: 'k', projectId: 'p', messagingSenderId: '1', appId: 'a' },
  vapidKey: 'v',
};
function adapterWith(overrides: Partial<PushNotificationsAdapter> = {}) {
  return {
    readSettings: vi.fn(async () => ({ pushEnabled: true })),
    writeSettings: vi.fn(async (enabled: boolean) => ({
      pushEnabled: enabled,
    })),
    registerDevice: vi.fn(),
    deleteDevice: vi.fn(),
    ...overrides,
  } satisfies PushNotificationsAdapter;
}
function permission(value: NotificationPermission, next = value) {
  const requestPermission = vi.fn(async () => next);
  vi.stubGlobal('Notification', { permission: value, requestPermission });
  return requestPermission;
}

beforeEach(() => {
  act(() => setActiveSession(session));
  fixture.supported = true;
});
afterEach(() => {
  cleanup();
  act(() => clearActiveSession());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('renders nothing without Firebase configuration or browser support', () => {
  permission('granted');
  const adapter = adapterWith();
  const { container, rerender } = render(
    <PushNotificationSettings adapter={adapter} config={undefined} />,
  );
  expect(container).toBeEmptyDOMElement();
  fixture.supported = false;
  rerender(<PushNotificationSettings adapter={adapter} config={config} />);
  expect(container).toBeEmptyDOMElement();
  expect(adapter.readSettings).not.toHaveBeenCalled();
});

it('hides the controls when the push routes are disabled', async () => {
  permission('granted');
  const adapter = adapterWith({
    readSettings: vi.fn(async () => {
      throw new PushNotificationsError('unavailable');
    }),
  });
  const { container } = render(
    <PushNotificationSettings adapter={adapter} config={config} />,
  );
  expect(screen.getByRole('status')).toHaveTextContent('Cargando');
  await waitFor(() => expect(container).toBeEmptyDOMElement());
});

it('writes the account-wide switch', async () => {
  permission('granted');
  const adapter = adapterWith();
  render(<PushNotificationSettings adapter={adapter} config={config} />);
  const toggle = await screen.findByRole('switch', {
    name: 'Notificaciones push',
  });
  expect(toggle).toBeChecked();
  expect(
    screen.queryByRole('button', { name: 'Activar en este navegador' }),
  ).not.toBeInTheDocument();
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).not.toBeChecked());
  expect(adapter.writeSettings).toHaveBeenCalledWith(
    false,
    expect.any(AbortSignal),
  );
});

it('asks for browser permission only from the activation button', async () => {
  const request = permission('default', 'granted');
  const adapter = adapterWith();
  render(<PushNotificationSettings adapter={adapter} config={config} />);
  const activate = await screen.findByRole('button', {
    name: 'Activar en este navegador',
  });
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(activate);
  await waitFor(() =>
    expect(fixture.register).toHaveBeenCalledWith(adapter, config),
  );
  expect(request).toHaveBeenCalledOnce();
  await waitFor(() =>
    expect(
      screen.queryByRole('button', { name: 'Activar en este navegador' }),
    ).not.toBeInTheDocument(),
  );
});

it('explains a blocked browser and a failed activation', async () => {
  permission('default', 'denied');
  render(<PushNotificationSettings adapter={adapterWith()} config={config} />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Activar en este navegador' }),
  );
  expect(
    await screen.findByText(/Este navegador bloqueó las notificaciones/),
  ).toBeInTheDocument();
  expect(fixture.register).not.toHaveBeenCalled();
  cleanup();

  permission('default', 'granted');
  fixture.register.mockRejectedValueOnce(new Error('token'));
  render(<PushNotificationSettings adapter={adapterWith()} config={config} />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Activar en este navegador' }),
  );
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'No pudimos activar las notificaciones',
  );
});

it('offers retry after a failed settings read', async () => {
  permission('granted');
  const adapter = adapterWith({
    readSettings: vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ pushEnabled: false }),
  });
  render(<PushNotificationSettings adapter={adapter} config={config} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Reintentar' }));
  expect(
    await screen.findByRole('switch', { name: 'Notificaciones push' }),
  ).not.toBeChecked();
});
