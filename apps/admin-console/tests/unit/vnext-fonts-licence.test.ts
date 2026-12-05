import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

/**
 * RT-1717: font compliance for the VNext frame. Every bundled font file is the unmodified upstream
 * @fontsource file (recorded by SHA-256 in vnext-fonts-NOTICE.md), is declared in vnext.css, and ships with its
 * SIL OFL 1.1 notice (public/licenses is copied to dist by Vite). Fonts load only from this repo.
 */
const root = process.cwd();
const fontsDir = join(root, "src/next/fonts");
const read = (path: string): string => readFileSync(join(root, path), "utf8");
const files = readdirSync(fontsDir).filter((f) => f.endsWith(".woff2"));
const notice = read("public/licenses/vnext-fonts-NOTICE.md");
const licence = read("public/licenses/vnext-fonts-OFL.txt");
const css = read("src/next/vnext.css");

describe("VNext fonts: licence and provenance", () => {
  test("eight font files are bundled", () => {
    expect(files).toHaveLength(8);
  });

  test("every font file matches the SHA-256 recorded in vnext-fonts-NOTICE.md (unmodified upstream bytes)", () => {
    for (const f of files) {
      const sha = createHash("sha256")
        .update(readFileSync(join(fontsDir, f)))
        .digest("hex");
      expect(notice, f).toContain(`| \`${f}\` | \`${sha}\` |`);
    }
  });

  test("every font file is declared in vnext.css and every declared file exists", () => {
    for (const f of files) expect(css, f).toContain(`./fonts/${f}`);
    const declared = [...css.matchAll(/url\(\.\/fonts\/([^)]+)\)/g)].map((m) => m[1]);
    for (const f of declared) expect(files, String(f)).toContain(f);
  });

  test("fonts load only from this repository, never from a third-party host", () => {
    expect(css).not.toMatch(/url\(\s*["']?(?:https?:)?\/\//);
    expect(css).not.toMatch(/@import\s+url\(\s*["']?(?:https?:)?\/\//);
  });

  test("the shipped notice carries both copyright lines and the full OFL 1.1 text", () => {
    expect(licence).toContain("Copyright 2019 IBM Corp. All rights reserved.");
    expect(licence).toContain("Copyright 2019 The Readex Pro Project Authors");
    expect(licence.match(/SIL OPEN FONT LICENSE Version 1\.1 - 26 February 2007/g)).toHaveLength(2);
    expect(licence.match(/PERMISSION & CONDITIONS/g)).toHaveLength(2);
    expect(licence.match(/DISCLAIMER/g)).toHaveLength(2);
  });

  test("only the two licensed families are declared", () => {
    const families = new Set(
      [...css.matchAll(/@font-face\s*\{\s*font-family:\s*"([^"]+)"/g)].map((m) => m[1]),
    );
    expect([...families].sort()).toEqual(["VNext Plex", "VNext Readex"]);
  });
});
