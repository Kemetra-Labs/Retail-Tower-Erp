// @vitest-environment node
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import { afterAll, describe, expect, test } from "vitest";

/**
 * RT-1718: a build made with VITE_VNEXT_PREVIEW=off (the RT-1750 rollback build) carries no VNext
 * CSS, no VNext font rules and no VNext font files; every other build (the default since the RT-1750
 * cutover) still carries all of them (the control that proves
 * this guard can fail: remove the gate in src/shell/nextRoutes.tsx or vite.config.ts and the
 * preview-off case goes red). Each case runs the real `vite build` into a temp folder.
 */
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

async function buildWith(preview: string | undefined) {
  const outDir = mkdtempSync(join(tmpdir(), "rt1718-"));
  dirs.push(outDir);
  const before = process.env.VITE_VNEXT_PREVIEW;
  if (preview === undefined) Reflect.deleteProperty(process.env, "VITE_VNEXT_PREVIEW");
  else process.env.VITE_VNEXT_PREVIEW = preview;
  try {
    await build({
      logLevel: "silent",
      build: { outDir, emptyOutDir: true, sourcemap: false, reportCompressedSize: false },
    });
  } finally {
    if (before === undefined) Reflect.deleteProperty(process.env, "VITE_VNEXT_PREVIEW");
    else process.env.VITE_VNEXT_PREVIEW = before;
  }
  const assets = readdirSync(join(outDir, "assets"));
  const css = assets
    .filter((f) => f.endsWith(".css"))
    .map((f) => readFileSync(join(outDir, "assets", f), "utf8"))
    .join("\n");
  const js = assets
    .filter((f) => f.endsWith(".js"))
    .map((f) => readFileSync(join(outDir, "assets", f), "utf8"))
    .join("\n");
  return { css, js, fonts: assets.filter((f) => f.endsWith(".woff2")) };
}

const VNEXT_ROOT = /\[data-ui=["']?vnext["']?\]/;

describe("VNext preview switch in the production bundle", () => {
  test.each(["off"])(
    "preview off (%j): no [data-ui=vnext] rule, no VNext font family, no font file",
    async (value) => {
      const out = await buildWith(value);
      expect(out.css).not.toMatch(VNEXT_ROOT);
      expect(out.css).not.toContain("VNext Plex");
      expect(out.css).not.toContain("VNext Readex");
      expect(out.css).not.toContain("@font-face");
      expect(out.fonts).toEqual([]);
      expect(out.js).not.toContain("data-ui");
    },
    180_000,
  );

  test.each([undefined, "on"])(
    "default (%j): the VNext stylesheet, font rules and eight font files are present",
    async (value) => {
      const out = await buildWith(value);
      expect(out.css).toMatch(VNEXT_ROOT);
      expect(out.css).toContain("VNext Plex");
      expect(out.fonts).toHaveLength(8);
    },
    180_000,
  );
});
