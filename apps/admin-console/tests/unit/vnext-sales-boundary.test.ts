import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

/** RT-1729 AC3: the Manager Ask reaches VNext through the adapter slot only; no `next` file imports it. */
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? files(join(dir, e.name))
      : /\.(ts|tsx)$/.test(e.name)
        ? [join(dir, e.name)]
        : [],
  );

describe("src/next boundary", () => {
  test("no file under src/next imports ai-manager-sales", () => {
    const offenders = files(join(__dirname, "..", "..", "src", "next")).filter((f) =>
      /from\s+["'](@\/ai-manager-sales|\.\.\/.*ai-manager-sales)/.test(readFileSync(f, "utf8")),
    );
    expect(offenders).toEqual([]);
  });
});
