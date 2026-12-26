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
