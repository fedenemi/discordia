import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  type CustomEmojiCatalog,
  type ServersAdapter,
} from '@discordia/shared';
import { CustomEmojisPanel } from './CustomEmojisPanel';

const id = (n: number) => `${n}1111111-1111-4111-8111-111111111111`;
const serverId = id(4);
const emoji = {
  id: id(7),
  name: 'party_cat',
  imageUrl: 'https://cdn.test/party.png',
  createdAt: '2026-11-01T00:00:00Z',
};
const catalog = (canManage: boolean): CustomEmojiCatalog => ({
  serverId,
  capacity: 50,
  canManage,
  emojis: [emoji],
});
function adapter(canManage: boolean) {
  const customEmojis = {
    read: vi.fn().mockResolvedValue(catalog(canManage)),
    upload: vi.fn().mockResolvedValue({ ...emoji, id: id(8), name: 'nuevo' }),
    remove: vi.fn().mockResolvedValue(undefined),
  };
  return { customEmojis } as unknown as ServersAdapter & {
    customEmojis: typeof customEmojis;
  };
}
beforeEach(() =>
  setActiveSession({
    accessToken: 'token',
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2099-01-01T00:00:00Z',
    sessionExpiresAt: '2099-01-02T00:00:00Z',
    identity: { userId: id(1), sessionId: id(6), isStaff: false },
  }),
);
afterEach(() => {
  cleanup();
  clearActiveSession();
});

it('hides upload and delete controls from members without permission', async () => {
  render(
    <CustomEmojisPanel serverId={serverId} adapter={adapter(false)} active />,
  );
  expect(await screen.findByText(':party_cat:')).toBeTruthy();
  expect(screen.getByText('1/50 emojis')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Subir emoji' })).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'Eliminar :party_cat:' }),
  ).toBeNull();
});

it('rejects an unsupported file locally and uploads a valid one', async () => {
  const servers = adapter(true);
  render(<CustomEmojisPanel serverId={serverId} adapter={servers} active />);
  const name = await screen.findByLabelText('Nombre');
  fireEvent.change(name, { target: { value: 'nuevo' } });
  const file = screen.getByLabelText(/Imagen/);
  fireEvent.change(file, {
    target: { files: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })] },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Subir emoji' }));
  expect((await screen.findByRole('alert')).textContent).toMatch(
    /PNG, WebP o GIF/,
  );
  expect(servers.customEmojis.upload).not.toHaveBeenCalled();
  fireEvent.change(file, {
    target: { files: [new File(['x'], 'a.gif', { type: 'image/gif' })] },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Subir emoji' }));
  await waitFor(() =>
    expect(servers.customEmojis.upload).toHaveBeenCalledWith(
      serverId,
      'nuevo',
      expect.objectContaining({ kind: 'web', mimeType: 'image/gif' }),
    ),
  );
});

it('deletes only after confirmation', async () => {
  const servers = adapter(true);
  render(<CustomEmojisPanel serverId={serverId} adapter={servers} active />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Eliminar :party_cat:' }),
  );
  expect(servers.customEmojis.remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
  await waitFor(() =>
    expect(servers.customEmojis.remove).toHaveBeenCalledWith(serverId, id(7)),
  );
});
