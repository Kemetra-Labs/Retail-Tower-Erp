/**
 * Every array a request schema accepts is wrapped in `boundedArray`, so its length is checked before its elements.
 * A new `z.array(...)` in `src` fails here until it is wrapped, or listed below with the reason it is not.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import * as ts from "typescript";

const SRC = join(__dirname, "..", "..", "src");

/** Not request bodies or queries: answers built by the server, and text returned by a model. */
const NOT_REQUESTS = [/\.output\.ts$/, /\.params\.ts$/, /^ai\/language\//, /^ai\/tier0\//, /^common\/bounded-array\.ts$/];

/** A request array with no contract `maxItems` yet; the JSON body limit is what bounds it. */
const NO_CONTRACT_MAXIMUM = ["inventory/tracking-resolution/tracking-resolution.controller.ts"];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

function unbounded(path: string): number[] {
  const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  const lines: number[] = [];
  const visit = (node: ts.Node, wrapped: boolean): void => {
    let inside = wrapped;
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (callee.getText(file) === "boundedArray") inside = true;
      const isArray =
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === "array" &&
        (callee.expression.getText(file) === "z" || node.arguments.length === 0);
      if (isArray) {
        if (!wrapped) lines.push(file.getLineAndCharacterOfPosition(node.end).line + 1);
        // The wrapper covers this array only, not one nested in its elements.
        inside = false;
      }
    }
    ts.forEachChild(node, (child) => visit(child, inside));
  };
  visit(file, false);
  return lines;
}

describe("request arrays", () => {
  it("are all length-checked before their elements", () => {
    const found = sources(SRC).flatMap((path) => {
      const name = relative(SRC, path).split(sep).join("/");
      if (NOT_REQUESTS.some((pattern) => pattern.test(name))) return [];
      const lines = unbounded(path);
      if (NO_CONTRACT_MAXIMUM.includes(name)) return lines.length === 1 ? [] : [`${name}: expected one, found ${lines.length}`];
      return lines.map((line) => `${name}:${line}`);
    });

    expect(found).toEqual([]);
  });
});
