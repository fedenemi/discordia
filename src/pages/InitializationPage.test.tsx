import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { InitializationPage } from './InitializationPage';

describe('InitializationPage', () => {
  it('identifies the Discordia administrative client', () => {
    render(<InitializationPage />);

    expect(screen.getByRole('heading', { name: 'Discordia Backoffice' })).toBeTruthy();
    expect(screen.getByText('Base del panel administrativo inicializada.')).toBeTruthy();
  });
});
