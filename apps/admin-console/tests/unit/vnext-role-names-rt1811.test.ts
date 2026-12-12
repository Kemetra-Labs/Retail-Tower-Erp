import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, test } from "vitest";

/**
 * RT-1811 (F29): the organization admin role has one Arabic name everywhere, «مدير المؤسسة» (the
 * VNext design's name, `role.tenant_admin`). DESIGN.md §8 uses «المؤسسة», never «المستأجر».
 */
const root = process.cwd();

function sources(dir: string): Array<{ file: string; code: string }> {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "generated" ? [] : sources(path);
    return /\.tsx?$/.test(name)
      ? [{ file: relative(root, path).replace(/\\/g, "/"), code: readFileSync(path, "utf8") }]
      : [];
  });
}

describe("one Arabic name per role (RT-1811)", () => {
  test("no other name for the role appears in src", () => {
    // The owner is «المالك» (role.owner), never «مالك المؤسسة».
    const other =
      /مسؤول المؤسسة|مسؤول المستأجر|مدير المستأجر|مسؤولها|المالك أو المسؤول|مالك المؤسسة/;
    const hits = sources(join(root, "src"))
      .filter((s) => other.test(s.code))
      .map((s) => s.file);
    expect(hits).toEqual([]);
  });

  test("the role label is «مدير المؤسسة»", () => {
    const common = readFileSync(join(root, "src/i18n/messages/ar/common.ts"), "utf8");
    expect(common).toContain('"role.tenant_admin": "مدير المؤسسة"');
  });
});
