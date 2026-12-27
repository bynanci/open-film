// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { proxyProgress } from "../src/proxy-progress.js";

it("accepts only advancing microsecond timestamps across arbitrary pipe reads", () => {
  const seen: number[] = [];
  const send = proxyProgress(4, (value) => seen.push(value))!;
  for (const chunk of [
    "frame=100\r\nout_time_",
    "us=500000\r",
    "\nout_time_ms=9999999\nprogress=continue\n",
    "out_time_us=300000\nout_time_us=500000\nout_time_us=0\n",
    "out_time_us=N/A\nout_time_us=-1\nout_time_us=1.5e7\nout_time_us=1000000\n",
    "z".repeat(200),
    "out_time_us=2000000\nprogress=end\n",
    "out_time_us=3000000\nout_time_us=4200000\nout_time_us=4600000\n",
  ])
    send(Buffer.from(chunk));
  expect(seen).toEqual([0.125, 0.25, 0.75, 1]);
});
it("does not start a progress pipe without a consumer and a finite positive duration", () => {
  for (const duration of [undefined, 0, -1, NaN, Infinity])
    expect(proxyProgress(duration, vi.fn())).toBeUndefined();
  expect(proxyProgress(1)).toBeUndefined();
});
