// SPDX-License-Identifier: Apache-2.0
// Native lazy images can start a request thousands of pixels off screen.
const waiting = new WeakMap<Element, () => void>();
let viewport: IntersectionObserver | undefined;
let choices: IntersectionObserver | undefined;
const visible = new Map<Element, DOMRectReadOnly>();
let frame: number | undefined;

// A long timeline keeps its keyboard targets mounted. Keep a few screens of
// images for short scroll reversals, without pinning every visited thumbnail.
const recentLimit = 32;
const recent = new Set<Element>();
const clips = new WeakMap<
  Element,
  { shown: boolean; show: (visible: boolean) => void }
>();
let timeline: IntersectionObserver | undefined;

// These observers outlive any single card or clip. Keep their callbacks
// outside the registration functions so they cannot share a closure
// with the cleanup function that captures the first element.
function updateTimelineThumbnails(entries: IntersectionObserverEntry[]) {
  for (const { target, isIntersecting } of entries) {
    const clip = clips.get(target);
    if (!clip) continue;
    if (isIntersecting) {
      recent.delete(target);
      if (!clip.shown) {
        clip.shown = true;
        clip.show(true);
      }
    } else if (clip.shown) recent.add(target);
  }
  // Process re-entries before retiring anything from this batch.
  while (recent.size > recentLimit) {
    const target = recent.values().next().value!;
    recent.delete(target);
    const clip = clips.get(target)!;
    clip.shown = false;
    clip.show(false);
  }
}

export function observeTimelineThumbnail(
  element: Element,
  show: (visible: boolean) => void,
) {
  timeline ??= new IntersectionObserver(updateTimelineThumbnails, {
    rootMargin: "160px",
  });
  clips.set(element, { shown: false, show });
  timeline.observe(element);
  return () => {
    timeline!.unobserve(element);
    recent.delete(element);
    clips.delete(element);
  };
}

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

function updateChoiceThumbnails(entries: IntersectionObserverEntry[]) {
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
}

function loadVisibleThumbnails(
  entries: IntersectionObserverEntry[],
  active: IntersectionObserver,
) {
  for (const { target, isIntersecting } of entries) {
    if (isIntersecting) show(target, active);
  }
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
    choices ??= new IntersectionObserver(updateChoiceThumbnails, {
      rootMargin: "0px",
      threshold: 0.01,
    });
    observer = choices;
  } else {
    viewport ??= new IntersectionObserver(loadVisibleThumbnails, {
      rootMargin: "160px",
    });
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
