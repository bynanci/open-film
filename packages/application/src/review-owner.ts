import { createHash, randomUUID } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { readFileSync, readlinkSync } from "node:fs";
import { hostname, platform } from "node:os";
import { win32 } from "node:path";
import type { ReviewExecutionOwner } from "@openfilm/core";
import { windowsPowerShellEnvironment } from "./windows-powershell.js";

type Scope = { host: string; verifiable: boolean };

function bootQuery() {
  const options = { encoding: "utf8" as const, timeout: 5000, maxBuffer: 4096 };
  if (platform() === "darwin")
    return {
      file: "/usr/sbin/sysctl",
      args: ["-n", "kern.bootsessionuuid"],
      options,
    };
  const systemRoot = process.env.SystemRoot;
  if (platform() !== "win32" || !systemRoot || !win32.isAbsolute(systemRoot))
    throw new Error("No verified Windows system directory.");
  // Query the machine and kernel boot together, without user profiles or UI.
  return {
    file: win32.join(
      systemRoot,
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    ),
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$ErrorActionPreference='Stop'; " +
        "$machine=Get-ItemPropertyValue -LiteralPath 'Registry::HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography' -Name MachineGuid; " +
        "$boot=(Get-CimInstance -ClassName Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString('O'); " +
        "ConvertTo-Json -InputObject @{machine=$machine;boot=$boot} -Compress",
    ],
    options: {
      ...options,
      env: windowsPowerShellEnvironment(systemRoot),
      windowsHide: true,
    },
  };
}

