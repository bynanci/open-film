// SPDX-License-Identifier: Apache-2.0
import { queryObjects } from "node:v8";
import {
  observeTimelineThumbnail,
  whenThumbnailNear,
} from "../../apps/desktop/src/thumbnail-viewport.ts";

// Mirror the browser's strong reference to a live callback. A disconnected
// target must be collectible while the module still owns the observer.
globalThis.IntersectionObserver = class {
  constructor(callback) {
    this.callback = callback;
  }
  observe() {}
  unobserve() {}
};
globalThis.requestAnimationFrame = () => 1;

class Thumbnail {}

const count = () => queryObjects(Thumbnail, { format: "count" });

function openAndClose() {
  const load = () => {};
  const cleanups = [
    whenThumbnailNear(new Thumbnail(), load),
    whenThumbnailNear(new Thumbnail(), load, true),
    observeTimelineThumbnail(new Thumbnail(), load),
  ];
  const mounted = count();
  for (const stop of cleanups) stop();
  return mounted;
}

const mounted = openAndClose();
console.log(JSON.stringify({ mounted, remaining: count() }));
