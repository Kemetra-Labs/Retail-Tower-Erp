// RT-337: pinned Admin Console release artifact.
//
// The monorepo's root `.github/workflows/release-admin-console.yml` (RT-871, RT-878)
// executes this file with Node 22 type stripping after `pnpm build`. It refuses a build that would break same-origin
// hosting (RT-315), checks the `dist/` layout, and writes `dist/version.json`.
// Packaging (tar + SHA-256) and publishing stay in the workflow. Kept at the
// repo root next to openapi-ts.config.ts, so no extra scripts directory.

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnv } from "vite";

/** Short-SHA length used in dry-run artifact names. */
export const SHORT_SHA_LENGTH = 12;

/** Shape of the publicly served `/version.json`. Never add secrets or hostnames. */
export interface VersionInfo {
  app: "retail-tower-console";
  sha: string;
  builtAt: string;
  backendContractPin: string;
  /**
   * RT-1727: present (and true) only in a VNext preview build, which is for the lab only. A normal
   * build's version.json is unchanged.
   */
  vnextPreview?: true;
}

const FULL_SHA = /^[0-9a-f]{40}$/;
const CONTRACT_PIN = /^[0-9a-f]{7,40}$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

function requireFullSha(sha: string): string {
  if (!FULL_SHA.test(sha)) {
    throw new Error(`sha must be a 40-character lowercase hex commit id, got "${sha}"`);
  }
  return sha;
}

export function buildVersionInfo(input: {
  sha: string;
  builtAt: string;
  backendContractPin: string;
  vnextPreview?: boolean;
}): VersionInfo {
  if (!ISO_UTC.test(input.builtAt)) {
    throw new Error(`builtAt must be an ISO-8601 UTC timestamp, got "${input.builtAt}"`);
  }
  if (!CONTRACT_PIN.test(input.backendContractPin)) {
    throw new Error(
      `backend contract pin must be a hex commit id, got "${input.backendContractPin}"`,
    );
  }
  return {
    app: "retail-tower-console",
    sha: requireFullSha(input.sha),
    builtAt: input.builtAt,
    backendContractPin: input.backendContractPin,
    ...(input.vnextPreview ? { vnextPreview: true as const } : {}),
  };
}

const RELEASE_TAG = /^admin-console\/v(\d+\.\d+\.\d+)$/;

/**
 * Archive name. A release archive is named after the `admin-console/vX.Y.Z` tag it is
 * published under (RT-717); a dry-run has no tag and uses the short SHA.
 */
export function artifactName(input: { tag?: string; sha: string }): string {
  const sha = requireFullSha(input.sha);
  if (input.tag === undefined || input.tag === "") {
    return `admin-console-dist-${sha.slice(0, SHORT_SHA_LENGTH)}.tar.gz`;
  }
  const match = RELEASE_TAG.exec(input.tag);
  if (!match) {
    throw new Error(`release tag must be admin-console/vX.Y.Z, got "${input.tag}"`);
  }
  return `admin-console-v${match[1]}.tar.gz`;
}

function isForbidden(file: string): boolean {
  const base = file.slice(file.lastIndexOf("/") + 1);
  return file.endsWith(".map") || base.startsWith(".env");
}

/** Problems with a built `dist/`, given its files as POSIX paths relative to `dist/`. */
export function checkDistLayout(files: readonly string[]): string[] {
  const problems: string[] = [];
  if (!files.includes("index.html")) problems.push("dist/index.html is missing");
  if (!files.some((f) => f.startsWith("assets/"))) problems.push("dist/assets/ contains no files");
  if (files.includes("version.json")) {
    problems.push("dist/version.json already exists; it must be written by the release step only");
  }
  for (const file of files) {
    if (isForbidden(file)) problems.push(`forbidden file in artifact: ${file}`);
  }
  return problems;
}

/**
 * Vite inlines `VITE_API_BASE_URL` into the bundle at build time. Any value,
 * even an empty one, would replace the same-origin default in
 * src/generated/client.ts, so a release build must not set it.
 */
export function sameOriginProblems(env: Readonly<Record<string, string | undefined>>): string[] {
  return env.VITE_API_BASE_URL === undefined
    ? []
    : ["VITE_API_BASE_URL must not be set for a release build (same-origin hosting, RT-315)"];
}

