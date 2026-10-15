import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearActiveSession, setActiveSession } from '@discordia/shared';
import {
  ownershipTransferPanelContract,
  type OwnershipTransferPanelView,
} from '../../../../../scripts/ownershipTransferPanel.contract';
import {
  ownerSession,
  ownershipPanelFixture,
  serverId,
  type OwnershipPanelFixture,
} from '../../../../../scripts/ownershipTransferPanel.fixtures';
import { OwnershipTransferPanel } from './OwnershipTransferPanel';

const ownershipTransferCss = readFileSync(
  resolve(process.cwd(), 'src/features/servers/ownership-transfer.css'),
  'utf8',
);

const isDisabled = (node: HTMLElement) =>
  node.matches(':disabled') || node.getAttribute('aria-disabled') === 'true';

async function click(node: HTMLElement) {
  await act(async () => {
    if (!isDisabled(node)) fireEvent.click(node);
  });
}

async function show(
  fixture: OwnershipPanelFixture,
): Promise<OwnershipTransferPanelView> {
  let rendered!: ReturnType<typeof render>;
  await act(async () => {
    rendered = render(
      <OwnershipTransferPanel {...fixture} serverId={serverId} />,
    );
  });
  const button = (label: string) => screen.getByRole('button', { name: label });
  return {
    text: () => rendered.container.textContent ?? '',
    errors: () =>
      screen
        .queryAllByRole('alert')
        .map((node) => node.textContent ?? '')
        .join('\n'),
    press: (label) => click(button(label)),
    pressTwice: async (label) => {
      const target = button(label);
      await act(async () => {
        fireEvent.click(target);
        fireEvent.click(target);
      });
    },
    chooseCandidate: (membershipId) =>
      click(screen.getByRole('radio', { name: new RegExp(membershipId) })),
    hasCandidate: (membershipId) =>
      screen.queryByRole('radio', { name: new RegExp(membershipId) }) !== null,
    hasButton: (label) =>
      screen.queryByRole('button', { name: label }) !== null,
    disabled: (label) => isDisabled(button(label)),
    back: async () => {
      await act(async () => {
        fireEvent.keyDown(
          screen.getByRole('dialog', { name: 'Transferencia de propiedad' }),
          { key: 'Escape' },
        );
      });
    },
    unmount: async () => {
      await act(async () => rendered.unmount());
    },
  };
}

beforeEach(() => setActiveSession(ownerSession));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

ownershipTransferPanelContract('Web', async (fixture) => {
  const withScope = { ...fixture };
  const view = await show(withScope);
  return view;
});

describe('Web ownership transfer keyboard contract', () => {
  it('exposes a named modal, contains focus, and closes with Escape when settled', async () => {
    const fixture = ownershipPanelFixture();
    const view = await show(fixture);
    const dialog = screen.getByRole('dialog', {
      name: 'Transferencia de propiedad',
    });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    const controls = dialog.querySelectorAll<HTMLElement>(
      'button:not(:disabled),input:not(:disabled),[tabindex="0"]',
    );
    expect(controls.length).toBeGreaterThan(1);
    controls.item(controls.length - 1).focus();
    fireEvent.keyDown(controls.item(controls.length - 1), { key: 'Tab' });
    expect(controls.item(0)).toHaveFocus();
    await view.back();
    expect(fixture.onClose).toHaveBeenCalledOnce();
  });

  it('renders long names and UUIDs in wrapping identity fields', async () => {
    await show(ownershipPanelFixture());
    for (const node of screen.getAllByTestId('ownership-identity')) {
      expect(
        node.closest(
          '.ownership-transfer__section, .ownership-transfer__member',
        ),
      ).not.toBeNull();
    }
    expect(ownershipTransferCss).toMatch(
      /\[data-testid=['"]ownership-identity['"]\]\s*\{[^}]*overflow-wrap:\s*anywhere;/,
    );
  });
});
