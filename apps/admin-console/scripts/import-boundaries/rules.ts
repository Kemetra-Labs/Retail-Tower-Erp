// RT-1713: import boundaries between the Admin-Console feature folders under src/.
//
// Pure rules, no I/O, so tests/unit/import-boundaries.test.ts can run them on fixtures. The CLI is
// check.ts; `pnpm lint` runs it. Biome 1.9.4 cannot express this (its noRestrictedImports matches
// exact module names only; glob patterns came with Biome 2.2), and a Biome upgrade is out of scope.
//
// The model, taken from the import graph on main (RT-1713):
//   - A "feature" is any top-level folder of src/ that is not one of the layers below. A new folder
//     is a feature by default, so it is checked from its first commit.
//   - FOUNDATION folders are shared by everything and always importable. They must not import a
//     feature or the shell back (that would invert the dependency).
//   - COMPOSITION is the app wiring: src/shell and the root files (App.tsx, main.tsx). It may
//     import any folder, because routing has to reach every feature.
//   - A feature may import another folder only along an edge listed in baseline.json. The list is
//     the current graph, so it may only shrink: a new edge or a stale entry fails the check.
//   - src/ imports nothing outside src/ and no other product's workspace package.

import { posix } from "node:path";
import ts from "typescript";

/** Pseudo folder name for the files that sit directly in src/. */
const ROOT = "(root)";

/** Shared by every folder; importable from anywhere, and never allowed to import upward. */
const FOUNDATION: readonly string[] = [
  "components",
  "context",
  "generated",
  "i18n",
  "lib",
  "styles",
  "theme",
];

/** App wiring that may import any folder (the baseline lists no edge from these). */
const COMPOSITION: readonly string[] = ["shell", ROOT];

/** Workspace packages of the other products. The Console reaches them only through the contract. */
const FOREIGN_PACKAGES: readonly string[] = ["@data-pulse-2/", "pos-pulse"];

type ViolationKind = "outside-src" | "foreign-package" | "unlisted-edge";

export interface Violation {
  readonly kind: ViolationKind;
  readonly file: string;
  readonly specifier: string;
  readonly from: string;
  readonly to?: string;
}

/** Allowed edges: importing folder -> the folders it may import (sorted, no duplicates). */
export type AllowedEdges = Readonly<Record<string, readonly string[]>>;

export interface Evaluation {
  readonly violations: Violation[];
  /** Baseline entries ("from -> to") that no import uses any more; they must be removed. */
  readonly stale: string[];
}

export class BaselineError extends Error {}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseTargets(from: string, value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((t) => typeof t === "string")) {
    throw new BaselineError(`allowedEdges.${from} must be an array of folder names`);
  }
  const targets = value as string[];
  if (COMPOSITION.includes(from)) {
    throw new BaselineError(`allowedEdges.${from}: the app wiring may import any folder`);
  }
  for (const to of targets) {
    if (to === from) throw new BaselineError(`allowedEdges.${from} lists itself`);
    if (FOUNDATION.includes(to)) {
      throw new BaselineError(`allowedEdges.${from} lists ${to}: foundation is always allowed`);
    }
  }
  if (new Set(targets).size !== targets.length) {
    throw new BaselineError(`allowedEdges.${from} has a duplicate entry`);
  }
  if (targets.some((t, i) => i > 0 && (targets[i - 1] ?? "") > t)) {
    throw new BaselineError(`allowedEdges.${from} must be sorted`);
  }
  return targets;
}

/** Validates the parsed baseline JSON and returns its allowed edges. */
export function parseBaseline(value: unknown): AllowedEdges {
  if (!isPlainObject(value)) throw new BaselineError("baseline must be a JSON object");
  const unknown = Object.keys(value).filter((k) => k !== "$comment" && k !== "allowedEdges");
  if (unknown.length > 0)
    throw new BaselineError(`baseline has unknown keys: ${unknown.join(", ")}`);
  const edges = value.allowedEdges;
  if (!isPlainObject(edges)) throw new BaselineError("baseline.allowedEdges must be an object");
  const out: Record<string, string[]> = {};
  for (const [from, targets] of Object.entries(edges)) out[from] = parseTargets(from, targets);
  return out;
}

