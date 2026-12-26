// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { whenThumbnailNear } from "../../apps/desktop/src/thumbnail-viewport";

afterEach(() => vi.unstubAllGlobals());

it("serves thumbnails in webviews without an intersection observer", () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  const load = vi.fn();
  whenThumbnailNear({} as Element, load);
  expect(load).toHaveBeenCalledOnce();
});

it("shares observation across the page and drops callbacks for old beats", () => {
  const observed = new Set<Element>();
  let deliver!: (element: Element, near: boolean) => void;
  let instances = 0;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        instances++;
        deliver = (target, isIntersecting) =>
          callback(
            [{ target, isIntersecting } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
      }
      observe(element: Element) {
        observed.add(element);
      }
      unobserve(element: Element) {
        observed.delete(element);
      }
    },
  );
  const first = {} as Element,
    last = {} as Element;
  const showFirst = vi.fn(),
    showLast = vi.fn();
  const stop = whenThumbnailNear(first, showFirst);
  const cancel = whenThumbnailNear(last, showLast);
  expect(instances).toBe(1);
  deliver(first, false);
  expect(showFirst).not.toHaveBeenCalled();
  deliver(first, true);
  deliver(first, true);
  expect(showFirst).toHaveBeenCalledOnce();
  cancel?.();
  deliver(last, true);
  stop?.();
  expect(showLast).not.toHaveBeenCalled();
  expect(observed.size).toBe(0);
});

it("starts visible Story choices in screen order and drops stale cards between frames", () => {
  let deliver!: (elements: Element[], visible: boolean) => void;
  const frames = new Map<number, FrameRequestCallback>();
  let next = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++next, callback);
    return next;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const observed = new Set<Element>();
  let margin: string | undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(
        callback: IntersectionObserverCallback,
        options: IntersectionObserverInit,
      ) {
        margin = options.rootMargin;
        deliver = (elements, visible) =>
          callback(
            elements.map(
              (target) =>
                ({
                  target,
                  isIntersecting: visible,
                  intersectionRatio: visible ? 1 : 0,
                  boundingClientRect: {
                    top: (target as HTMLElement).tabIndex,
                    left: 0,
                  },
                }) as IntersectionObserverEntry,
            ),
            this as unknown as IntersectionObserver,
          );
      }
      observe(element: Element) {
        observed.add(element);
      }
      unobserve(element: Element) {
        observed.delete(element);
      }
    },
  );
  const cards = Array.from(
    { length: 24 },
    (_, tabIndex) => ({ tabIndex }) as HTMLElement,
  );
  const seen: number[] = [];
  const stops = cards.map((card, index) =>
    whenThumbnailNear(card, () => seen.push(index), true),
  );
  expect(margin).toBe("0px");
  deliver([...cards].reverse(), true);
  function repaint() {
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) callback(0);
  }
  repaint();
  expect(seen).toEqual([0, 1, 2, 3]);
  deliver([cards[4]!], false);
  stops[5]?.();
  repaint();
  expect(seen).toEqual([0, 1, 2, 3, 6, 7, 8, 9]);
  for (const stop of stops) stop?.();
  repaint();
  expect(seen).toHaveLength(8);
  expect(observed.size).toBe(0);
  expect(frames.size).toBe(0);
});
