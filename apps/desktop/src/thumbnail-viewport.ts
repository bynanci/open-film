// SPDX-License-Identifier: Apache-2.0
// Native lazy images can start a request thousands of pixels off screen.
// Use one observer for the whole page, then leave each loaded image alone.
const waiting = new WeakMap<Element, () => void>();
let viewport: IntersectionObserver | undefined;

export function whenThumbnailNear(element: Element, load: () => void) {
  if (typeof IntersectionObserver === "undefined") {
    load();
    return;
  }
  viewport ??= new IntersectionObserver(
    (entries, observer) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        const ready = waiting.get(target);
        if (!ready) continue;
        waiting.delete(target);
        observer.unobserve(target);
        ready();
      }
    },
    { rootMargin: "160px" },
  );
  waiting.set(element, load);
  viewport.observe(element);
  return () => {
    if (waiting.delete(element)) viewport?.unobserve(element);
  };
}
