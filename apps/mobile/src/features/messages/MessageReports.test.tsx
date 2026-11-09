import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  useChannelMessages,
  useModerationReportSubmission,
  type ChannelMessage,
  type ProfileSummary,
} from '@discordia/shared';
import {
  adapterFixture,
  channelId,
  deferred,
  messageId,
  reportResult,
  reportRequestId,
  serverId,
  session,
  userId,
} from '../../../../../packages/shared/src/moderation/testFixtures';
import { MessageDialogs } from './MessageActions';

const announce = vi.hoisted(() => vi.fn());
vi.mock('react-native', async () => {
  const { nativePresentation } = await import('../../../tests/nativePresentation');
  const host = (name: string) =>
    function Host({ children, ...props }: PropsWithChildren<Record<string, unknown>>) {
      return createElement(name, props, children);
    };
  return {
    ...nativePresentation,
    AccessibilityInfo: { announceForAccessibility: announce },
    Modal: host('Modal'),
    Pressable: host('Pressable'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    StyleSheet: { create: (styles: unknown) => styles },
  };
});
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const message: ChannelMessage = {
  id: messageId,
  serverId,
  channelId,
  authorId: userId,
  clientMessageId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  sequence: 7,
  content: 'Visible confirmed message',
  createdAt: '2026-11-08T12:00:00Z',
  own: false,
};

function conversation() {
  return {
    messages: [message],
    actionMessageId: messageId,
    canReact: false,
    canEdit: false,
    canDelete: false,
    closeMessageActions: vi.fn(),
    startEdit: vi.fn(),
    startDelete: vi.fn(),
  } as unknown as ReturnType<typeof useChannelMessages>;
}

function Harness({ adapter }: { adapter: ReturnType<typeof adapterFixture> }) {
  const report = useModerationReportSubmission(serverId, adapter, () => reportRequestId);
  const profiles = new Map<string, ProfileSummary>([
    [userId, { displayName: 'Alex', avatarUrl: null }],
  ]);
  return (
    <MessageDialogs
      conversation={conversation()}
      authorProfiles={profiles}
      report={report}
    />
  );
}

function button(root: TestInstance, label: string) {
  const found = root
    .queryAll(node => typeof node.props.onPress === 'function')
    .find(
      node =>
        node.props.accessibilityLabel === label ||
        node
          .queryAll(child => child.type === 'Text')
          .some(child => child.children.join('') === label),
    );
  if (!found) throw new Error(`Button missing: ${label}`);
  return found;
}

async function press(root: TestInstance, label: string) {
  await act(async () => button(root, label).props.onPress());
}

let view: Root;
beforeEach(() => {
  setActiveSession(session);
  announce.mockReset();
  view = createRoot({ textComponentTypes: ['Text'] });
});
afterEach(async () => {
  await act(async () => view.unmount());
  clearActiveSession();
});

describe('Android message report actions', () => {
  it('uses accessible native controls and submits one confirmed message target', async () => {
    const adapter = adapterFixture();
    const pending = deferred<ReturnType<typeof reportResult>>();
    vi.mocked(adapter.createReport!).mockReturnValueOnce(pending.promise);
    await act(async () => view.render(<Harness adapter={adapter} />));
    await press(view.container, 'Reportar mensaje');
    const reason = view.container.queryAll(
      node =>
        node.type === 'TextInput' &&
        node.props.accessibilityLabel === 'Motivo del reporte',
    )[0];
    expect(reason.props.multiline).toBe(true);
    await act(async () => reason.props.onChangeText('Inappropriate behavior'));
    await press(view.container, 'Enviar reporte');
    expect(adapter.createReport).toHaveBeenCalledTimes(1);
    expect(vi.mocked(adapter.createReport!).mock.calls[0][1]).toMatchObject({
      requestId: reportRequestId,
      target: { type: 'message', channelId, messageId },
      reason: 'Inappropriate behavior',
    });
    expect(announce).toHaveBeenCalledWith('Enviando reporte.');
    await act(async () =>
      pending.resolve(reportResult(vi.mocked(adapter.createReport!).mock.calls[0][1])),
    );
  });

  it('cancels a user report without dispatching', async () => {
    const adapter = adapterFixture();
    await act(async () => view.render(<Harness adapter={adapter} />));
    await press(view.container, 'Reportar usuario');
    await press(view.container, 'Cerrar');
    expect(adapter.createReport).not.toHaveBeenCalled();
  });
});
