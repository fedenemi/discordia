import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { VoicePresenceList } from './VoicePresenceList';
import { MessageAvatar } from '../messages/MessageAvatar';
afterEach(cleanup);
it('renders observer summary avatars and full long names, with broken-image fallback', () => {
  const name = 'A very long participant name that must remain fully accessible';
  const view = render(
    <VoicePresenceList
      state={{
        status: 'ready',
        participants: [
          {
            participant_id: 'connection',
            user_id: 'account',
            displayName: name,
            avatarUrl: 'https://images.test/one.png',
            muted: true,
          },
        ],
      }}
    />,
  );
  expect(screen.getByTitle(name)).toHaveClass('voice-presence-name');
  expect(screen.getByRole('listitem')).toHaveAccessibleName(
    `${name}, Micrófono silenciado`,
  );
  const image = view.container.querySelector('img')!;
  expect(image.src).toBe('https://images.test/one.png');
  fireEvent.error(image);
  expect(view.container.querySelector('img')).toBeNull();
  expect(view.container.querySelector('.message-avatar svg')).not.toBeNull();
});
it('uses the outline for null or failed images and recovers when the URL changes', () => {
  const view = render(<MessageAvatar src={null} />);
  expect(view.container.querySelector('img')).toBeNull();
  view.rerender(<MessageAvatar src="https://images.test/broken.png" />);
  fireEvent.error(view.container.querySelector('img')!);
  expect(view.container.querySelector('img')).toBeNull();
  view.rerender(<MessageAvatar src="https://images.test/new.png" />);
  expect(view.container.querySelector('img')?.src).toBe(
    'https://images.test/new.png',
  );
});

it('shows and removes member status independently of microphone availability', () => {
  const participant = {
    participant_id: 'one',
    user_id: 'one',
    displayName: 'Ana',
    muted: false,
    customStatus: 'Working',
  };
  const view = render(
    <VoicePresenceList
      state={{ status: 'ready', participants: [participant] }}
    />,
  );
  expect(screen.getByText('Working')).toBeInTheDocument();
  view.rerender(
    <VoicePresenceList
      state={{
        status: 'ready',
        participants: [{ ...participant, customStatus: '' }],
      }}
    />,
  );
  expect(screen.queryByText('Working')).not.toBeInTheDocument();
  expect(screen.getByText('Ana')).toBeInTheDocument();
});
