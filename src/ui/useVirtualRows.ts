import { useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react';

/** Fixed-height rows with overscan. Keep the active row mounted for focus and aria-activedescendant. */
export function useVirtualRows(
  ref: RefObject<HTMLElement | null>, count: number, rowHeight: number, activeIndex: number,
) {
  const [viewport, setViewport] = useState({ top: 0, height: 600 });
  const virtual = count > 100;
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const height = element.clientHeight || 600;
      const contentHeight = element.scrollHeight || count * rowHeight;
      const top = Math.max(0, Math.min(element.scrollTop, contentHeight - height));
      if (element.scrollTop !== top) element.scrollTop = top;
      setViewport(previous => previous.top === top && previous.height === height ? previous : { top, height });
    };
    measure();
    if (!virtual) return;
    element.addEventListener('scroll', measure, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      element.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
  }, [ref, count, rowHeight, virtual]);
  const start = virtual ? Math.min(Math.max(0, count - 1), Math.max(0, Math.floor(viewport.top / rowHeight) - 5)) : 0;
  const end = virtual ? Math.min(count, start + Math.ceil(viewport.height / rowHeight) + 10) : count;
  const indices = Array.from({ length: end - start }, (_, i) => start + i);
  if (virtual && activeIndex >= 0 && activeIndex < count && !indices.includes(activeIndex)) {
    indices.push(activeIndex);
    indices.sort((a, b) => a - b);
  }
  const containerStyle: CSSProperties | undefined = virtual ? { position: 'relative', height: count * rowHeight, flexShrink: 0 } : undefined;
  const rowStyle = (index: number): CSSProperties | undefined => virtual
    ? { position: 'absolute', top: index * rowHeight, left: 0, right: 0, height: rowHeight }
    : undefined;
  return { indices, containerStyle, rowStyle };
}