/**
 * RT-1727: the release workflow decides whether a build has the VNext preview on (`on` or `off`,
 * from the tag annotation or a dry-run input) and the build's own `VITE_VNEXT_PREVIEW` must agree.
 * A committed `.env*` file that turns the preview on, or any other value, is refused.
 */
export function previewProblems(
  env: Readonly<Record<string, string | undefined>>,
  expected: string | undefined,
): string[] {
  const want = expected ?? "off";
  if (want !== "on" && want !== "off") {
    return [`RELEASE_VNEXT_PREVIEW must be "on" or "off", got "${want}"`];
  }
  const value = env.VITE_VNEXT_PREVIEW;
  if (want === "on") {
    return value === "on"
      ? []
      : [`a VNext preview build needs VITE_VNEXT_PREVIEW=on, got "${value}"`];
  }
  return value === undefined
    ? []
    : [`VITE_VNEXT_PREVIEW must not be set for a normal release build, got "${value}"`];
}

/**
 * RT-1727: the proof of what was built. `vnextPreviewGate` (vite.config.ts) stubs
 * `shell/NextArea` out of a preview-off build, so only a preview-on build emits a
 * `assets/NextArea-<hash>.js` chunk.
 */
const NEXT_AREA_CHUNK = /^assets\/NextArea-[^/]+\.js$/;

/** RT-1727: the built files (POSIX paths under `dist/`) must match the workflow's decision. */
export function bundlePreviewProblems(
  files: readonly string[],
  expected: string | undefined,
): string[] {
  const hasVNext = files.some((f) => NEXT_AREA_CHUNK.test(f));
  if (expected === "on") {
    return hasVNext ? [] : ["the bundle has no NextArea chunk, so it is not a preview build"];
  }
  return hasVNext
    ? ["the bundle has a NextArea chunk, so VNext was built into a normal release"]
    : [];
}

/**
 * The `VITE_*` values `vite build` (mode production) inlines: root `.env`,
 * `.env.local`, `.env.production` and `.env.production.local` plus
 * `process.env`. Checking `process.env` alone would miss a committed env file.
 */
export function releaseBuildEnv(root: string): Record<string, string> {
  return loadEnv("production", root, "VITE_");
}

function listFiles(dir: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[])
    .filter((entry) => statSync(join(dir, entry)).isFile())
    .map((entry) => entry.split(sep).join("/"));
}

function fail(problems: readonly string[]): never {
  for (const problem of problems) console.error(`release-artifact: ${problem}`);
  process.exit(1);
}

async function main(): Promise<void> {
  const repoRoot = dirname(fileURLToPath(import.meta.url));
  const distDir = resolve(repoRoot, "dist");
  if (!existsSync(distDir)) fail(["dist/ not found; run `pnpm build` first"]);

  const buildEnv = releaseBuildEnv(repoRoot);
  const files = listFiles(distDir);
  const problems = [
    ...bundlePreviewProblems(files, process.env.RELEASE_VNEXT_PREVIEW),
    ...sameOriginProblems(buildEnv),
    ...previewProblems(buildEnv, process.env.RELEASE_VNEXT_PREVIEW),
    ...checkDistLayout(files),
  ];
  if (problems.length > 0) fail(problems);

  // Imported here, not at module top, so the pure helpers above stay free of
  // the generator's openapi-typescript dependency.
  const { DATA_PULSE_2_PIN } = await import("./openapi-ts.config.ts");
  const sha =
    process.env.GITHUB_SHA ??
    execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const info = buildVersionInfo({
    sha,
    builtAt: new Date().toISOString(),
    backendContractPin: DATA_PULSE_2_PIN,
    vnextPreview: process.env.RELEASE_VNEXT_PREVIEW === "on",
  });

  writeFileSync(join(distDir, "version.json"), `${JSON.stringify(info, null, 2)}\n`, "utf8");
  console.log(
    `Wrote dist/version.json for ${info.sha} (contract pin ${info.backendContractPin}, VNext preview ${info.vnextPreview ? "on" : "off"})`,
  );

  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `artifact=${artifactName({ tag: process.env.RELEASE_TAG, sha })}\n`,
      "utf8",
    );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
