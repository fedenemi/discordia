import { palette, themes } from '@discordia/shared';
import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Avatar, Badge, Button, Skeleton } from './primitives';
import { applyTheme, readStoredTheme, storeTheme } from './theme';

describe('theme binding', () => {
  it('writes shared tokens as CSS custom properties', () => {
    const root = document.createElement('div');
    applyTheme('light', root);
    expect(root.style.getPropertyValue('--surface0')).toBe(
      themes.light.surface0,
    );
    expect(root.style.getPropertyValue('--text-strong')).toBe(
      themes.light.textStrong,
    );
    expect(root.style.getPropertyValue('--accent-start')).toBe(
      palette.accentStart,
    );
    expect(root.style.getPropertyValue('--rail-width')).toBe('56px');
    expect(root.style.getPropertyValue('--space-sm')).toBe('8px');
    expect(root.dataset.theme).toBe('light');
  });

  it('defaults to dark and remembers the chosen theme', () => {
    expect(readStoredTheme()).toBe('dark');
    storeTheme('light');
    expect(readStoredTheme()).toBe('light');
  });
});

describe('primitives', () => {
  it('disables a busy button and marks it busy', () => {
    render(<Button busy>Guardar</Button>);
    const button = screen.getByRole('button', { name: 'Guardar' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
  });

  it('falls back to initials and labels presence', () => {
    render(<Avatar name="ana pérez" presence="idle" />);
    expect(screen.getByText('AP')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Ausente' })).toBeInTheDocument();
  });

  it('renders an image avatar without initials', () => {
    const { container } = render(<Avatar name="Ana" src="/a.png" />);
    expect(container.querySelector('img')).toHaveAttribute('src', '/a.png');
  });

  it('caps large badge counts and hides zero', async () => {
    const { rerender } = render(<Badge count={250} label="250 menciones" />);
    expect(screen.getByLabelText('250 menciones')).toHaveTextContent('99+');
    rerender(<Badge count={0} label="0 menciones" />);
    // The badge leaves only after its exit animation.
    await waitFor(() => expect(screen.queryByText('99+')).toBeNull());
  });

  it('renders a decorative skeleton', () => {
    const { container } = render(<Skeleton width={40} />);
    expect(container.firstChild).toHaveAttribute('aria-hidden', 'true');
  });
});
