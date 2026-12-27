import { afterEach, beforeEach, expect, it, vi } from "vitest";

interface Probe {
  file: string;
  args: string[];
  options: {
    env?: NodeJS.ProcessEnv;
    signal: AbortSignal;
    timeout: number;
    maxBuffer: number;
    windowsHide?: boolean;
  };
  finish(error: Error | null, output: string): void;
}

const evidence = vi.hoisted(() => ({
  platform: "win32",
  output: "",
  error: false,
  shellEnvironment: undefined as NodeJS.ProcessEnv | undefined,
  queries: 0,
  attempts: [] as Probe[],
  spawnError: false,
}));
vi.mock("node:os", () => ({
  platform: () => evidence.platform,
  hostname: () => "same-hostname",
}));
vi.mock("node:child_process", () => ({
  execFile: (
    file: string,
    args: string[],
    options: Probe["options"],
    finish: Probe["finish"],
  ) => {
    evidence.attempts.push({ file, args, options, finish });
    if (evidence.spawnError) throw new Error("Cannot start OS identity query");
  },
  execFileSync: (
    _command: string,
    _args: string[],
    options: { env?: NodeJS.ProcessEnv },
  ) => {
    evidence.queries++;
    evidence.shellEnvironment = options.env;
    if (evidence.error) throw new Error("OS identity is unavailable");
    return evidence.output;
  },
}));

