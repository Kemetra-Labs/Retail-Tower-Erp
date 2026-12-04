import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  type AllowedEdges,
  BaselineError,
  describe as describeViolation,
  evaluate,
  importSpecifiers,
  parseBaseline,
} from "../../scripts/import-boundaries/rules.ts";

// Fixture tree: two features (catalog, sales), the shell, a shared folder and the root files.
const tree = (extra: Record<string, string> = {}): Record<string, string> => ({
  "App.tsx": 'import { Shell } from "./shell/Shell";',
  "lib/api.ts": 'import type { components } from "@/generated/schema";',
  "generated/schema.d.ts": "export type components = unknown;",
  "components/Banner.tsx": 'import { t } from "../i18n";',
  "i18n/index.ts": "export const t = 1;",
  "shell/Shell.tsx":
    'import { Catalog } from "../catalog/Catalog";\nimport { Sales } from "@/sales/Sales";',
  "catalog/Catalog.tsx":
    'import { Banner } from "@/components/Banner";\nimport { x } from "./helpers/x";',
  "catalog/helpers/x.ts": 'import { api } from "../../lib/api";',
  "sales/Sales.tsx": "export const Sales = 1;",
  ...extra,
});

const none: AllowedEdges = {};
const UP = "../";
const kinds = (sources: Record<string, string>, allowed: AllowedEdges = none) =>
  evaluate(sources, allowed).violations.map((v) => `${v.kind}:${v.file}`);

describe("RT-1713 import boundaries: accepted imports", () => {
  it("accepts shared folders, the generated client, own internals and the app wiring", () => {
    expect(evaluate(tree(), none)).toEqual({ violations: [], stale: [] });
  });

  it("accepts a feature importing another along a baselined edge", () => {
    const sources = tree({ "catalog/Link.tsx": 'import { Sales } from "../sales/Sales";' });
    expect(evaluate(sources, { catalog: ["sales"] })).toEqual({ violations: [], stale: [] });
  });

  it("accepts package names, type-only imports of shared code and a css import of a shared folder", () => {
    const sources = tree({
      "catalog/Page.tsx":
        'import { useQuery } from "@tanstack/react-query";\nimport type { Props } from "@/components/Banner";\nimport "../components/banner.css";',
    });
    expect(kinds(sources)).toEqual([]);
  });
});

describe("RT-1713 import boundaries: rejected imports", () => {
  it("rejects a feature importing another feature's internals by a relative path", () => {
    const sources = tree({ "catalog/Bad.tsx": 'import { Sales } from "../sales/Sales";' });
    expect(kinds(sources)).toEqual(["unlisted-edge:catalog/Bad.tsx"]);
  });

  it("rejects the same import through the @/ alias, a dynamic import and a re-export", () => {
    const sources = tree({
      "catalog/A.tsx": 'import { Sales } from "@/sales/Sales";',
      "catalog/B.tsx": 'export const lazy = () => import("../sales/Sales");',
      "catalog/C.tsx": 'export { Sales } from "../sales/Sales";',
      "catalog/D.tsx": 'import type { Sales } from "../sales/Sales";',
    });
    expect(kinds(sources)).toEqual([
      "unlisted-edge:catalog/A.tsx",
      "unlisted-edge:catalog/B.tsx",
      "unlisted-edge:catalog/C.tsx",
      "unlisted-edge:catalog/D.tsx",
    ]);
  });

  it("rejects a new edge even when the importer has other baselined edges", () => {
    const sources = tree({ "catalog/Bad.tsx": 'import { Sales } from "../sales/Sales";' });
    expect(kinds(sources, { catalog: ["brands"], sales: ["catalog"] })).toEqual([
      "unlisted-edge:catalog/Bad.tsx",
    ]);
  });

  it("rejects a shared folder importing a feature or the shell", () => {
    const sources = tree({
      "components/Bad.tsx": 'import { Catalog } from "../catalog/Catalog";',
      "lib/Bad.ts": 'import { Shell } from "@/shell/Shell";',
    });
    expect(kinds(sources)).toEqual([
      "unlisted-edge:components/Bad.tsx",
      "unlisted-edge:lib/Bad.ts",
    ]);
    const [first] = evaluate(sources, none).violations;
    expect(first && describeViolation(first)).toMatch(/shared "components" folder may not depend/);
  });

  it("rejects imports that leave src/", () => {
    const sources = tree({
      "catalog/Out.tsx": 'import { x } from "../../tests/unit/fixtures";',
      "lib/Out.ts": 'import { y } from "@/../scripts/code-health/compare.ts";',
    });
    expect(kinds(sources)).toEqual(["outside-src:catalog/Out.tsx", "outside-src:lib/Out.ts"]);
  });

  it("rejects another product's code by path and by workspace package", () => {
    const sources = tree({
      // Built at run time so the layer-1 boundary scan does not read it as a real cross-product import.
      "catalog/Pos.tsx": `import { x } from "${UP}${UP}${UP}pos/src/main/ipc";`,
      "catalog/Dp2.tsx": 'import { y } from "@data-pulse-2/contracts";',
      "catalog/Dp2Sub.tsx": 'import { z } from "@data-pulse-2/shared/money";',
      "catalog/PosPkg.tsx": 'import { w } from "pos-pulse/renderer";',
    });
    expect(kinds(sources)).toEqual([
      "foreign-package:catalog/Dp2.tsx",
      "foreign-package:catalog/Dp2Sub.tsx",
      "outside-src:catalog/Pos.tsx",
      "foreign-package:catalog/PosPkg.tsx",
    ]);
  });

  it("does not mistake a similarly named package for another product", () => {
    const sources = tree({ "catalog/Ok.tsx": 'import { x } from "pos-pulse-ui-kit";' });
    expect(kinds(sources)).toEqual([]);
  });

  it("treats a new top-level folder as a feature from its first commit", () => {
    const sources = tree({
      "newthing/Page.tsx": 'import { Sales } from "../sales/Sales";',
    });
    expect(kinds(sources)).toEqual(["unlisted-edge:newthing/Page.tsx"]);
  });
});

