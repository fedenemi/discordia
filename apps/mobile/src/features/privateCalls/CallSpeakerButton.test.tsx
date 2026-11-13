import { act, createElement } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';
import { CallSpeakerButton } from './CallSpeakerButton';
const native = vi.hoisted(() => ({
  setCallSpeaker: vi.fn(async (_id: string, enabled: boolean) => enabled),
  resetCallSpeaker: vi.fn(async () => {}),
}));
vi.mock('expo', () => ({ requireOptionalNativeModule: () => native }));
vi.mock('react-native', () => ({
  View: (props: object) => createElement('View', props),
  Text: (props: object) => createElement('Text', props),
}));
vi.mock('../servers/ServerControls', () => ({
  ServerButton: (props: object) => createElement('ServerButton', props),
}));
it('changes output only on explicit action and restores the call lease on teardown', async () => {
  const root = createRoot();
  await act(async () => root.render(<CallSpeakerButton callId="call-1" />));
  expect(native.setCallSpeaker).not.toHaveBeenCalled();
  const button = () => root.container.queryAll(node => node.type === 'ServerButton')[0];
  await act(async () => button().props.onPress());
  expect(native.setCallSpeaker).toHaveBeenLastCalledWith('call-1', true);
  expect(button().props.selected).toBe(true);
  await act(async () => button().props.onPress());
  expect(native.setCallSpeaker).toHaveBeenLastCalledWith('call-1', false);
  expect(button().props.selected).toBe(false);
  await act(async () => root.unmount());
  expect(native.resetCallSpeaker).toHaveBeenCalledWith('call-1');
});
