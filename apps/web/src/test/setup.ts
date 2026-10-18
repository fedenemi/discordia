import '@testing-library/jest-dom/vitest';
import { vi } from 'vitest';

const nativeFocus = HTMLElement.prototype.focus;
HTMLElement.prototype.focus = function (options) {
  const dialogs = document.querySelectorAll('dialog[open]');
  const modal = dialogs[dialogs.length - 1];
  if (!modal || modal.contains(this)) nativeFocus.call(this, options);
};

const dialogBackground = new WeakMap<
  HTMLDialogElement,
  Map<Element, string | null>
>();

// jsdom has no layout engine or native top layer. Supply those browser surfaces
// here; feature tests still exercise real hooks, DOM events and adapter calls.
Object.defineProperties(HTMLDialogElement.prototype, {
  showModal: {
    configurable: true,
    writable: true,
    value(this: HTMLDialogElement) {
      this.setAttribute('open', '');
      dialogBackground.set(this, hideDialogBackground(this));
    },
  },
  close: {
    configurable: true,
    writable: true,
    value(this: HTMLDialogElement) {
      this.removeAttribute('open');
      for (const [element, hidden] of dialogBackground.get(this) ?? []) {
        if (hidden === null) element.removeAttribute('aria-hidden');
        else element.setAttribute('aria-hidden', hidden);
      }
      dialogBackground.delete(this);
      this.dispatchEvent(new Event('close'));
    },
  },
});
if (!window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (media: string) =>
      Object.assign(new EventTarget(), {
        matches: false,
        media,
        onchange: null,
        addListener() {},
        removeListener() {},
      }),
  });
}
if (!globalThis.ResizeObserver) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!globalThis.IntersectionObserver) {
  globalThis.IntersectionObserver = class {
    readonly root = null;
    readonly rootMargin = '0px';
    readonly scrollMargin = '0px';
    readonly thresholds = [0];
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  };
}
URL.createObjectURL = vi.fn(() => 'blob:browser-test');
URL.revokeObjectURL = vi.fn();
if (!Element.prototype.scrollIntoView)
  Element.prototype.scrollIntoView = vi.fn();

function hideDialogBackground(dialog: HTMLDialogElement) {
  const previous = new Map<Element, string | null>();
  for (
    let node: Element = dialog;
    node.parentElement;
    node = node.parentElement
  ) {
    for (const sibling of node.parentElement.children) {
      if (sibling === node) continue;
      previous.set(sibling, sibling.getAttribute('aria-hidden'));
      sibling.setAttribute('aria-hidden', 'true');
    }
  }
  return previous;
}
