import type { VoiceRoomVideoView, VoiceVideoSnapshot } from '@discordia/shared';
import { describe, expect, it } from 'vitest';

import { roomVideoTiles } from './roomVideoModel';
import type { VoiceSeat } from './voiceModel';

type Track = string;
const off: VoiceVideoSnapshot<Track> = { status: 'off', pending: false };
const on = (track: Track): VoiceVideoSnapshot<Track> => ({
  status: 'on',
  pending: false,
  track,
});

function seat(participantId: string, name: string, self = false): VoiceSeat {
  return {
    participantId,
    userId: `u-${participantId}`,
    name,
    self,
    muted: false,
    deafened: false,
    canSpeak: true,
  };
}

function view(patch: Partial<VoiceRoomVideoView<Track>>): VoiceRoomVideoView<Track> {
  return {
    available: true,
    kinds: ['camera', 'screen'],
    local: { camera: off, screen: off },
    remote: new Map(),
    ...patch,
  };
}

const seats = [seat('me', 'Yo', true), seat('ana', 'Ana'), seat('beto', 'Beto')];

describe('voice room video tiles', () => {
  it('shows nothing without a view or without video', () => {
    expect(roomVideoTiles(undefined, seats)).toEqual({ small: [] });
    expect(roomVideoTiles(view({}), seats)).toEqual({ main: undefined, small: [] });
  });

  it('gives a shared screen the large area and lists the rest', () => {
    const tiles = roomVideoTiles(
      view({
        local: { camera: on('mine'), screen: off },
        remote: new Map([
          ['ana', { camera: 'ana-camera' }],
          ['beto', { screen: 'beto-screen', camera: 'beto-camera' }],
        ]),
      }),
      seats,
    );
    expect(tiles.main).toMatchObject({ id: 'beto-screen', label: 'Pantalla de Beto' });
    expect(tiles.small.map(tile => tile.label)).toEqual([
      'Cámara de Ana',
      'Cámara de Beto',
      'Tu cámara',
    ]);
    expect(tiles.small.at(-1)).toMatchObject({ own: true, kind: 'camera' });
  });

  it('keeps own previews as thumbnails when nobody else shares', () => {
    const tiles = roomVideoTiles(
      view({ local: { camera: off, screen: on('my-screen') } }),
      seats,
    );
    expect(tiles.main).toBeUndefined();
    expect(tiles.small).toEqual([
      {
        id: 'own-screen',
        kind: 'screen',
        track: 'my-screen',
        label: 'Tu pantalla',
        own: true,
      },
    ]);
  });

  it('drops video from someone who is no longer seated', () => {
    const tiles = roomVideoTiles(
      view({ remote: new Map([['gone', { camera: 'ghost' }]]) }),
      seats,
    );
    expect(tiles).toEqual({ main: undefined, small: [] });
  });
});
