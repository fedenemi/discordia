import { act } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, describe, expect, it } from 'vitest';
import { PresenceBadge } from './PresenceBadge';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;

afterEach(async () => {
  await act(async () => {
    root?.unmount();
    root = undefined;
  });
});

function text(node: TestInstance): string {
  return node.children
    .map(child => (typeof child === 'string' ? child : text(child)))
    .join(' ')
    .trim();
}

function findByLabel(container: TestInstance, label: string): TestInstance | undefined {
  return container.queryAll(node => node.props?.accessibilityLabel === label)[0];
}

describe('PresenceBadge (Mobile)', () => {
  it('renders online badge with symbol and accessible label', async () => {
    root = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => {
      root!.render(<PresenceBadge status="online" />);
    });
    const view = findByLabel(root.container, 'Estado: En línea');
    expect(view).toBeDefined();
    expect(text(view!)).toContain('●');
    expect(text(view!)).toContain('En línea');
  });

  it('renders idle badge with symbol and accessible label', async () => {
    root = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => {
      root!.render(<PresenceBadge status="idle" />);
    });
    const view = findByLabel(root.container, 'Estado: Ausente');
    expect(view).toBeDefined();
    expect(text(view!)).toContain('☾');
    expect(text(view!)).toContain('Ausente');
  });

  it('renders do_not_disturb badge with symbol and accessible label', async () => {
    root = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => {
      root!.render(<PresenceBadge status="do_not_disturb" />);
    });
    const view = findByLabel(root.container, 'Estado: No molestar');
    expect(view).toBeDefined();
    expect(text(view!)).toContain('⊝');
    expect(text(view!)).toContain('No molestar');
  });

  it('renders offline badge with symbol and accessible label', async () => {
    root = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => {
      root!.render(<PresenceBadge status="offline" />);
    });
    const view = findByLabel(root.container, 'Estado: Desconectado');
    expect(view).toBeDefined();
    expect(text(view!)).toContain('○');
    expect(text(view!)).toContain('Desconectado');
  });

  it('renders unavailable badge when status is undefined without marking as disconnected', async () => {
    root = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => {
      root!.render(<PresenceBadge status={undefined} />);
    });
    const view = findByLabel(root.container, 'Estado: Estado no disponible');
    expect(view).toBeDefined();
    expect(text(view!)).toContain('◌');
    expect(text(view!)).toContain('Estado no disponible');
  });
});
