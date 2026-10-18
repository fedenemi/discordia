import type { PointerEvent } from 'react';

/** Measure the stationary button, while CSS transforms only its inner surface,
 * so the animation cannot feed movement back into its own pointer coordinates.
 * Thin channel cards use a smaller angle than server cards. CSS also resets
 * transforms immediately if the motion preference changes during a hover.
 */
export function tiltCard(event: PointerEvent<HTMLButtonElement>, maxTilt = 12) {
  if (
    event.pointerType !== 'mouse' ||
    event.currentTarget.disabled ||
    !window.matchMedia(
      '(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)',
    ).matches
  ) {
    return;
  }
  const { currentTarget, clientX, clientY } = event;
  const bounds = currentTarget.getBoundingClientRect();
  const x = Math.max(0, Math.min(1, (clientX - bounds.left) / bounds.width));
  const y = Math.max(0, Math.min(1, (clientY - bounds.top) / bounds.height));
  currentTarget.style.setProperty(
    '--card-tilt-x',
    `${(0.5 - y) * maxTilt * 2}deg`,
  );
  currentTarget.style.setProperty(
    '--card-tilt-y',
    `${(x - 0.5) * maxTilt * 2}deg`,
  );
  currentTarget.style.setProperty('--card-light-x', `${x * 100}%`);
  currentTarget.style.setProperty('--card-light-y', `${y * 100}%`);
}

export function resetCard(event: PointerEvent<HTMLButtonElement>) {
  for (const property of [
    '--card-tilt-x',
    '--card-tilt-y',
    '--card-light-x',
    '--card-light-y',
  ]) {
    event.currentTarget.style.removeProperty(property);
  }
}
