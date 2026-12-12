import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, test } from "vitest";

/**
 * RT-1809: a VNext form that only writes URL filters (a search box, a filter bar) is not unsaved
 * work. Without `data-dirty-guard="off"` the shell's dirty guard marks it dirty on the first
 * keystroke, and every later filter change (a URL `search` change) raises "leave without saving?".
 * The behaviour of the opt-out itself is covered in dirty-guard.test.tsx; this pins which forms
 * use it, so a new filter form cannot ship without it and an edit sheet cannot opt out.
 */
const root = process.cwd();
const NEXT = join(root, "src/next");

function sources(dir: string): Array<{ file: string; code: string }> {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return name.endsWith(".tsx")
      ? [{ file: relative(root, path).replace(/\\/g, "/"), code: readFileSync(path, "utf8") }]
      : [];
  });
}

/** Every `<form …>` opening tag (JSX attributes may hold `>` inside braces, so stop at `>\n`). */
function formTags(code: string): string[] {
  return [...code.matchAll(/<form\b[\s\S]*?>\s*\n/g)].map((m) => m[0]);
}

const forms = sources(NEXT).flatMap(({ file, code }) =>
  formTags(code).map((tag) => ({ file, tag })),
);
const isFilterForm = (tag: string): boolean =>
  /className="[^"]*\bd-[\w-]*(search|filters)\b/.test(tag);
const optsOut = (tag: string): boolean => /data-dirty-guard="off"/.test(tag);

describe("VNext filter forms and the leave guard (RT-1809)", () => {
  test("the scan finds the filter forms it is meant to check", () => {
    const files = forms.filter((f) => isFilterForm(f.tag)).map((f) => f.file);
    expect(files).toEqual(
      expect.arrayContaining([
        "src/next/sales/Receipts.tsx",
        "src/next/products/Catalog.tsx",
        "src/next/products/Unmatched.tsx",
      ]),
    );
  });

  test("every search or filter form opts out of the leave guard", () => {
    const missing = forms.filter((f) => isFilterForm(f.tag) && !optsOut(f.tag)).map((f) => f.file);
    expect(missing).toEqual([]);
  });

  test("no edit sheet opts out: its edits stay unsaved work", () => {
    const sheets = forms
      .filter(
        (f) => /Sheets?\.tsx$|EditSheet|StoreEditor|Codes\.tsx$/.test(f.file) && optsOut(f.tag),
      )
      .map((f) => f.file);
    expect(sheets).toEqual([]);
  });
});
