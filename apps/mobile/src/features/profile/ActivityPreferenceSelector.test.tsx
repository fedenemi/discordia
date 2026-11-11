import { act } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  setAuthenticatedUser,
  type OwnProfile,
  type ProfileReader,
  type ProfileUpdater,
} from '@discordia/shared';
import { ActivityPreferenceSelector } from './ActivityPreferenceSelector';
import { ToastProvider } from '../../components/ui/ActionToast';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const session = {
  identity: { userId: 'u1', sessionId: 's1' },
  accessToken: 'tok-123',
};

const user = {
  id: 'u1',
  email: 'test@example.com',
  displayName: 'Test User',
};

const baseProfile: OwnProfile = {
  displayName: 'Test User',
  description: 'Bio',
  avatarUrl: null,
  registeredAt: '2026-01-01T00:00:00Z',
  activityPreference: 'automatic',
};

let root: Root | undefined;

afterEach(async () => {
  await act(async () => {
    root?.unmount();
    root = undefined;
    clearActiveSession();
  });
});

beforeEach(() => {
  setActiveSession(session as any);
  setAuthenticatedUser(user);
});

function text(node: TestInstance): string {
  return node.children
    .map(child => (typeof child === 'string' ? child : text(child)))
    .join(' ')
    .trim();
}

function findNode(
  container: TestInstance,
  predicate: (node: TestInstance) => boolean,
): TestInstance | undefined {
  return container.queryAll(predicate)[0];
}

async function flush() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 10));
  });
}

async function press(node: TestInstance) {
  if (node.props?.disabled) return;
  await act(async () => {
    node.props?.onPress?.();
  });
  await flush();
}

