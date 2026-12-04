// RT-1713: import-boundary check for apps/admin-console/src (rules in rules.ts, baseline in
// baseline.json). `pnpm lint` runs it after Biome, so the existing Lint step enforces it.
//
// Usage: node scripts/import-boundaries/check.ts [--update]   (node strips the types; no build step)
// Exit codes: 0 pass, 1 a violation or a stale baseline entry, 2 the baseline or a file failed.
// --update only removes stale baseline entries. It never adds one: a new allowed edge is a hand
// edit of baseline.json in the PR, with owner approval.

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { BaselineError, describe, evaluate, parseBaseline } from "./rules.ts";
import type { AllowedEdges } from "./rules.ts";

const root = path.resolve(import.meta.dirname, "..", "..");
const srcDir = path.join(root, "src");
const baselineFile = path.join(import.meta.dirname, "baseline.json");
const COMMENT =
  "RT-1713 import boundaries. Each key may import the listed folders. Entries may only be removed.";

function listSources(dir: string, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      Object.assign(out, listSources(path.join(dir, entry.name), relative));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out[relative] = readFileSync(path.join(dir, entry.name), "utf8");
    }
  }
  return out;
}

function readBaseline(): AllowedEdges {
  try {
    return parseBaseline(JSON.parse(readFileSync(baselineFile, "utf8")));
  } catch (err) {
    if (err instanceof BaselineError) throw err;
    throw new BaselineError(`cannot read ${baselineFile}: ${(err as Error).message}`);
  }
}

function withoutStale(allowed: AllowedEdges, stale: readonly string[]): AllowedEdges {
  const out: Record<string, string[]> = {};
  for (const [from, tos] of Object.entries(allowed)) {
    const kept = tos.filter((to) => !stale.includes(`${from} -> ${to}`));
    if (kept.length > 0) out[from] = kept;
  }
  return out;
}

function main(args: readonly string[]): number {
  const allowed = readBaseline();
  const { violations, stale } = evaluate(listSources(srcDir), allowed);
  for (const v of violations) console.error(`import-boundaries: FAIL ${describe(v)}`);
  if (violations.length > 0) {
    console.error(
      "import-boundaries: fix the import. A new allowed edge is a hand edit of " +
        "scripts/import-boundaries/baseline.json with owner approval; --update never adds one.",
    );
    return 1;
  }
  if (stale.length > 0 && args.includes("--update")) {
    const body = { $comment: COMMENT, allowedEdges: withoutStale(allowed, stale) };
    writeFileSync(baselineFile, `${JSON.stringify(body, null, 2)}\n`);
    console.log(`import-boundaries: removed ${stale.length} stale baseline entries.`);
    return 0;
  }
  for (const edge of stale) {
    console.error(`import-boundaries: FAIL baseline entry "${edge}" is no longer used.`);
  }
  if (stale.length > 0) {
    console.error("import-boundaries: run `node scripts/import-boundaries/check.ts --update`.");
    return 1;
  }
  console.log("import-boundaries: OK, every import follows the allowed folder dependencies.");
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  console.error(`import-boundaries: ${(err as Error).message}`);
  process.exitCode = 2;
}
