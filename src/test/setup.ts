import { beforeEach, vi } from 'vitest';

import { liveGateway } from '../lib/live/liveGateway';

// Screens under test must never open a real socket. Tests that exercise the
// socket build their own gateway with a fake one (see liveGateway.test.ts);
// tests that need to deliver an event use captureLiveGateway from ./live.
beforeEach(() => {
  vi.spyOn(liveGateway, 'start').mockReturnValue(() => undefined);
});