describe('ActivityPreferenceSelector (Mobile)', () => {
  it('renders confirmed preference and options with accessible roles', async () => {
    const reader: ProfileReader = vi.fn().mockResolvedValue(baseProfile);
    const updater: ProfileUpdater = vi.fn();

    root = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => {
      root!.render(
        <ToastProvider>
          <ActivityPreferenceSelector reader={reader} updater={updater} />
        </ToastProvider>,
      );
    });

    await flush();

    const radiogroup = findNode(
      root.container,
      node => node.props?.accessibilityRole === 'radiogroup',
    );
    expect(radiogroup).toBeDefined();

    const confirmed = findNode(
      root.container,
      node => node.props?.testID === 'confirmed-preference',
    );
    expect(confirmed).toBeDefined();
    expect(text(confirmed!)).toContain('Confirmado: Automático');

    const autoRadio = findNode(
      root.container,
      node =>
        node.props?.accessibilityRole === 'radio' &&
        node.props?.accessibilityLabel?.includes('Automático'),
    );
    const dndRadio = findNode(
      root.container,
      node =>
        node.props?.accessibilityRole === 'radio' &&
        node.props?.accessibilityLabel?.includes('No molestar'),
    );
    const invRadio = findNode(
      root.container,
      node =>
        node.props?.accessibilityRole === 'radio' &&
        node.props?.accessibilityLabel?.includes('Invisible'),
    );

    expect(autoRadio).toBeDefined();
    expect(dndRadio).toBeDefined();
    expect(invRadio).toBeDefined();
  });

  it('disables save when selected value matches confirmed preference', async () => {
    const reader: ProfileReader = vi.fn().mockResolvedValue(baseProfile);
    const updater: ProfileUpdater = vi.fn();

    root = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => {
      root!.render(
        <ToastProvider>
          <ActivityPreferenceSelector reader={reader} updater={updater} />
        </ToastProvider>,
      );
    });
    await flush();

    const saveBtn = findNode(
      root.container,
      node =>
        node.props?.accessibilityRole === 'button' &&
        (node.props?.accessibilityLabel === 'Guardar estado' ||
          node.props?.accessibilityLabel === 'Guardando estado'),
    );
    expect(saveBtn).toBeDefined();
    expect(saveBtn?.props?.disabled).toBe(true);

    // Select different option -> button enabled
    const dndRadio = findNode(
      root.container,
      node =>
        node.props?.accessibilityRole === 'radio' &&
        node.props?.accessibilityLabel?.includes('No molestar'),
    );
    await press(dndRadio!);

    const updatedSaveBtn = findNode(
      root.container,
      node =>
        node.props?.accessibilityRole === 'button' &&
        node.props?.accessibilityLabel === 'Guardar estado',
    );
    expect(updatedSaveBtn?.props?.disabled).toBe(false);

    // Select original back -> disabled again
    const autoRadio = findNode(
      root.container,
      node =>
        node.props?.accessibilityRole === 'radio' &&
        node.props?.accessibilityLabel?.includes('Automático'),
    );
    await press(autoRadio!);

    const revertedSaveBtn = findNode(
      root.container,
      node =>
        node.props?.accessibilityRole === 'button' &&
        node.props?.accessibilityLabel === 'Guardar estado',
    );
    expect(revertedSaveBtn?.props?.disabled).toBe(true);
  });

  it('saves explicitly chosen preference and updates confirmed display', async () => {
    let currentPref = 'automatic';
    const reader: ProfileReader = vi.fn().mockImplementation(async () => ({
      ...baseProfile,
      activityPreference: currentPref as any,
    }));
    const updater: ProfileUpdater = vi.fn().mockImplementation(async input => {
      currentPref = input.activityPreference!;
      return { ...baseProfile, activityPreference: currentPref as any };
    });

    root = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => {
      root!.render(
        <ToastProvider>
          <ActivityPreferenceSelector reader={reader} updater={updater} />
        </ToastProvider>,
      );
    });
    await flush();

    const dndRadio = findNode(
      root.container,
      node =>
        node.props?.accessibilityRole === 'radio' &&
        node.props?.accessibilityLabel?.includes('No molestar'),
    );
    await press(dndRadio!);

    const saveBtn = findNode(
      root.container,
      node =>
        node.props?.accessibilityRole === 'button' &&
        node.props?.accessibilityLabel === 'Guardar estado',
    );
    await press(saveBtn!);

    expect(updater).toHaveBeenCalledWith({ activityPreference: 'do_not_disturb' });

    const confirmed = findNode(
      root.container,
      node => node.props?.testID === 'confirmed-preference',
    );
    expect(text(confirmed!)).toContain('Confirmado: No molestar');
  });

  it('handles uncertain save response and requires reading profile before retrying', async () => {
    const reader: ProfileReader = vi
      .fn()
      .mockResolvedValueOnce(baseProfile)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ ...baseProfile, activityPreference: 'do_not_disturb' });
    const updater: ProfileUpdater = vi.fn().mockRejectedValue(new Error('timeout'));

    root = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => {
      root!.render(
        <ToastProvider>
          <ActivityPreferenceSelector reader={reader} updater={updater} />
        </ToastProvider>,
      );
    });
    await flush();

    const dndRadio = findNode(
      root.container,
      node =>
        node.props?.accessibilityRole === 'radio' &&
        node.props?.accessibilityLabel?.includes('No molestar'),
    );
    await press(dndRadio!);

    const saveBtn = findNode(
      root.container,
      node =>
        node.props?.accessibilityRole === 'button' &&
        node.props?.accessibilityLabel === 'Guardar estado',
    );
    await press(saveBtn!);

    // Should display uncertain warning box and retry button
    const alert = findNode(
      root.container,
      node => node.props?.accessibilityRole === 'alert',
    );
    expect(alert).toBeDefined();
    expect(text(alert!)).toContain('No pudimos confirmar el guardado');

    const retryBtn = findNode(
      root.container,
      node =>
        node.props?.accessibilityRole === 'button' &&
        node.props?.accessibilityLabel === 'Consultar perfil',
    );
    expect(retryBtn).toBeDefined();

    // Now reconcile
    await press(retryBtn!);

    expect(reader).toHaveBeenCalledTimes(3);
    const confirmed = findNode(
      root.container,
      node => node.props?.testID === 'confirmed-preference',
    );
    expect(text(confirmed!)).toContain('Confirmado: No molestar');

    const reconciledAlert = findNode(
      root.container,
      node => node.props?.accessibilityRole === 'alert',
    );
    expect(reconciledAlert).toBeUndefined();
  });
});
