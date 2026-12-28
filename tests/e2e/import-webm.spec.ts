import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { runProcess } from "@openfilm/media";
import { createFilm, initialLocale, uiText } from "./ui-helpers.js";

const api = "http://127.0.0.1:4310/api";
const text = (key: string) => uiText("zh-TW", key);

test("a VP9-capable player can opt in to original WebM previews on upload", async ({
  page,
  request,
}) => {
  const root = await mkdtemp(join(tmpdir(), "openfilm-vp9-"));
  const file = join(root, "shot.webm");
  try {
    await runProcess("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=160x90:r=24:d=1",
      "-c:v",
      "libvpx-vp9",
      "-deadline",
      "realtime",
      "-cpu-used",
      "6",
      "-pix_fmt",
      "yuv420p",
      file,
    ]);
    await initialLocale(page, "zh-TW");
    await page.goto("/");
    await createFilm(
      page,
      {
        title: "WebM",
        path: join(root, "webm.openfilm"),
        contentLocale: "zh-TW",
      },
      "zh-TW",
    );
    const panel = page.getByRole("region", {
      name: text("app.import.label"),
      exact: true,
    });
    await panel
      .getByLabel(text("app.import.addFiles"), { exact: true })
      .setInputFiles(file);
    const box = panel.getByRole("checkbox", {
      name: text("app.import.deferPreviews"),
      exact: true,
    });
    await expect(box).not.toBeChecked();
    await box.check();
    await expect(panel.locator("#import-preview-hint")).toContainText(
      "VP9 WebM",
    );
    const response = page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === "/api/import" &&
        res.request().method() === "POST",
    );
    await panel
      .getByRole("button", {
        name: text("app.import.startCompatible"),
        exact: true,
      })
      .click();
    const receipt = await response;
    expect(receipt.status()).toBe(202);
    expect(receipt.request().postDataJSON()).toMatchObject({
      deferWebmPreviews: true,
    });
    await expect(
      page.getByText(text("app.activity.import.complete"), { exact: true }),
    ).toBeVisible({ timeout: 30000 });
    const { assets } = await (await request.get(api + "/assets")).json();
    expect(assets).toHaveLength(1);
    expect(assets[0].proxyUri).toBeFalsy();
    expect(assets[0].thumbnailUri).toBeTruthy();
    const source = await request.get(api + "/source/" + assets[0].id, {
      headers: { Range: "bytes=0-63" },
    });
    expect(source.status()).toBe(206);
    expect(source.headers()["x-openfilm-preview"]).toBe("original");
    expect(source.headers()["content-type"]).toContain("video/webm");
  } finally {
    await request.post(api + "/project/close", { data: {} });
    await rm(root, { recursive: true, force: true });
  }
});
