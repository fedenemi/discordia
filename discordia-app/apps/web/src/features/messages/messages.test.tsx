import {
  clearActiveSession,
  setActiveSession,
  setAuthenticatedUser,
  type ChannelMessage,
  type MessageSearchItem,
  type ServerDetail,
} from '@discordia/shared';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SignedIn } from '../../app/SignedIn';
import {
  createLocalWorkspaceServices,
  type WorkspaceServices,
} from '../../platform/services';
import { user } from '../../test/user';
import { Conversation } from './Conversation';
import { ReportMessageDialog } from './MessageDialogs';
import { Attachments, MessageContent, Reactions } from './MessageParts';
import { SearchPanel } from './SearchPanel';
import { buildTimeline, fileSize, prepareFiles } from './timeline';

const wait = { timeout: 3000 };
const ROLE = '11111111-1111-4111-8111-111111111111';

const server: ServerDetail = {
  id: 's1',
  name: 'Ajedrez',
  ownerMembershipId: 'm1',
  orderVersion: '1',
  categories: [],
  channels: [
    { id: 'c1', name: 'general', kind: 'text', position: 0, version: 1 },
  ],
};
const channel = server.channels[0];

function message(overrides: Partial<ChannelMessage>): ChannelMessage {
  return {
    id: 'm1',
    serverId: 's1',
    channelId: 'c1',
    authorId: 'u1',
    clientMessageId: 'k1',
    sequence: 1,
    content: 'hola',
    createdAt: '2026-11-17T10:00:00Z',
    own: false,
    ...overrides,
  };
}

function signIn() {
  act(() => {
    setActiveSession({
      accessToken: 'a.b.c',
      tokenType: 'Bearer',
      accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
      sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      identity: { userId: 'u1', sessionId: 'x1', isStaff: false },
    });
    setAuthenticatedUser({ email: 'ana@example.com', displayName: 'Ana' });
  });
}

function mount(
  node: React.ReactNode,
  overrides: Partial<WorkspaceServices> = {},
) {
  signIn();
  return render(
    <SignedIn
      services={{ ...createLocalWorkspaceServices(), ...overrides }}
      readPlatformStatus={async () => {
        throw new Error('platform_status_unavailable');
      }}
    >
      {node}
    </SignedIn>,
  );
}

afterEach(() => act(() => clearActiveSession()));

