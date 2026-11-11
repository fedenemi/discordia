import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PresenceIndicator } from './PresenceIndicator';

describe('PresenceIndicator (Web)', () => {
  it('renders online badge with green color class, symbol, and accessible label', () => {
    render(<PresenceIndicator status="online" />);
    const badge = screen.getByRole('status', { name: 'En línea' });
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveClass('presence-indicator--online');
    expect(badge).toHaveTextContent('●');
    expect(badge).toHaveTextContent('En línea');
  });

  it('renders idle badge with symbol, accessible label, and idle class', () => {
    render(<PresenceIndicator status="idle" />);
    const badge = screen.getByRole('status', { name: 'Ausente' });
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveClass('presence-indicator--idle');
    expect(badge).toHaveTextContent('☾');
    expect(badge).toHaveTextContent('Ausente');
  });

  it('renders do_not_disturb badge with symbol, accessible label, and dnd class', () => {
    render(<PresenceIndicator status="do_not_disturb" />);
    const badge = screen.getByRole('status', { name: 'No molestar' });
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveClass('presence-indicator--do_not_disturb');
    expect(badge).toHaveTextContent('⊝');
    expect(badge).toHaveTextContent('No molestar');
  });

  it('renders offline badge with symbol, accessible label, and offline class', () => {
    render(<PresenceIndicator status="offline" />);
    const badge = screen.getByRole('status', { name: 'Desconectado' });
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveClass('presence-indicator--offline');
    expect(badge).toHaveTextContent('○');
    expect(badge).toHaveTextContent('Desconectado');
  });

  it('renders unavailable badge when status is missing or undefined', () => {
    render(<PresenceIndicator status={undefined} />);
    const badge = screen.getByRole('status', { name: 'Estado no disponible' });
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveClass('presence-indicator--unavailable');
    expect(badge).toHaveTextContent('◌');
    expect(badge).toHaveTextContent('Estado no disponible');
  });
});
