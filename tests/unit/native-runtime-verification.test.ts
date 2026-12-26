// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { verifyOwnedLaunch } from "../../scripts/native/verify-launch.js";

afterEach(() => {
  vi.useRealTimers();
});
const ready = {
  state: "ready",
  port: 17311,
  session: "a".repeat(64),
  warnings: ["runtime.optionalMetadata"],
};
const closed = { state: "closed" };
const blocked = { state: "blocked", code: "runtime.closeFailed" };
const frame = (value: unknown) => JSON.stringify(value) + "\n";
const shutdown = '{"type":"shutdown"}\n';

function fixture() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  const result = verifyOwnedLaunch(child);
  const send = (value: unknown) => child.stdout.write(frame(value));
  const finish = (code = 0) => {
    child.emit("exit", code);
    child.emit("close", code);
  };
  return { child, result, send, finish };
}

it("waits for the last stdout bytes before accepting a clean launcher exit", async () => {
  const { child, result } = fixture();
  const line = frame(ready);
  child.stdout.write(line.slice(0, 16));
  expect(child.stdin.read()).toBeNull();
  child.stdout.write(line.slice(16));
  expect(child.stdin.read()?.toString()).toBe(shutdown);
  child.emit("exit", 0);
  await Promise.resolve();
  child.stdout.write(frame(closed));
  child.emit("close", 0);
  await expect(result).resolves.toEqual({ ready: true, closed: true });
});

it.each([
  ["early close", [closed, ready]],
  ["failed close", [ready, blocked, closed]],
  ["failure after close", [ready, closed, blocked]],
  ["duplicate ready", [ready, ready, closed]],
  ["duplicate close", [ready, closed, closed]],
  ["missing endpoint", [{ state: "ready" }, closed]],
  ["invalid port", [{ ...ready, port: 65536 }, closed]],
  ["invalid session", [{ ...ready, session: "invalid" }, closed]],
  ["unknown state", [ready, { state: "unexpected" }, closed]],
  ["missing close", [ready]],
] as const)("rejects %s even with exit code zero", async (_name, sequence) => {
  const { result, send, finish } = fixture();
  for (const value of sequence) send(value);
  finish();
  await expect(result).rejects.toThrow(
    "Owned runtime start/close smoke failed",
  );
});

it.each(["partial", "oversize", "nonzero", "late"] as const)(
  "rejects %s completion",
  async (fault) => {
    vi.useFakeTimers();
    const { child, result, send, finish } = fixture();
    send(ready);
    if (fault === "late") {
      vi.advanceTimersByTime(60_000);
      expect(child.stdin.writableEnded).toBe(true);
    }
    send(closed);
    if (fault === "partial") child.stdout.write("{");
    if (fault === "oversize") child.stdout.write("x".repeat(16385));
    finish(fault === "nonzero" ? 1 : 0);
    await expect(result).rejects.toThrow(
      "Owned runtime start/close smoke failed",
    );
  },
);

it.each([
  "invalid JSON",
  "unsolicited close",
  "stdin failure",
  "spawn failure",
])(
  "reports %s without exposing private output or retrying shutdown",
  async (fault) => {
    const { child, result, send, finish } = fixture();
    if (fault === "invalid JSON") child.stdout.write("private payload\n");
    if (fault === "unsolicited close")
      child.stdout.write(frame(ready) + frame(closed));
    if (fault === "stdin failure")
      child.stdin.emit("error", new Error("private payload"));
    if (fault === "spawn failure")
      child.emit("error", new Error("private payload"));
    expect(child.stdin.writableEnded).toBe(true);
    send(ready);
    send(closed);
    expect(child.stdin.read()).toBeNull();
    finish();
    await expect(result).rejects.toEqual(
      new Error("Owned runtime start/close smoke failed"),
    );
  },
);
