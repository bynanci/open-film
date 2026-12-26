import test from "node:test";
import assert from "node:assert/strict";
import { footerTrailers, validateDcoCommit } from "../dco-policy.mjs";

function commit(message, email = "contributor@example.org") {
  return {
    sha: "a".repeat(40),
    commit: { author: { name: "Contributor", email }, message },
  };
}

test("accepts a genuine author sign-off at the end of a commit message", () => {
  const result = validateDcoCommit(
    commit(
      "feat: add editor feature\n\nSigned-off-by: Contributor <contributor@example.org>",
    ),
  );
  assert.equal(result.valid, true);
});

test("accepts a CRLF-formatted message and case-insensitive trailer key", () => {
  const result = validateDcoCommit(
    commit(
      "fix: issue\r\n\r\nsigned-off-by: Contributor <CONTRIBUTOR@example.org>",
    ),
  );
  assert.equal(result.valid, true);
});

test("rejects unsigned contributions", () => {
  assert.equal(
    validateDcoCommit(commit("feat: add editor feature")).valid,
    false,
  );
});

test("rejects a sign-off embedded inside a quoted message body", () => {
  const result = validateDcoCommit(
    commit(
      "feat: example\nQuoted lines:\nSigned-off-by: Contributor <contributor@example.org>",
    ),
  );
  assert.equal(result.valid, false);
  assert.deepEqual(
    footerTrailers("message\nSigned-off-by: Person <p@example.org>"),
    [],
  );
});

test("rejects a sign-off for someone other than the commit author", () => {
  const result = validateDcoCommit(
    commit("feat: example\n\nSigned-off-by: Other Person <other@example.org>"),
  );
  assert.equal(result.valid, false);
});

test("requires a sign-off for each named co-author", () => {
  const message =
    "feat: pair edit\n\n" +
    "Signed-off-by: Contributor <contributor@example.org>\n" +
    "Co-authored-by: Collaborator <collaborator@example.org>";
  assert.equal(validateDcoCommit(commit(message)).valid, false);
  assert.equal(
    validateDcoCommit(
      commit(
        message + "\nSigned-off-by: Collaborator <collaborator@example.org>",
      ),
    ).valid,
    true,
  );
});

test("rejects malformed sign-off and missing author email", () => {
  const malformed = validateDcoCommit(
    commit("feat: example\n\nSigned-off-by: Nobody"),
  );
  assert.equal(malformed.valid, false);
  assert.equal(
    validateDcoCommit(
      commit("feat: example\n\nSigned-off-by: Person <p@example.org>", ""),
    ).valid,
    false,
  );
});

test("does not require an exact name match when the email is the same", () => {
  const result = validateDcoCommit(
    commit(
      "docs: add guide\n\nSigned-off-by: Legal Name <contributor@example.org>",
    ),
  );
  assert.equal(result.valid, true);
});

test("uses the read-only PR event and checks out only default-branch policy code", async () => {
  const { readFileSync } = await import("node:fs");
  const workflow = readFileSync(
    ".github/workflows/contributor-provenance.yml",
    "utf8",
  );
  assert.match(workflow, /^ {2}pull_request:$/mu);
  assert.doesNotMatch(
    workflow,
    /^ {2}pull_request_target:|: write$|secrets\.|\b(?:npm|pnpm|yarn)\b/mu,
  );
  assert.match(
    workflow,
    /permissions:\n {2}contents: read\n {2}pull-requests: read\n/u,
  );
  assert.match(workflow, /^ {10}persist-credentials: false$/mu);
  const refs = workflow.match(/^ {10}ref: .+$/gmu);
  assert.deepEqual(refs, [
    "          ref: ${{ github.event.pull_request.base.ref == github.event.repository.default_branch && github.event.pull_request.base.sha || github.event.repository.default_branch }}",
  ]);
  assert.match(
    workflow,
    /OPENFILM_PR_HEAD: \$\{\{ github.event.pull_request.head.sha \}\}/u,
  );
  assert.match(workflow, /run: node scripts\/ci\/check-pr-provenance.mjs/u);
});

test("checks the same complete PR revision before and after pagination", async () => {
  const { spawnSync } = await import("node:child_process");
  const head = "b".repeat(40);
  const base = { sha: "c".repeat(40) };
  const pull = { head: { sha: head }, base, commits: 2 };
  const first = commit(
    "First change\n\nSigned-off-by: Contributor <contributor@example.org>",
  );
  const last = { ...first, sha: head };
  function run(commits, finalPull = pull) {
    const fixture = JSON.stringify([pull, commits, finalPull]);
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      const responses = ${fixture};
      globalThis.fetch = async (url, init) => {
        if (init.redirect !== "error" || init.method) throw Error("Unexpected write or redirect");
        return Response.json(responses.shift());
      };
      await import("./scripts/ci/check-pr-provenance.mjs");
    `,
      ],
      {
        encoding: "utf8",
        env: {
          GITHUB_REPOSITORY: "fixture/project",
          OPENFILM_PR_NUMBER: "1",
          OPENFILM_PR_HEAD: head,
          GITHUB_TOKEN: "fixture-only",
          ...(process.platform === "win32"
            ? { SystemRoot: process.env.SystemRoot }
            : {}),
        },
      },
    );
    assert.ifError(result.error);
    return result;
  }
  assert.equal(run([first, last]).status, 0);
  assert.match(run([last]).stderr, /incomplete/u);
  assert.match(run([last, last]).stderr, /duplicated/u);
  assert.match(run([commit("Unsigned"), last]).stderr, /missing final-block/u);
  assert.match(
    run([first, last], { ...pull, head: { sha: "d".repeat(40) } }).stderr,
    /head changed/u,
  );
  assert.match(
    run([first, last], { ...pull, base: { sha: "e".repeat(40) } }).stderr,
    /PR changed/u,
  );
  assert.match(
    run([first, last], { ...pull, commits: 3 }).stderr,
    /PR changed/u,
  );
});