function readBootSync() {
  const { file, args, options } = bootQuery();
  return execFileSync(file, args, {
    ...options,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

function unverifiedScope(): Scope {
  // Only this process can match its own local reservations without OS proof.
  return { host: randomUUID(), verifiable: false };
}

// A hostname alone is not enough to probe a PID from a portable project. Bind
// owners to a verified local boot/PID scope before checking liveness.
function processScope(output?: string): Scope {
  try {
    if (platform() === "win32") {
      const evidence = JSON.parse((output ?? readBootSync()).trim()) as {
        machine?: unknown;
        boot?: unknown;
      } | null;
      const machine = evidence?.machine;
      const boot = evidence?.boot;
      if (
        typeof machine !== "string" ||
        !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(machine) ||
        machine === "00000000-0000-0000-0000-000000000000" ||
        typeof boot !== "string" ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$/u.test(boot) ||
        !Number.isFinite(Date.parse(boot)) ||
        new Date(boot).toISOString() !== boot.slice(0, 23) + "Z"
      )
        throw new Error("No verified Windows machine/boot identity.");
      return {
        // Persist only a digest: portable projects must not disclose MachineGuid.
        host: createHash("sha256")
          .update(
            JSON.stringify([
              platform(),
              hostname(),
              machine.toLowerCase(),
              boot,
            ]),
          )
          .digest("hex"),
        verifiable: true,
      };
    }
    if (platform() === "darwin") {
      const boot = (output ?? readBootSync()).trim();
      if (
        !boot ||
        !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(boot) ||
        boot === "00000000-0000-0000-0000-000000000000"
      )
        throw new Error("No verified Darwin machine/boot identity.");
      return {
        // Persist only a digest: portable projects must not disclose boot UUID directly.
        host: createHash("sha256")
          .update(JSON.stringify([platform(), hostname(), boot.toLowerCase()]))
          .digest("hex"),
        verifiable: true,
      };
    }
    if (platform() !== "linux") throw new Error("No verified local PID scope.");
    const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    const namespace = readlinkSync("/proc/self/ns/pid");
    if (!boot || !/^pid:\[\d+\]$/u.test(namespace))
      throw new Error("No verified local PID scope.");
    return {
      host: createHash("sha256")
        .update(JSON.stringify([platform(), hostname(), boot, namespace]))
        .digest("hex"),
      verifiable: true,
    };
  } catch {
    return unverifiedScope();
  }
}

let scope: Scope | undefined;
let scopeRetryAvailable = true;
interface BootProbe {
  controller: AbortController;
  ready: Promise<void>;
  users: number;
}
let pending: BootProbe | undefined;

function needsBootQuery() {
  return platform() === "win32" || platform() === "darwin";
}

// One in-flight probe is shared by all welcome windows and project opens.
// Any failure leaves conservative evidence and the existing single retry.
function prepareScope() {
  if (scope || !needsBootQuery()) return;
  if (pending) return pending;
  const controller = new AbortController();
  const query = () =>
    new Promise<string>((resolve, reject) => {
      const { file, args, options } = bootQuery();
      execFile(
        file,
        args,
        { ...options, signal: controller.signal },
        (error, output) => {
          if (error) reject(error);
          else resolve(output);
        },
      );
    });
  let retried = false;
  const ready = query()
    .catch((error: unknown) => {
      // A cold CIM startup can exhaust the first five seconds. Spend the one
      // retry before the first reservation, while other processes can still
      // recognise its host. Never use a killed process's partial output.
      if (
        platform() !== "win32" ||
        controller.signal.aborted ||
        pending?.controller !== controller ||
        !(error instanceof Error) ||
        !("killed" in error && error.killed === true) ||
        ("code" in error && error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
      )
        throw error;
      retried = true;
      return query();
    })
    .then(processScope, unverifiedScope)
    .then((result) => {
      if (pending?.controller !== controller) return;
      if (retried) scopeRetryAvailable = false;
      scope = result;
      pending = undefined;
    });
  pending = { controller, ready, users: 0 };
  return pending;
}

function cancelProbe() {
  const active = pending;
  pending = undefined;
  active?.controller.abort();
}

/** Release an idle server's probe when it closes without opening a project. */
export function warmReviewOwners() {
  const probe = prepareScope();
  if (!probe) return () => undefined;
  probe.users++;
  let released = false;
  return () => {
    if (released || pending !== probe) return;
    released = true;
    probe.users--;
    if (!probe.users) cancelProbe();
  };
}

/** Opening a project needs verified evidence before synchronous reservations. */
export function prepareReviewOwners() {
  const probe = prepareScope();
  if (!probe) return;
  probe.users++;
  return probe.ready;
}

function currentScope(): Scope {
  // Standalone synchronous callers cannot wait for the event loop. Supersede
  // an outstanding warm-up so its late result cannot change existing owners.
  if (!scope) {
    cancelProbe();
    scope = processScope();
  }
  return scope;
}

const localTokens = new Map<string, string>();

function validOwner(value: unknown): value is ReviewExecutionOwner {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const owner = value as Record<string, unknown>;
  return (
    typeof owner.host === "string" &&
    Boolean(owner.host.trim()) &&
    Number.isSafeInteger(owner.pid) &&
    Number(owner.pid) > 0 &&
    Number(owner.pid) <= 2147483647 &&
    typeof owner.token === "string" &&
    Boolean(owner.token.trim())
  );
}

/** Each initial reservation or retry gets a distinct, durable execution token. */
export function createReviewOwner(): ReviewExecutionOwner {
  const token = randomUUID();
  const { host } = currentScope();
  localTokens.set(token, host);
  return { host, pid: process.pid, token };
}

/** Only this process may consume a queued reservation it actually created. */
export function ownsReviewOwner(value: unknown): value is ReviewExecutionOwner {
  return (
    validOwner(value) &&
    value.pid === process.pid &&
    localTokens.get(value.token) === value.host
  );
}

export function reviewOwnerState(value: unknown): "alive" | "dead" | "unknown" {
  // Keep reservations actually created here alive even if later OS evidence
  // upgrades the scope. Bind each token to its original host, not the new one.
  if (ownsReviewOwner(value)) return "alive";
  if (!validOwner(value)) return "unknown";
  let current = currentScope();
  if (!current.verifiable && scopeRetryAvailable && needsBootQuery()) {
    scopeRetryAvailable = false;
    const verified = processScope();
    if (verified.verifiable) {
      current = verified;
      scope = verified;
    }
  }
  if (value.host !== current.host) return "unknown";
  if (value.pid === process.pid) return "alive";
  if (!current.verifiable) return "unknown";
  try {
    process.kill(value.pid, 0);
    return "alive";
  } catch (error) {
    // EPERM, unavailable process probes, and reused live PIDs cannot prove a
    // dead execution owner. A changed boot/namespace is likewise unknown.
    return (error as NodeJS.ErrnoException).code === "ESRCH"
      ? "dead"
      : "unknown";
  }
}
