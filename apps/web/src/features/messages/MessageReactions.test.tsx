import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { ChannelMessage, useChannelMessages } from '@discordia/shared';
import { MessageReactions, ReactionPicker } from './MessageReactions';
import { MessageActions } from './MessageActions';

it('offers existing reactions, confirms selection and restores focus on Escape', () => {
  const message: ChannelMessage = {
    id: 'm',
    serverId: 's',
    channelId: 'c',
    authorId: 'a',
    clientMessageId: 'i',
    sequence: 1,
    content: 'Hola',
    createdAt: '2026-11-02T00:00:00Z',
    own: true,
    reactions: [
      { emoji: { kind: 'unicode', value: '🦀' }, count: 2, reactedByMe: true },
    ],
  };
  const reactToMessage = vi.fn();
  const conversation = {
    canReact: true,
    reactToMessage,
  } as unknown as ReturnType<typeof useChannelMessages>;
  const view = render(
    <>
      <MessageReactions message={message} conversation={conversation} />
      <ReactionPicker message={message} conversation={conversation} />
    </>,
  );
  const chip = screen.getByRole('button', { name: /🦀, 2 reacciones/ });
  expect(chip.getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(chip);
  expect(reactToMessage).toHaveBeenCalledWith('m', {
    kind: 'unicode',
    value: '🦀',
  });
  chip.focus();
  view.rerender(
    <>
      <MessageReactions
        message={message}
        conversation={{ ...conversation, canReact: false }}
      />
      <ReactionPicker
        message={message}
        conversation={{ ...conversation, canReact: false }}
      />
    </>,
  );
  expect(document.activeElement).toBe(chip);
  expect(chip.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(chip);
  expect(reactToMessage).toHaveBeenCalledTimes(1);
  view.rerender(
    <>
      <MessageReactions message={message} conversation={conversation} />
      <ReactionPicker message={message} conversation={conversation} />
    </>,
  );
  const trigger = screen.getByRole('button', {
    name: 'Reaccionar al mensaje 1',
  });
  fireEvent.click(trigger);
  expect(
    screen.getByRole('button', { name: 'Reaccionar con 🦀' }),
  ).toBeTruthy();
  fireEvent.keyDown(screen.getByRole('group', { name: 'Elegí una reacción' }), {
    key: 'Escape',
  });
  expect(document.activeElement).toBe(trigger);
});

it('retains keyboard focus while a reaction is pending and after acknowledgement', () => {
  const message: ChannelMessage = {
    id: 'm',
    serverId: 's',
    channelId: 'c',
    authorId: 'a',
    clientMessageId: 'i',
    sequence: 1,
    content: 'Hola',
    createdAt: '2026-11-02T00:00:00Z',
    own: false,
  };
  const reactToMessage = vi.fn();
  const conversation = {
    canReact: true,
    reactToMessage,
    canEdit: false,
    canDelete: false,
    canManageMessages: false,
    sending: false,
  } as unknown as ReturnType<typeof useChannelMessages>;
  const view = render(
    <MessageActions message={message} conversation={conversation} />,
  );
  const trigger = screen.getByRole('button', {
    name: 'Reaccionar al mensaje 1',
  });
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('button', { name: 'Reaccionar con 👍' }));
  expect(document.activeElement).toBe(trigger);
  const pending = {
    ...conversation,
    canReact: false,
    reactionOperation: {
      messageId: 'm',
      emoji: { kind: 'unicode' as const, value: '👍' },
      reacted: true,
      pending: true,
      uncertain: false,
      recovering: false,
      error: '',
    },
  };
  view.rerender(<MessageActions message={message} conversation={pending} />);
  expect(document.activeElement).toBe(trigger);
  expect(trigger.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(trigger);
  expect(
    screen.queryByRole('group', { name: 'Elegí una reacción' }),
  ).toBeNull();
  view.rerender(
    <MessageActions message={message} conversation={conversation} />,
  );
  expect(document.activeElement).toBe(trigger);
});
