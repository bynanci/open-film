// SPDX-License-Identifier: Apache-2.0
// Native lazy images can start a request thousands of pixels off screen.
const waiting = new WeakMap<Element, () => void>();
let viewport: IntersectionObserver | undefined;
let choices: IntersectionObserver | undefined;
const visible = new Map<Element, DOMRectReadOnly>();
let frame: number | undefined;

function show(target: Element, observer: IntersectionObserver) {
  const ready = waiting.get(target);
  if (!ready) return;
  waiting.delete(target);
  observer.unobserve(target);
  ready();
}

// A beat change can replace 24 cards in one pass, often in reverse mount
// order. Start a row at a time and let scrolling or the next beat retire
// unseen cards before starting their downloads.
function nextChoices() {
  frame = undefined;
  const row = [...visible]
    .sort(([, a], [, b]) => a.top - b.top || a.left - b.left)
    .slice(0, 4);
  for (const [target] of row) {
    visible.delete(target);
    show(target, choices!);
  }
  if (visible.size) frame = requestAnimationFrame(nextChoices);
}

export function whenThumbnailNear(
  element: Element,
  load: () => void,
  choice = false,
) {
  if (typeof IntersectionObserver === "undefined") {
    load();
    return;
  }
  let observer: IntersectionObserver;
  if (choice && typeof requestAnimationFrame === "function") {
    choices ??= new IntersectionObserver(
      (entries) => {
        for (const {
          target,
          isIntersecting,
          intersectionRatio,
          boundingClientRect,
        } of entries) {
          if (!waiting.has(target)) continue;
          if (isIntersecting && intersectionRatio > 0)
            visible.set(target, boundingClientRect);
          else visible.delete(target);
        }
        if (visible.size && frame === undefined)
          frame = requestAnimationFrame(nextChoices);
      },
      { rootMargin: "0px", threshold: 0.01 },
    );
    observer = choices;
  } else {
    viewport ??= new IntersectionObserver(
      (entries, active) => {
        for (const { target, isIntersecting } of entries) {
          if (isIntersecting) show(target, active);
        }
      },
      { rootMargin: "160px" },
    );
    observer = viewport;
  }
  waiting.set(element, load);
  observer.observe(element);
  return () => {
    if (waiting.delete(element)) observer.unobserve(element);
    if (visible.delete(element) && !visible.size && frame !== undefined) {
      cancelAnimationFrame(frame);
      frame = undefined;
    }
  };
}