/** The module specifiers of a source file: static and dynamic imports, `export ... from`, require. */
export function importSpecifiers(source: string): string[] {
  return ts.preProcessFile(source, true, true).importedFiles.map((i) => i.fileName);
}

function isForeignPackage(specifier: string): boolean {
  return FOREIGN_PACKAGES.some((p) =>
    p.endsWith("/") ? specifier.startsWith(p) : specifier === p || specifier.startsWith(`${p}/`),
  );
}

/** The src-relative path a relative or `@/` specifier points to; undefined for a package name. */
function resolveInternal(file: string, specifier: string): string | undefined {
  if (specifier.startsWith("@/")) return posix.normalize(specifier.slice(2));
  if (specifier.startsWith(".")) return posix.normalize(posix.join(posix.dirname(file), specifier));
  return undefined;
}

function folderOf(path: string, folders: ReadonlySet<string>): string {
  const first = path.split("/")[0] ?? "";
  return folders.has(first) ? first : ROOT;
}

function leavesSrc(resolved: string): boolean {
  return resolved === ".." || resolved.startsWith("../");
}

function classify(
  file: string,
  specifier: string,
  folders: ReadonlySet<string>,
  allowed: AllowedEdges,
  used: Set<string>,
): Violation | undefined {
  const from = folderOf(file, folders);
  const base = { file, specifier, from };
  const resolved = resolveInternal(file, specifier);
  if (resolved === undefined) {
    return isForeignPackage(specifier) ? { ...base, kind: "foreign-package" } : undefined;
  }
  if (leavesSrc(resolved)) return { ...base, kind: "outside-src" };
  const to = folderOf(resolved, folders);
  if (to === from || FOUNDATION.includes(to) || COMPOSITION.includes(from)) return undefined;
  if (allowed[from]?.includes(to)) {
    used.add(`${from} -> ${to}`);
    return undefined;
  }
  return { ...base, to, kind: "unlisted-edge" };
}

/**
 * Checks every file of src/. `sources` maps a src-relative posix path (catalog/useCatalog.ts) to its
 * text. Files are visited in path order so the report is stable.
 */
export function evaluate(
  sources: Readonly<Record<string, string>>,
  allowed: AllowedEdges,
): Evaluation {
  const paths = Object.keys(sources).sort();
  const folders = new Set(paths.filter((p) => p.includes("/")).map((p) => p.split("/")[0] ?? ""));
  const used = new Set<string>();
  const violations: Violation[] = [];
  for (const file of paths) {
    for (const specifier of importSpecifiers(sources[file] ?? "")) {
      const violation = classify(file, specifier, folders, allowed, used);
      if (violation) violations.push(violation);
    }
  }
  const listed = Object.entries(allowed).flatMap(([from, tos]) =>
    tos.map((to) => `${from} -> ${to}`),
  );
  return { violations, stale: listed.filter((edge) => !used.has(edge)) };
}

/** One human-readable line per violation, with the reason and the way out. */
export function describe(v: Violation): string {
  const where = `src/${v.file} imports "${v.specifier}"`;
  if (v.kind === "outside-src") return `${where}: src/ may not import outside src/.`;
  if (v.kind === "foreign-package") {
    return `${where}: the Console reaches another product only through the generated contract client.`;
  }
  const edge = `${v.from} -> ${v.to}`;
  if (FOUNDATION.includes(v.from)) {
    return `${where}: the shared "${v.from}" folder may not depend on "${v.to}" (${edge} is not in the baseline).`;
  }
  return `${where}: ${edge} is not an allowed feature dependency. Use a shared folder, or move the shared code there.`;
}