describe('timeline', () => {
  it('separates days and groups a burst by one author', () => {
    const rows = buildTimeline([
      message({ id: 'a', createdAt: '2026-11-16T10:00:00Z' }),
      message({ id: 'b', sequence: 2, createdAt: '2026-11-17T10:00:00Z' }),
      message({ id: 'c', sequence: 3, createdAt: '2026-11-17T10:03:00Z' }),
      message({ id: 'd', sequence: 4, createdAt: '2026-11-17T10:30:00Z' }),
      message({
        id: 'e',
        sequence: 5,
        authorId: 'u2',
        createdAt: '2026-11-17T10:31:00Z',
      }),
    ]);
    expect(rows.map((row) => row.kind)).toEqual([
      'day',
      'message',
      'day',
      'message',
      'message',
      'message',
      'message',
    ]);
    const compact = rows.flatMap((row) =>
      row.kind === 'message' ? [row.compact] : [],
    );
    // Only the message three minutes after the same author continues a burst.
    expect(compact).toEqual([false, false, true, false, false]);
  });

  it('never folds a deleted message into a burst', () => {
    const rows = buildTimeline([
      message({ id: 'a' }),
      message({
        id: 'b',
        sequence: 2,
        createdAt: '2026-11-17T10:01:00Z',
        deletedAt: '2026-11-17T10:02:00Z',
        content: null,
      }),
    ]);
    expect(rows.at(-1)).toMatchObject({ compact: false });
  });

  it('formats sizes and validates files before upload', async () => {
    expect(fileSize(512)).toBe('512 B');
    expect(fileSize(2048)).toBe('2 KB');
    expect(fileSize(3 * 1024 * 1024)).toBe('3.0 MB');

    const signal = new AbortController().signal;
    const text = new File(['x'], 'nota.txt', { type: 'text/plain' });
    await expect(prepareFiles([text], signal)).rejects.toMatchObject({
      code: 'invalid',
    });
    const png = new File([new Uint8Array([1, 2, 3])], 'a.png', {
      type: 'image/png',
    });
    await expect(
      prepareFiles([png, png, png, png, png, png], signal),
    ).rejects.toMatchObject({ code: 'invalid' });
    const [prepared] = await prepareFiles([png], signal);
    expect(prepared).toMatchObject({
      filename: 'a.png',
      contentType: 'image/png',
    });
    expect(prepared.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('message parts', () => {
  it('highlights approved mentions and marks edits', () => {
    render(
      <MessageContent
        message={message({
          content: `hola <@&${ROLE}> y <@&22222222-2222-4222-8222-222222222222>`,
          mentions: [{ kind: 'role', targetId: ROLE }],
          editedAt: '2026-11-17T10:05:00Z',
        })}
        mentionNames={new Map([[`role:${ROLE}`, 'mods']])}
        catalog={new Map()}
      />,
    );
    expect(screen.getByText('@mods')).toHaveClass('message__mention');
    expect(screen.getByText(/\(editado\)/)).toBeInTheDocument();
    // A token the server did not approve stays plain text.
    expect(document.querySelectorAll('.message__mention')).toHaveLength(1);
  });

  it('toggles a reaction and hides empty ones', async () => {
    const onToggle = vi.fn();
    render(
      <Reactions
        catalog={new Map()}
        disabled={false}
        onToggle={onToggle}
        reactions={[
          {
            emoji: { kind: 'unicode', value: '🔥' },
            count: 2,
            reactedByMe: true,
          },
          {
            emoji: { kind: 'unicode', value: '👍' },
            count: 0,
            reactedByMe: false,
          },
        ]}
      />,
    );
    const chip = screen.getByRole('button', { name: '🔥, 2' });
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: /👍/ })).toBeNull();
    await user.click(chip);
    expect(onToggle).toHaveBeenCalledWith({ kind: 'unicode', value: '🔥' });
  });

  it('downloads images with the session and files on demand', async () => {
    const createObjectURL = vi.fn(() => 'blob:preview');
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const download = vi.fn(async () => new Uint8Array([1, 2]));
    const base = createLocalWorkspaceServices();
    mount(
      <Attachments
        items={[
          {
            id: 'a1',
            filename: 'foto.png',
            content_type: 'image/png',
            size: 10,
            url: '/x',
          },
          {
            id: 'a2',
            filename: 'acta.pdf',
            content_type: 'application/pdf',
            size: 2048,
            url: '/y',
          },
        ]}
      />,
      { attachments: { ...base.attachments, download } },
    );
    expect(
      await screen.findByRole('img', { name: 'foto.png' }),
    ).toHaveAttribute('src', 'blob:preview');
    expect(download).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: /acta.pdf/ }));
    await waitFor(() => expect(open).toHaveBeenCalled());
    expect(download).toHaveBeenCalledTimes(2);
  });
});

