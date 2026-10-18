import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';

/** Pick the largest equal 16:9 cards that fit the actual call area. Enumerating
 * column counts adapts to sidebar resizing, participant changes and portrait
 * screens without tying layout to the browser width. Very small areas retain a
 * readable minimum card size and let the containing region scroll.
 */
function fitParticipantGrid(count: number, width: number, height: number) {
  const gap = 12;
  const aspect = 16 / 9;
  let best = {
    columns: 1,
    rows: Math.max(1, count),
    cardWidth: width,
    area: 0,
  };
  const maxColumns = Math.max(
    1,
    Math.min(count, Math.floor((width + gap) / (160 + gap))),
  );
  for (let columns = 1; columns <= maxColumns; columns++) {
    const rows = Math.max(1, Math.ceil(count / columns));
    const availableWidth = (width - gap * (columns - 1)) / columns;
    const availableHeight = Math.max(100, (height - gap * (rows - 1)) / rows);
    const cardWidth = Math.min(availableWidth, availableHeight * aspect);
    const area = (cardWidth * cardWidth) / aspect;
    if (area > best.area) best = { columns, rows, cardWidth, area };
  }
  return {
    columns: best.columns,
    style: {
      width: Math.max(
        0,
        best.cardWidth * best.columns + gap * (best.columns - 1),
      ),
      height: Math.max(
        0,
        (best.cardWidth / aspect) * best.rows + gap * (best.rows - 1),
      ),
      gridTemplateColumns: `repeat(${best.columns * 2}, minmax(0, 1fr))`,
      gridTemplateRows: `repeat(${best.rows}, minmax(0, 1fr))`,
    } satisfies CSSProperties,
  };
}

export function useParticipantGrid(count: number) {
  const container = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const update = (width: number, height: number) => {
      if (width <= 0 || height <= 0) return;
      width = Math.floor(width);
      height = Math.floor(height);
      setSize((previous) =>
        previous.width === width && previous.height === height
          ? previous
          : { width, height },
      );
    };
    const bounds = element.getBoundingClientRect();
    update(bounds.width, bounds.height);
    const observer = new ResizeObserver(([entry]) =>
      update(entry.contentRect.width, entry.contentRect.height),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { container, ...fitParticipantGrid(count, size.width, size.height) };
}
