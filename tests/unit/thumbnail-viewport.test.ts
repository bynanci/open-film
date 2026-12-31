// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from "node:child_process";
import { afterEach, expect, it, vi } from "vitest";
import * as thumbnails from "../../apps/desktop/src/thumbnail-viewport";
import {
  flatten,
  loadComponent,
  mountComponent,
  vue,
} from "./helpers/vue-sfc-host";

const { whenThumbnailNear } = thumbnails;

afterEach(() => vi.unstubAllGlobals());

it("releases the first library, story and timeline targets while observers stay alive", () => {
  // Isolate the three first registrations from component and test-runner refs.
  const output = execFileSync(
    process.execPath,
    ["tests/fixtures/thumbnail-retention.mjs"],
    { encoding: "utf8", stdio: "pipe", timeout: 10_000 },
  );
  expect(JSON.parse(output)).toEqual({ mounted: 3, remaining: 0 });
});

it("serves thumbnails in webviews without an intersection observer", () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  const load = vi.fn();
  whenThumbnailNear({} as Element, load);
  expect(load).toHaveBeenCalledOnce();
});

it("bounds loaded timeline images after scrolling 500 clips and keeps recent and selected images", async () => {
  const observed = new Set<Element>();
  let deliver!: (elements: Element[], visible: boolean) => void;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        deliver = (elements, isIntersecting) =>
          callback(
            elements.map(
              (target) =>
                ({ target, isIntersecting }) as IntersectionObserverEntry,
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
  const clip = loadComponent("apps/desktop/src/components/TimelineClip.vue", {
    "../thumbnail-viewport": thumbnails,
    "vue-i18n": { useI18n: () => ({ t: String }) },
    "../i18n": { formatDuration: String, formatNumber: String },
  });
  const items = Array.from({ length: 500 }, (_, index) => ({
    clip: { id: String(index), timelineDuration: 3 },
    selected: index === 0,
    thumbnailSrc: `/thumb/${index}`,
  }));
  const mounted = mountComponent(
    () => items.map((props) => vue.h(clip, props)),
    {},
  );
  const buttons = flatten(mounted.root).filter((node) => node.tag === "button");
  const targets = [...observed];
  const image = (index: number) =>
    buttons[index]!.children.find((node) => node.tag === "img");
  try {
    expect(observed.size).toBe(500);
    deliver(targets, false);
    const selected = image(0);
    expect(selected).toBeDefined();
    for (let i = 0; i < targets.length; i += 10) {
      deliver(targets.slice(Math.max(0, i - 10), i), false);
      deliver(targets.slice(i, i + 10), true);
      await vue.nextTick();
      expect(image(i)?.props.src).toBe(`/thumb/${i}`);
    }
    expect(buttons.filter((_, i) => image(i)).length).toBeLessThanOrEqual(43);
    expect(image(0)).toBe(selected);
    expect(image(1)).toBeUndefined();
    const recent = image(480);
    expect(recent).toBeDefined();
    deliver(targets.slice(490), false);
    deliver(targets.slice(480, 490), true);
    await vue.nextTick();
    expect(image(480)).toBe(recent);
    deliver(targets.slice(0, 10), true);
    await vue.nextTick();
    expect(image(1)?.props.src).toBe("/thumb/1");
  } finally {
    mounted.unmount();
  }
  expect(observed.size).toBe(0);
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
