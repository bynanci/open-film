// SPDX-License-Identifier: Apache-2.0
import type { ChildProcessWithoutNullStreams } from "node:child_process";

type Launcher = Pick<
  ChildProcessWithoutNullStreams,
  "stdin" | "stdout" | "stderr"
> & {
  once(event: "error", listener: (error: Error) => void): void;
  once(event: "close", listener: (code: number | null) => void): void;
};

/** The owner must request shutdown between ready and closed. Never log the session. */
export async function verifyOwnedLaunch(child: Launcher) {
  let phase: "starting" | "closing" | "closed" | "failed" = "starting";
  const fail = () => {
    if (phase === "failed") return;
    phase = "failed";
    // EOF requests graceful shutdown. A failed close does not authorize a kill.
    child.stdin.end();
  };
  const frame = Buffer.alloc(16384);
  let length = 0;
  child.once("error", fail);
  child.stdin.on("error", fail);
  child.stdout.on("error", fail);
  child.stderr.on("error", fail);
  child.stderr.resume();
  child.stdout.on("data", (bytes: Buffer) => {
    if (phase === "failed") return;
    if (phase === "closed" || length + bytes.length > frame.length)
      return fail();
    length += bytes.copy(frame, length);
    const end = bytes.indexOf(10);
    if (end === -1) return;
    // Another message already queued before our reply cannot acknowledge it.
    if (end !== bytes.length - 1) return fail();
    try {
      const value = JSON.parse(frame.toString("utf8", 0, length)) as {
        state?: string;
        port?: number;
        session?: string;
      };
      length = 0;
      if (
        phase === "starting" &&
        value.state === "ready" &&
        Number.isInteger(value.port) &&
        Number(value.port) >= 1 &&
        Number(value.port) <= 65535 &&
        typeof value.session === "string" &&
        /^[a-f0-9]{64}$/u.test(value.session)
      ) {
        phase = "closing";
        child.stdin.write('{"type":"shutdown"}\n');
      } else if (phase === "closing" && value.state === "closed") {
        phase = "closed";
      } else fail();
    } catch {
      fail();
    }
  });
  const timer = setTimeout(fail, 60_000);
  // Child exit can precede the final stdout bytes. Wait for all pipes to close.
  const success = await new Promise<boolean>((resolve) => {
    child.once("close", (code) => resolve(code === 0 && phase === "closed"));
  });
  clearTimeout(timer);
  if (!success) throw new Error("Owned runtime start/close smoke failed");
  return { ready: true, closed: true };
}
