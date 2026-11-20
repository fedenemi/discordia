import type { PrivateCallVideoView, VoiceVideoSnapshot } from '@discordia/shared';
import { describe, expect, it } from 'vitest';

import {
  callVideoError,
  callVideoTiles,
  cameraToggleLabel,
  screenToggleLabel,
} from './callVideoModel';

type Track = string;
const off: VoiceVideoSnapshot<Track> = { status: 'off', pending: false };

function view(
  remote: PrivateCallVideoView<Track>['remote'],
  camera: VoiceVideoSnapshot<Track> = off,
): PrivateCallVideoView<Track> {
  return {
    available: true,
    kinds: ['camera'],
    local: { camera, screen: off },
    remote,
  };
}

describe('callVideoTiles', () => {
  it('shows nothing without a view or without video', () => {
    expect(callVideoTiles(undefined, 'Ana')).toEqual({ small: [] });
    expect(callVideoTiles(view({}), 'Ana')).toEqual({ main: undefined, small: [] });
  });

  it('gives the large area to the remote camera when it is alone', () => {
    const tiles = callVideoTiles(view({ camera: 'rc' }), 'Ana');
    expect(tiles.main).toEqual({
      id: 'camera',
      kind: 'camera',
      track: 'rc',
      label: 'Cámara de Ana',
      own: false,
    });
    expect(tiles.small).toEqual([]);
  });

  it('prefers the remote screen and demotes cameras to thumbnails', () => {
    const tiles = callVideoTiles(
      view({ camera: 'rc', screen: 'rs' }, { status: 'on', pending: false, track: 'me' }),
      'Ana',
    );
    expect(tiles.main?.id).toBe('screen');
    expect(tiles.main?.label).toBe('Pantalla de Ana');
    expect(tiles.small.map(tile => [tile.id, tile.own])).toEqual([
      ['camera', false],
      ['own-camera', true],
    ]);
  });

  it('keeps the own camera as a preview when nobody else has video', () => {
    const tiles = callVideoTiles(
      view({}, { status: 'on', pending: false, track: 'me' }),
      'Ana',
    );
    expect(tiles.main).toBeUndefined();
    expect(tiles.small).toEqual([
      { id: 'own-camera', kind: 'camera', track: 'me', label: 'Tu cámara', own: true },
    ]);
  });
});

describe('callVideoError', () => {
  it('is silent unless the camera is in error', () => {
    expect(callVideoError(undefined)).toBeUndefined();
    expect(callVideoError(view({}))).toBeUndefined();
  });

  it('tells a refused or unavailable camera apart from a failed send', () => {
    const refused = view(
      {},
      { status: 'error', pending: false, error: 'capture_failed' },
    );
    const unsent = view({}, { status: 'error', pending: false, error: 'publish_failed' });
    expect(callVideoError(refused)).toContain('permiso de cámara');
    expect(callVideoError(unsent)).toBe('No pudimos enviar el video.');
  });
});

describe('cameraToggleLabel', () => {
  it('names what pressing the toggle will do', () => {
    expect(cameraToggleLabel('off')).toBe('Encender cámara');
    expect(cameraToggleLabel('error')).toBe('Encender cámara');
    expect(cameraToggleLabel('starting')).toBe('Encendiendo cámara…');
    expect(cameraToggleLabel('on')).toBe('Apagar cámara');
  });
});

describe('own screen share', () => {
  const on: VoiceVideoSnapshot<Track> = { status: 'on', pending: false, track: 'mine' };
  const shared = (screen: VoiceVideoSnapshot<Track>): PrivateCallVideoView<Track> => ({
    ...view({}),
    kinds: ['camera', 'screen'],
    local: { camera: off, screen },
  });

  it('previews the own screen as a thumbnail, never mirrored as a camera', () => {
    expect(callVideoTiles(shared(on), 'Ana')).toEqual({
      main: undefined,
      small: [
        {
          id: 'own-screen',
          kind: 'screen',
          track: 'mine',
          label: 'Tu pantalla',
          own: true,
        },
      ],
    });
  });

  it('explains a cancelled dialog and a failed send', () => {
    const failed = (error: string) =>
      shared({ status: 'error', pending: false, error } as VoiceVideoSnapshot<Track>);
    expect(callVideoError(failed('capture_failed'))).toContain('aviso de Android');
    expect(callVideoError(failed('send_failed'))).toContain('tu pantalla');
    expect(callVideoError(shared(on))).toBeUndefined();
  });

  it('labels the toggle with what pressing it does', () => {
    expect(screenToggleLabel('off')).toBe('Compartir pantalla');
    expect(screenToggleLabel('starting')).toBe('Compartiendo…');
    expect(screenToggleLabel('on')).toBe('Dejar de compartir');
  });
});
