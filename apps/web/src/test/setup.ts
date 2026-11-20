import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { clearActiveSession } from '@discordia/shared';
import { afterEach } from 'vitest';

// jsdom has no media queries; Motion reads this one for reduced motion.
if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

afterEach(() => {
  cleanup();
  clearActiveSession();
  localStorage.clear();
});