const machine = "11111111-2222-4333-8444-555555555555";
const boot = "2026-10-17T00:00:00.0000000Z";
beforeEach(() => {
  vi.stubEnv("SystemRoot", "C:\\Windows");
  evidence.platform = "win32";
  evidence.output = JSON.stringify({ machine, boot });
  evidence.error = false;
  evidence.shellEnvironment = undefined;
  evidence.queries = 0;
  evidence.attempts = [];
  evidence.spawnError = false;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
async function loadOwnerModule() {
  vi.resetModules();
  return import("../src/review-owner.js");
}

it("loads without a shell and only queries once for standalone synchronous callers", async () => {
  const owners = await loadOwnerModule();
  expect(owners.ownsReviewOwner({})).toBe(false);
  expect(owners.reviewOwnerState(undefined)).toBe("unknown");
  expect(evidence.queries).toBe(0);
  expect(evidence.attempts).toHaveLength(0);
  const first = owners.createReviewOwner();
  expect(owners.createReviewOwner().host).toBe(first.host);
  await owners.prepareReviewOwners();
  owners.warmReviewOwners()();
  expect(evidence.queries).toBe(1);
  expect(evidence.attempts).toHaveLength(0);
});

it.each(["win32", "darwin"])(
  "shares one asynchronous %s boot query across servers and concurrent opens",
  async (platform) => {
    evidence.platform = platform;
    if (platform === "darwin") evidence.output = machine;
    vi.stubEnv("PSModulePath", "C:\\untrusted\\Modules");
    const owners = await loadOwnerModule();
    const release1 = owners.warmReviewOwners();
    const release2 = owners.warmReviewOwners();
    const first = owners.prepareReviewOwners();
    const second = owners.prepareReviewOwners();
    expect(first).toBe(second);
    expect(evidence.attempts).toHaveLength(1);
    const query = evidence.attempts[0]!;
    expect(query.options).toMatchObject({ timeout: 5000, maxBuffer: 4096 });
    if (platform === "win32") {
      expect(query.file).toBe(
        "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      );
      expect(query.options.windowsHide).toBe(true);
      expect(query.options.env?.PSModulePath).toBe(
        "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules",
      );
      expect(query.args.slice(0, 3)).toEqual([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
      ]);
    } else {
      expect(query.file).toBe("/usr/sbin/sysctl");
      expect(query.args).toEqual(["-n", "kern.bootsessionuuid"]);
    }
    release1();
    release2();
    expect(query.options.signal.aborted).toBe(false);
    query.finish(null, evidence.output + "\n");
    await Promise.all([first, second]);
    const owner = owners.createReviewOwner();
    expect(owners.reviewOwnerState(owner)).toBe("alive");
    expect(evidence.queries).toBe(0);
    const standalone = await loadOwnerModule();
    expect(standalone.createReviewOwner().host).toBe(owner.host);
  },
);

it("aborts only the last idle server and ignores late evidence from a cancelled probe", async () => {
  const owners = await loadOwnerModule();
  const release1 = owners.warmReviewOwners();
  const release2 = owners.warmReviewOwners();
  const old = evidence.attempts[0]!;
  release1();
  release1();
  expect(old.options.signal.aborted).toBe(false);
  release2();
  expect(old.options.signal.aborted).toBe(true);
  const ready = owners.prepareReviewOwners();
  expect(evidence.attempts).toHaveLength(2);
  evidence.attempts[1]!.finish(null, evidence.output);
  await ready;
  const owner = owners.createReviewOwner();
  old.finish(
    null,
    JSON.stringify({ machine, boot: "2026-10-18T00:00:00.0000000Z" }),
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(owners.createReviewOwner().host).toBe(owner.host);
  expect(evidence.queries).toBe(0);
});

it("supersedes an unfinished warm-up for synchronous callers without overwriting reservations", async () => {
  const owners = await loadOwnerModule();
  const release = owners.warmReviewOwners();
  const query = evidence.attempts[0]!;
  const ready = owners.prepareReviewOwners();
  const owner = owners.createReviewOwner();
  expect(query.options.signal.aborted).toBe(true);
  query.finish(new Error("aborted"), "");
  await ready;
  release();
  expect(owners.createReviewOwner().host).toBe(owner.host);
  expect(owners.ownsReviewOwner(owner)).toBe(true);
  expect(evidence.queries).toBe(1);
});

it("retries a killed cold Windows query before a child reserves its first job", async () => {
  const owners = await loadOwnerModule();
  const ready = owners.prepareReviewOwners();
  const timedOut = Object.assign(new Error("timeout"), { killed: true });
  evidence.attempts[0]!.finish(timedOut, "");
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(evidence.attempts).toHaveLength(2);
  expect(owners.prepareReviewOwners()).toBe(ready);
  const retry = evidence.attempts[1]!;
  expect(retry.options.timeout).toBe(5000);
  retry.finish(null, evidence.output);
  await ready;
  const child = owners.createReviewOwner();
  expect(evidence.queries).toBe(0);
  const peer = await loadOwnerModule();
  expect(peer.reviewOwnerState(child)).toBe("alive");
  expect(peer.ownsReviewOwner(child)).toBe(false);
});

it("stays unknown after two killed queries and never probes an unverified PID", async () => {
  const owners = await loadOwnerModule();
  const ready = owners.prepareReviewOwners();
  const timedOut = Object.assign(new Error("timeout"), { killed: true });
  for (const index of [0, 1]) {
    evidence.attempts[index]!.finish(timedOut, "");
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  await ready;
  const probe = vi.spyOn(process, "kill");
  const local = owners.createReviewOwner();
  expect(owners.ownsReviewOwner(local)).toBe(true);
  expect(owners.reviewOwnerState({ ...local, pid: process.pid + 1 })).toBe(
    "unknown",
  );
  expect(evidence.attempts).toHaveLength(2);
  expect(evidence.queries).toBe(0);
  expect(probe).not.toHaveBeenCalled();
});

it("does not spend the retry on a cancelled warm-up", async () => {
  const owners = await loadOwnerModule();
  const release = owners.warmReviewOwners();
  release();
  evidence.attempts[0]!.finish(
    Object.assign(new Error("abort"), { killed: true }),
    "",
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(evidence.attempts).toHaveLength(1);
  const ready = owners.prepareReviewOwners();
  evidence.attempts[1]!.finish(
    Object.assign(new Error("timeout"), { killed: true }),
    "",
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(evidence.attempts).toHaveLength(3);
  evidence.attempts[2]!.finish(null, evidence.output);
  await ready;
  expect(evidence.queries).toBe(0);
});

it("discards a late retry when the last idle server closes", async () => {
  const owners = await loadOwnerModule();
  const release = owners.warmReviewOwners();
  evidence.attempts[0]!.finish(
    Object.assign(new Error("timeout"), { killed: true }),
    "",
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  const retry = evidence.attempts[1]!;
  release();
  expect(retry.options.signal.aborted).toBe(true);
  const opening = owners.prepareReviewOwners();
  retry.finish(null, evidence.output);
  evidence.attempts[2]!.finish(new Error("unavailable"), "");
  await opening;
  const unverified = owners.createReviewOwner();
  const verified = await loadOwnerModule();
  const reference = verified.createReviewOwner();
  expect(unverified.host).not.toBe(reference.host);
  expect(owners.reviewOwnerState(reference)).toBe("alive");
  expect(owners.ownsReviewOwner(unverified)).toBe(true);
});

it.each(["spawn", "timeout", "malformed"])(
  "keeps the cold retry and local tokens after asynchronous %s failure",
  async (failure) => {
    evidence.spawnError = failure === "spawn";
    const owners = await loadOwnerModule();
    const ready = owners.prepareReviewOwners();
    if (failure === "timeout")
      evidence.attempts[0]!.finish(new Error("timeout"), evidence.output);
    if (failure === "malformed") evidence.attempts[0]!.finish(null, "not JSON");
    await ready;
    const queued = owners.createReviewOwner();
    expect(evidence.queries).toBe(0);
    const standalone = await loadOwnerModule();
    const verified = standalone.createReviewOwner();
    expect(queued.host).not.toBe(verified.host);
    expect(owners.reviewOwnerState(verified)).toBe("alive");
    expect(owners.createReviewOwner().host).toBe(verified.host);
    expect(owners.ownsReviewOwner(queued)).toBe(true);
    expect(evidence.queries).toBe(2);
  },
);

it("shares Windows OS evidence across executions without storing the machine identifier", async () => {
  const first = await loadOwnerModule();
  const owner = first.createReviewOwner();
  const second = await loadOwnerModule();
  expect(second.reviewOwnerState(owner)).toBe("alive");
  expect(second.ownsReviewOwner(owner)).toBe(false);
  expect(owner.host).not.toContain(machine);
  expect(owner.host).not.toContain(boot);
});

it("uses only the trusted Windows PowerShell module directory under an inherited Core/user environment", async () => {
  vi.stubEnv(
    "PSModulePath",
    "C:\\Program Files\\PowerShell\\7\\Modules;C:\\untrusted-project\\Modules",
  );
  vi.stubEnv("PSMODULEPATH", "C:\\untrusted-case-variant\\Modules");
  const owners = await loadOwnerModule();
  owners.createReviewOwner();
  expect(evidence.shellEnvironment?.PSModulePath).toBe(
    "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules",
  );
  expect(
    Object.keys(evidence.shellEnvironment ?? {}).filter(
      (key) => key.toLowerCase() === "psmodulepath",
    ),
  ).toEqual(["PSModulePath"]);
});

it.each([
  { machine: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", boot },
  { machine, boot: "2026-10-18T00:00:00.0000000Z" },
])(
  "does not probe an owner from another machine or boot: %j",
  async (other) => {
    const first = await loadOwnerModule();
    const owner = { ...first.createReviewOwner(), pid: process.pid + 1 };
    evidence.output = JSON.stringify(other);
    const second = await loadOwnerModule();
    const probe = vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("No such local PID"), { code: "ESRCH" });
    });
    expect(second.reviewOwnerState(owner)).toBe("unknown");
    expect(probe).not.toHaveBeenCalled();
  },
);

it.each([
  "not JSON",
  "null",
  "{}",
  JSON.stringify({ machine: "", boot }),
  JSON.stringify({ machine: "00000000-0000-0000-0000-000000000000", boot }),
  JSON.stringify({ machine, boot: "not a boot timestamp" }),
  JSON.stringify({ machine, boot: "2026-02-30T00:00:00.0000000Z" }),
])("keeps malformed Windows evidence unverifiable: %s", async (output) => {
  evidence.output = output;
  const first = await loadOwnerModule();
  const owner = first.createReviewOwner();
  const second = await loadOwnerModule();
  expect(first.ownsReviewOwner(owner)).toBe(true);
  expect(second.reviewOwnerState(owner)).toBe("unknown");
});

it("keeps unavailable Windows evidence unknown across executions", async () => {
  evidence.error = true;
  const first = await loadOwnerModule();
  const owner = first.createReviewOwner();
  const second = await loadOwnerModule();
  expect(second.reviewOwnerState(owner)).toBe("unknown");
});

it("revalidates a cold unavailable scope once without orphaning its own queued owners", async () => {
  evidence.error = true;
  const cold = await loadOwnerModule();
  const queued = cold.createReviewOwner();
  evidence.error = false;
  const verified = await loadOwnerModule();
  const verifiedOwner = verified.createReviewOwner();
  const stopped = { ...verifiedOwner, pid: process.pid + 1 };
  const probe = vi.spyOn(process, "kill").mockImplementation(() => {
    throw Object.assign(new Error("No such local PID"), { code: "ESRCH" });
  });
  expect(cold.reviewOwnerState(stopped)).toBe("dead");
  expect(probe).toHaveBeenCalledWith(stopped.pid, 0);
  expect(cold.ownsReviewOwner(queued)).toBe(true);
  expect(cold.reviewOwnerState(queued)).toBe("alive");
  expect(cold.ownsReviewOwner({ ...queued, host: verifiedOwner.host })).toBe(
    false,
  );
  expect(cold.createReviewOwner().host).toBe(verifiedOwner.host);
  expect(evidence.queries).toBe(3);
});

it("bounds failed scope revalidation and never probes foreign owners or loses local tokens", async () => {
  evidence.error = true;
  const cold = await loadOwnerModule();
  const queued = cold.createReviewOwner();
  const foreign = { ...queued, host: "foreign-scope", pid: process.pid + 1 };
  const probe = vi.spyOn(process, "kill");
  expect(cold.reviewOwnerState(foreign)).toBe("unknown");
  expect(evidence.queries).toBe(2);
  evidence.error = false;
  for (let attempt = 0; attempt < 5; attempt++)
    expect(cold.reviewOwnerState(foreign)).toBe("unknown");
  expect(evidence.queries).toBe(2);
  expect(probe).not.toHaveBeenCalled();
  expect(cold.ownsReviewOwner(queued)).toBe(true);
  expect(cold.reviewOwnerState(queued)).toBe("alive");
});

it("shares Darwin OS evidence across executions without storing the boot UUID", async () => {
  evidence.platform = "darwin";
  evidence.output = machine;
  const first = await loadOwnerModule();
  const owner = first.createReviewOwner();
  const second = await loadOwnerModule();
  expect(second.reviewOwnerState(owner)).toBe("alive");
  expect(second.ownsReviewOwner(owner)).toBe(false);
  expect(owner.host).not.toContain(machine);
});

it("probes stopped process on Darwin and reports dead when process is missing", async () => {
  evidence.platform = "darwin";
  evidence.output = machine;
  const first = await loadOwnerModule();
  const owner = first.createReviewOwner();
  const stopped = { ...owner, pid: process.pid + 1 };
  const probe = vi.spyOn(process, "kill").mockImplementation(() => {
    throw Object.assign(new Error("No such local PID"), { code: "ESRCH" });
  });
  const second = await loadOwnerModule();
  expect(second.reviewOwnerState(stopped)).toBe("dead");
  expect(probe).toHaveBeenCalledWith(stopped.pid, 0);
});

it("does not probe a Darwin owner from another boot", async () => {
  evidence.platform = "darwin";
  evidence.output = machine;
  const first = await loadOwnerModule();
  const owner = { ...first.createReviewOwner(), pid: process.pid + 1 };
  evidence.output = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const second = await loadOwnerModule();
  const probe = vi.spyOn(process, "kill");
  expect(second.reviewOwnerState(owner)).toBe("unknown");
  expect(probe).not.toHaveBeenCalled();
});

it.each(["not a uuid", "00000000-0000-0000-0000-000000000000", ""])(
  "keeps malformed Darwin evidence unverifiable: %s",
  async (output) => {
    evidence.platform = "darwin";
    evidence.output = output;
    const first = await loadOwnerModule();
    const owner = first.createReviewOwner();
    const second = await loadOwnerModule();
    expect(first.ownsReviewOwner(owner)).toBe(true);
    expect(second.reviewOwnerState(owner)).toBe("unknown");
  },
);

it("keeps unavailable Darwin evidence unknown across executions", async () => {
  evidence.platform = "darwin";
  evidence.error = true;
  const first = await loadOwnerModule();
  const owner = first.createReviewOwner();
  const second = await loadOwnerModule();
  expect(second.reviewOwnerState(owner)).toBe("unknown");
});

it("does not authorize recovery on an unverified platform", async () => {
  evidence.platform = "freebsd";
  const first = await loadOwnerModule();
  const owner = first.createReviewOwner();
  const second = await loadOwnerModule();
  expect(second.reviewOwnerState(owner)).toBe("unknown");
});
