import type {
  VoiceRoomSession,
  VoiceRoomVideoView,
  VoiceRoomView,
} from '@discordia/shared';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { user } from '../../test/user';
import { CallVideoToggles } from './CallVideo';
import { RoomVideoStage, useRoomVideo } from './RoomVideo';

type Track = MediaStreamTrack;
type View = VoiceRoomVideoView<Track>;

const track = (id: string) => ({ id, kind: 'video' }) as unknown as Track;
const off = { status: 'off', pending: false } as const;

function view(patch: Partial<View> = {}): View {
  return {
    available: true,
    kinds: ['camera', 'screen'],
    local: { camera: off, screen: off },
    remote: new Map(),
    ...patch,
  };
}

const room: VoiceRoomView = {
  status: 'joined',
  participantId: 'me',
  participants: [
    { participant_id: 'me', user_id: 'u-me', muted: false },
    { participant_id: 'p-ana', user_id: 'u-ana', muted: false },
    { participant_id: 'p-beto', user_id: 'u-beto', muted: false },
  ],
  notice: null,
};

const names = new Map([
  ['u-ana', { name: 'Ana' }],
  ['u-beto', { name: 'Beto' }],
]);

class FakeStream {
  constructor(readonly tracks: Track[]) {}
}

beforeEach(() => vi.stubGlobal('MediaStream', FakeStream));
afterEach(() => vi.unstubAllGlobals());

describe('voice room video stage', () => {
  it('renders nothing while nobody shares video', () => {
    const { container } = render(
      <RoomVideoStage view={view()} room={room} names={names} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('puts a shared screen first and labels every tile by its owner', () => {
    const current = view({
      local: {
        camera: { status: 'on', pending: false, track: track('mine') },
        screen: off,
      },
      remote: new Map([
        ['p-ana', { camera: track('ana-camera') }],
        ['p-beto', { screen: track('beto-screen') }],
      ]),
    });
    render(<RoomVideoStage view={current} room={room} names={names} />);
    const labels = screen
      .getByRole('group', { name: 'Video del canal' })
      .querySelectorAll('figcaption');
    expect([...labels].map((label) => label.textContent)).toEqual([
      'Pantalla de Beto',
      'Cámara de Ana',
      'Tu cámara',
    ]);
    expect(screen.getByLabelText('Tu cámara')).toHaveClass('is-mirrored');
  });

  it('ignores video from someone who is no longer in the roster', () => {
    const current = view({
      remote: new Map([['p-gone', { camera: track('gone') }]]),
    });
    const { container } = render(
      <RoomVideoStage view={current} room={room} names={names} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

function Toggles({
  owner,
  active,
}: {
  owner: VoiceRoomSession;
  active: boolean;
}) {
  return <CallVideoToggles {...useRoomVideo(owner, active)} />;
}

describe('voice room video controls', () => {
  const toggle = vi.fn();
  const owner = {
    video: () => ({
      subscribe: () => () => undefined,
      getSnapshot: () => current,
      toggle,
    }),
  } as unknown as VoiceRoomSession;
  const current = view();

  it('toggles the sources of the joined room', async () => {
    render(<Toggles owner={owner} active />);
    await user.click(screen.getByRole('button', { name: 'Encender cámara' }));
    await user.click(
      screen.getByRole('button', { name: 'Compartir pantalla' }),
    );
    expect(toggle.mock.calls).toEqual([['camera'], ['screen']]);
  });

  it('offers nothing to a member who can only listen', () => {
    const { container } = render(<Toggles owner={owner} active={false} />);
    expect(container).toBeEmptyDOMElement();
  });
});
