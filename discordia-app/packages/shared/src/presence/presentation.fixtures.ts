import type { ActivityPreference, PresenceStatus } from './protocol';
import type {
  PresencePresentation,
  VisualPresenceStatus,
} from './presentation';
import { getPresencePresentation } from './presentation';

export const presenceFixtures: Record<
  VisualPresenceStatus,
  PresencePresentation
> = {
  online: getPresencePresentation('online'),
  idle: getPresencePresentation('idle'),
  do_not_disturb: getPresencePresentation('do_not_disturb'),
  offline: getPresencePresentation('offline'),
  unavailable: getPresencePresentation(null),
};

export const sampleMemberPresence: Record<string, PresenceStatus> = {
  '11111111-1111-4111-8111-111111111111': 'online',
  '22222222-2222-4222-8222-222222222222': 'idle',
  '33333333-3333-4333-8333-333333333333': 'do_not_disturb',
  '44444444-4444-4444-8444-444444444444': 'offline',
};

export const allPreferences: readonly ActivityPreference[] = [
  'automatic',
  'do_not_disturb',
  'invisible',
];
