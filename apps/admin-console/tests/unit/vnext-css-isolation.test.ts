import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";

/**
 * RT-1717: bidirectional CSS isolation, the VNext half. The build ships ONE global stylesheet
 * (vite `cssCodeSplit: false`), so the VNext sheet loads on every legacy page. It is safe only if
 * every rule it carries is reachable solely from inside the VNext root or from a `d-` class, and
 * it declares no global name (font family, keyframes, custom property) a legacy page could pick up.
 * The other half (legacy pages render identically with and without it) is the Playwright
 * `vnext-isolation` spec.
 */
const css = readFileSync(resolve(process.cwd(), "src/next/vnext.css"), "utf8");

/** Strip comments, then walk top-level blocks into { prelude, body } (at-rules keep their body). */
interface Block {
  prelude: string;
  body: string;
}
function blocks(source: string): Block[] {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Block[] = [];
  let depth = 0;
  let start = 0;
  let open = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "{") {
      if (depth === 0) open = i;
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        out.push({ prelude: text.slice(start, open).trim(), body: text.slice(open + 1, i) });
        start = i + 1;
      }
    }
  }
  return out;
}

/** Split a selector list at top-level commas only (a comma inside :where(...) stays). */
function splitList(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < list.length; i++) {
    const ch = list[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === "," && depth === 0) {
      parts.push(list.slice(from, i).trim());
      from = i + 1;
    }
  }
  parts.push(list.slice(from).trim());
  return parts.filter(Boolean);
}

/** Every style-rule selector, descending into @media / @supports. */
function selectors(source: string): string[] {
  const found: string[] = [];
  for (const b of blocks(source)) {
    if (b.prelude.startsWith("@media") || b.prelude.startsWith("@supports")) {
      found.push(...selectors(b.body));
    } else if (!b.prelude.startsWith("@")) {
      found.push(...splitList(b.prelude));
    }
  }
  return found;
}

/**
 * A selector is scoped when a legacy element cannot match it: it requires the VNext root attribute
 * or a d- class (outside a :not(), which only excludes). Anything that could match a bare element
 * or the document, such as "body", "input" or "[lang=ar] *", fails.
 */
const SCOPE = /(\[data-ui="?vnext"?\]|\.d-[\w-]+)/;
function scoped(selector: string): boolean {
  const withoutNot = selector.replace(/:not\([^)]*\)/g, "");
  // :is() / :where() match ANY alternative: when the rest of the selector is not scoped, every
  // alternative must be, or ":is(.d-check, input)" would restyle every legacy input.
  const groups = [...withoutNot.matchAll(/:(?:is|where)\(([^)]*)\)/g)].map((m) => m[1] as string);
  const outside = withoutNot.replace(/:(?:is|where)\([^)]*\)/g, "");
  if (SCOPE.test(outside)) return true;
  if (groups.length === 0) return false;
  return groups.every((g) => splitList(g).every((alt) => SCOPE.test(alt)));
}

describe("vnext.css is scoped (it cannot restyle a legacy page)", () => {
  const all = selectors(css);

  test("it has rules at all", () => {
    expect(all.length).toBeGreaterThan(400);
  });

  test("every selector starts at the VNext root or a d- class", () => {
    const loose = all.filter((s) => !scoped(s));
    expect(loose).toEqual([]);
  });

  test("an unscoped alternative inside :is() / :where() is not scoped", () => {
    expect(scoped(":is(.d-check, input)")).toBe(false);
    expect(scoped(":where(.d-a, .d-b) input")).toBe(true);
    expect(scoped(".d-check:is(.on, input)")).toBe(true);
    expect(scoped(":is(.d-a, .d-b)")).toBe(true);
  });

  test("no selector can match the document or a bare element on its own", () => {
    const document = all.filter((sel) => /^(html|body|:root|\*)(\s|$|[.[:#>+~])/.test(sel));
    expect(document).toEqual([]);
  });

  test("custom properties are all --d-* (no token a legacy page could read or override)", () => {
    const names = [...css.matchAll(/(?<![\w-])(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1] as string);
    const foreign = [...new Set(names)].filter(
      (n) => !n.startsWith("--d-") && !n.startsWith("--b-"),
    );
    expect(foreign).toEqual([]);
  });

  test("keyframes and font families carry the VNext name", () => {
    const frames = [...css.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1] as string);
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.filter((n) => !n.startsWith("d-"))).toEqual([]);
    const families = [...css.matchAll(/@font-face\s*\{[^}]*font-family:\s*["']([^"']+)["']/g)].map(
      (m) => m[1] as string,
    );
    expect(families.length).toBe(8);
    expect(families.filter((f) => !f.startsWith("VNext "))).toEqual([]);
  });
});

describe("the legacy global rules that reach into VNext are answered (the other direction)", () => {
  test("checkbox size, caret/accent and <small> are re-set inside the root with higher specificity", () => {
    expect(css).toMatch(/\[data-ui="vnext"\] \.d-check input\[type="checkbox"\]/);
    expect(css).toMatch(/\[data-ui="vnext"\]\s*\{[^}]*accent-color:/);
    expect(css).toMatch(/\[data-ui="vnext"\] small\s*\{/);
    expect(css).toMatch(/\[data-ui="vnext"\] :focus-visible/);
  });
});

describe("today.css (RT-1721) is scoped like vnext.css", () => {
  const today = readFileSync(resolve(process.cwd(), "src/next/today/today.css"), "utf8");
  const own = selectors(today);

  test("every selector starts at the VNext root or a d- class", () => {
    expect(own.length).toBeGreaterThan(20);
    expect(own.filter((s) => !scoped(s))).toEqual([]);
  });

  test("it declares no global custom property, keyframes or font", () => {
    const names = [...today.matchAll(/(?<![\w-])(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1] as string);
    expect([...new Set(names)].filter((n) => !n.startsWith("--d-"))).toEqual([]);
    expect(today).not.toMatch(/@font-face/);
    const frames = [...today.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1] as string);
    expect(frames.filter((n) => !n.startsWith("d-"))).toEqual([]);
  });

  test("font weights stay 400, 600 or 700 and nothing is !important", () => {
    const weights = [...today.matchAll(/font-weight:\s*(\d+)/g)].map((m) => m[1]);
    expect(weights.filter((w) => !["400", "600", "700"].includes(w as string))).toEqual([]);
    expect(today).not.toMatch(/!important/);
  });
});