describe('conversation (in-memory services)', () => {
  function open(overrides: Partial<WorkspaceServices> = {}) {
    mount(
      <Conversation
        server={server}
        channel={channel}
        onRefreshNavigation={() => undefined}
      />,
      overrides,
    );
    return screen.findByLabelText('Mensaje para #general', undefined, wait);
  }

  async function send(input: HTMLElement, text: string) {
    await waitFor(() => expect(input).toBeEnabled(), wait);
    await user.type(input, text);
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    return screen.findByText(text, undefined, wait);
  }

  it('sends a message and clears the draft', async () => {
    const input = await open();
    await send(input, 'buenas');
    await waitFor(() => expect(input).toHaveValue(''));
    expect(screen.getByRole('list', { name: 'Mensajes' })).toHaveTextContent(
      'buenas',
    );
  });

  it('edits the last own message with the up arrow', async () => {
    const input = await open();
    await send(input, 'holaa');
    await waitFor(() => expect(input).toHaveValue(''));
    await act(async () => {
      fireEvent.keyDown(input, { key: 'ArrowUp' });
    });
    const editor = await screen.findByLabelText('Editar mensaje');
    await user.type(editor, 'hola');
    await act(async () => {
      fireEvent.keyDown(editor, { key: 'Enter' });
    });
    await waitFor(
      () => expect(screen.queryByLabelText('Editar mensaje')).toBeNull(),
      wait,
    );
    expect(screen.getByText('hola')).toBeInTheDocument();
  });

  it('deletes a message after confirmation', async () => {
    const input = await open();
    await send(input, 'para borrar');
    await user.click(await screen.findByRole('button', { name: 'Eliminar' }));
    const dialog = within(
      await screen.findByRole('dialog', { name: 'Eliminar mensaje' }),
    );
    await user.click(dialog.getByRole('button', { name: 'Eliminar' }));
    expect(
      await screen.findByText('Mensaje eliminado.', undefined, wait),
    ).toBeInTheDocument();
  });

  async function openBlocked(scope: {
    server?: ServerDetail;
    channel?: ServerDetail['channels'][number];
  }) {
    mount(
      <Conversation
        server={scope.server ?? server}
        channel={scope.channel ?? channel}
        onRefreshNavigation={() => undefined}
      />,
    );
    // History finishing proves the member still reads the channel.
    await screen.findByText('Este es el comienzo del canal.', undefined, wait);
    return screen.getByLabelText('Mensaje para #general');
  }

  it('keeps a read-only channel readable with a disabled composer and its reason', async () => {
    const input = await openBlocked({
      channel: { ...channel, canSendMessages: false },
    });
    expect(screen.getByRole('list', { name: 'Mensajes' })).toBeInTheDocument();
    expect(input).toBeDisabled();
    expect(input).toHaveAttribute(
      'placeholder',
      'No podés escribir en este canal.',
    );
    for (const name of ['Adjuntar archivos', 'Emojis del servidor', 'Enviar']) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
    }
  });

  it('tells a muted member when the mute ends', async () => {
    const until = new Date();
    until.setHours(23, 59, 0, 0);
    const input = await openBlocked({
      server: { ...server, muteExpiresAt: until.toISOString() },
      channel: { ...channel, canSendMessages: false },
    });
    expect(input).toBeDisabled();
    // Either clock es-AR locale data has used for a short time.
    expect(input.getAttribute('placeholder')).toMatch(
      /^Estás silenciado hasta (23:59|11:59\sp\.\sm)\.$/,
    );
  });

  it('suggests a role mention and inserts it', async () => {
    const mentionOptions = vi.fn(async ({ kind }: { kind: string }) => ({
      options:
        kind === 'role'
          ? [{ kind: 'role' as const, targetId: ROLE, name: 'mods' }]
          : [],
      nextCursor: null,
      canMentionEveryone: true,
    }));
    const input = await open({ mentionOptions });
    await waitFor(() => expect(input).toBeEnabled(), wait);
    await act(async () => {
      fireEvent.change(input, {
        target: { value: 'hola @mo', selectionStart: 8 },
      });
    });
    const option = await screen.findByRole('option', { name: /@mods/ }, wait);
    expect(option).toHaveAttribute('aria-selected', 'true');
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    await waitFor(() => expect(input).toHaveValue('hola @mods'));
  });
});

describe('search and reports', () => {
  it('searches the server and opens the channel of a result', async () => {
    const item: MessageSearchItem = {
      id: 'r1',
      serverId: 's1',
      channelId: 'c1',
      authorId: 'u2',
      content: 'jaque mate',
      createdAt: '2026-11-17T10:00:00Z',
      editedAt: null,
      revision: 0,
      sequence: 4,
    };
    const searchMessages = vi.fn(async () => ({
      items: [item],
      nextCursor: null,
    }));
    const onOpen = vi.fn();
    mount(<SearchPanel server={server} onOpen={onOpen} />, { searchMessages });
    await user.type(screen.getByLabelText('Buscar en el servidor'), 'jaque');
    await user.click(screen.getByRole('button', { name: 'Buscar' }));
    await user.click(await screen.findByText('jaque mate'));
    expect(onOpen).toHaveBeenCalledWith('c1');
    expect(searchMessages).toHaveBeenCalledWith(
      expect.objectContaining({ serverId: 's1', text: 'jaque' }),
    );
  });

  it('says so when a search finds nothing', async () => {
    mount(<SearchPanel server={server} onOpen={() => undefined} />);
    await user.type(screen.getByLabelText('Buscar en el servidor'), 'nada');
    await user.click(screen.getByRole('button', { name: 'Buscar' }));
    expect(
      await screen.findByText('No encontramos mensajes.'),
    ).toBeInTheDocument();
  });

  it('explains that reports need the backend', () => {
    mount(
      <ReportMessageDialog
        serverId="s1"
        message={message({})}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('no están disponibles');
    expect(screen.getByRole('button', { name: 'Reportar' })).toBeDisabled();
  });
});
