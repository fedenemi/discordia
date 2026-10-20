import { act } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  MessageSearchError,
  type MessageSearchReader,
} from '@discordia/shared';
import {
  authorId,
  item,
  searchServer,
  session,
} from '../../../../../packages/shared/src/messages/messageSearch.testFixtures';
import {
  memberAdapter,
  memberPage,
} from '../../../../../packages/shared/src/roles/memberRoleTestFixtures';
import { deferred } from '../../../../../packages/shared/src/roles/testFixtures';
import { MessageSearchEntry } from './MessageSearch';

vi.mock('expo-router', () => ({ useFocusEffect: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const lifecycle = vi.hoisted(() => ({
  change: undefined as undefined | ((state: string) => void),
}));
vi.mock('react-native', async () => {
  const { nativePresentation } = await import('../../../tests/nativePresentation');
  return {
    ...nativePresentation,
    findNodeHandle: () => 123,
    AppState: {
      currentState: 'active',
      addEventListener: (_: string, callback: (state: string) => void) => {
        lifecycle.change = callback;
        return { remove: vi.fn() };
      },
    },
  };
});
vi.mock('react-native-safe-area-context', async () => {
  const { nativePresentation } = await import('../../../tests/nativePresentation');
  return { SafeAreaView: nativePresentation.View };
});
const roots: Root[] = [];
beforeEach(() => setActiveSession(session));
afterEach(async () => {
  await act(async () => {
    roots.splice(0).forEach(root => root.unmount());
  });
  clearActiveSession();
});
function text(node: TestInstance): string {
  return node.children
    .map(child => (typeof child === 'string' ? child : text(child)))
    .join(' ');
}
function button(root: TestInstance, label: string) {
  const node = root
    .queryAll(node => node.type === 'Pressable')
    .find(node => text(node) === label);
  if (!node) throw new Error(`Missing accessible button: ${label}`);
  expect(node.props.accessibilityRole).toBe('button');
  return node;
}
async function press(root: TestInstance, label: string) {
  await act(async () => {
    const node = button(root, label);
    if (!node.props.disabled) node.props.onPress();
  });
}
async function edit(root: TestInstance, label: string, value: string) {
  const input = root
    .queryAll(node => node.type === 'TextInput')
    .find(node => node.props.accessibilityLabel === label);
  if (!input) throw new Error(`Missing labeled field: ${label}`);
  await act(async () => input.props.onChangeText(value));
}
async function show(
  read: MessageSearchReader = vi.fn(async () => ({ items: [item], nextCursor: null })),
) {
  const root = createRoot({ textComponentTypes: ['Text'] });
  roots.push(root);
  const api = memberAdapter();
  vi.mocked(api.listMembers).mockResolvedValue({
    ...memberPage,
    members: [{ membershipId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', userId: authorId }],
  });
  await act(async () =>
    root.render(
      <MessageSearchEntry
        server={searchServer}
        reader={read}
        membersAdapter={api}
        namesReader={async () => new Map([[authorId, 'Ariel']])}
      />,
    ),
  );
  await press(root.container, 'Buscar mensajes');
  return { root: root.container, read };
}

describe('Android server message search', () => {
  it('selects a represented result author without using the roster picker', async () => {
    const read = vi.fn<MessageSearchReader>(async () => ({
      items: [item],
      nextCursor: null,
    }));
    const { root } = await show(read);
    await edit(root, 'Texto', 'Hola');
    await press(root, 'Buscar');
    await press(root, 'Filtrar por autor Ariel');
    expect(text(root)).not.toContain(item.content);
    await press(root, 'Buscar');
    expect(read.mock.calls[1][0]).toMatchObject({ text: 'Hola', authorId });
  });
  it('selects a named member, searches by account UUID and renders full results', async () => {
    const read = vi.fn<MessageSearchReader>(async () => ({
      items: [item],
      nextCursor: null,
    }));
    const { root } = await show(read);
    await edit(root, 'Buscar en miembros cargados', 'Ariel');
    await press(root, `Ariel (${authorId})`);
    await press(root, 'Buscar');
    expect(read.mock.calls[0][0].authorId).toBe(authorId);
    expect(text(root)).toContain(item.content);
    expect(text(root)).toContain('# general');
    await edit(root, 'Texto', 'Hola');
    expect(text(root)).not.toContain(item.content);
    await press(root, 'Buscar');
    expect(read.mock.calls[1][0]).toMatchObject({ text: 'Hola', authorId });
  });
  it('accepts manual UUID, validates it, and clears it when switching back', async () => {
    const read = vi.fn<MessageSearchReader>(async () => ({
      items: [],
      nextCursor: null,
    }));
    const { root } = await show(read);
    await press(root, 'Ingresar UUID de autor');
    await edit(root, 'UUID del autor', 'invalid');
    await press(root, 'Buscar');
    expect(read).not.toHaveBeenCalled();
    expect(text(root)).toContain('UUID de autor válido');
    await edit(root, 'UUID del autor', authorId);
    await press(root, 'Buscar');
    expect(text(root)).toContain('No hay mensajes que coincidan.');
    await press(root, 'Elegir miembro por nombre');
    expect(button(root, 'Buscar').props.disabled).toBe(true);
  });
  it('distinguishes loading and failure and retries a read', async () => {
    const pending = deferred<{ items: []; nextCursor: null }>();
    const read = vi
      .fn<MessageSearchReader>()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue({ items: [item], nextCursor: null });
    const { root } = await show(read);
    await edit(root, 'Texto', 'Hola');
    await press(root, 'Buscar');
    expect(text(root)).toContain('Buscando');
    await act(async () => pending.reject(new MessageSearchError('unavailable')));
    expect(text(root)).toContain('No pudimos completar');
    await press(root, 'Reintentar búsqueda');
    expect(text(root)).toContain(item.content);
  });
  it('paginates and clears results after denied continuation', async () => {
    const read = vi
      .fn<MessageSearchReader>()
      .mockResolvedValueOnce({ items: [item], nextCursor: 'opaque' })
      .mockRejectedValueOnce(new MessageSearchError('forbidden'));
    const { root } = await show(read);
    await edit(root, 'Texto', 'Hola');
    await press(root, 'Buscar');
    await press(root, 'Cargar más');
    expect(read.mock.calls[1][0].cursor).toBe('opaque');
    expect(text(root)).toContain('Ya no tenés acceso');
    expect(text(root)).not.toContain(item.content);
    expect(text(root)).not.toContain('No hay mensajes que coincidan.');
  });
  it('cancels pending work on background and starts empty on foreground', async () => {
    const pending = deferred<{ items: readonly (typeof item)[]; nextCursor: null }>();
    const read = vi.fn<MessageSearchReader>(() => pending.promise);
    const { root } = await show(read);
    await edit(root, 'Texto', 'Hola');
    await press(root, 'Buscar');
    await act(async () => lifecycle.change!('background'));
    expect(read.mock.calls[0][0].signal.aborted).toBe(true);
    await act(async () => pending.resolve({ items: [item], nextCursor: null }));
    await act(async () => lifecycle.change!('active'));
    expect(text(root)).not.toContain(item.content);
    expect(button(root, 'Buscar').props.disabled).toBe(true);
  });
  it('hardware Back closes the modal and retires pending work', async () => {
    const pending = deferred<{ items: readonly (typeof item)[]; nextCursor: null }>();
    const read = vi.fn<MessageSearchReader>(() => pending.promise);
    const { root } = await show(read);
    await edit(root, 'Texto', 'Hola');
    await press(root, 'Buscar');
    await act(async () =>
      root.queryAll(node => node.type === 'Modal')[0].props.onRequestClose(),
    );
    expect(read.mock.calls[0][0].signal.aborted).toBe(true);
    await act(async () => pending.resolve({ items: [item], nextCursor: null }));
    expect(text(root)).not.toContain(item.content);
  });
});