describe("RT-1713 import boundaries: stale entries and baseline validation", () => {
  it("reports a baseline edge that no import uses any more", () => {
    expect(evaluate(tree(), { catalog: ["sales"] }).stale).toEqual(["catalog -> sales"]);
  });

  it("lists the specifiers of static, dynamic and re-export forms", () => {
    expect(
      importSpecifiers('import a from "./a";\nexport * from "./b";\nconst c = import("./c");'),
    ).toEqual(["./a", "./b", "./c"]);
  });

  it("rejects a malformed or unsorted baseline and edges the rules make meaningless", () => {
    expect(() => parseBaseline([])).toThrow(BaselineError);
    expect(() => parseBaseline({ allowedEdges: [] })).toThrow(/allowedEdges must be an object/);
    expect(() => parseBaseline({ allowedEdges: {}, extra: 1 })).toThrow(/unknown keys: extra/);
    expect(() => parseBaseline({ allowedEdges: { a: "b" } })).toThrow(/array of folder names/);
    expect(() => parseBaseline({ allowedEdges: { a: ["b", "b"] } })).toThrow(/duplicate/);
    expect(() => parseBaseline({ allowedEdges: { a: ["c", "b"] } })).toThrow(/sorted/);
    expect(() => parseBaseline({ allowedEdges: { a: ["a"] } })).toThrow(/lists itself/);
    expect(() => parseBaseline({ allowedEdges: { a: ["lib"] } })).toThrow(/foundation is always/);
    expect(() => parseBaseline({ allowedEdges: { shell: ["a"] } })).toThrow(
      /may import any folder/,
    );
  });
});

describe("RT-1713 import boundaries: the real src/ tree", () => {
  it("passes with the committed baseline and leaves no stale entry", () => {
    const src = path.join(process.cwd(), "src");
    const sources: Record<string, string> = {};
    const walk = (dir: string, prefix: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
        if (entry.isDirectory()) walk(path.join(dir, entry.name), rel);
        else if (/\.(ts|tsx)$/.test(entry.name))
          sources[rel] = readFileSync(path.join(dir, entry.name), "utf8");
      }
    };
    walk(src, "");
    const baseline = parseBaseline(
      JSON.parse(readFileSync("scripts/import-boundaries/baseline.json", "utf8")),
    );
    const { violations, stale } = evaluate(sources, baseline);
    expect(violations.map(describeViolation)).toEqual([]);
    expect(stale).toEqual([]);
  });
});
