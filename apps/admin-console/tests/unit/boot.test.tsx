import { type BootDeps, boot } from "@/boot";
import type { Locale } from "@/i18n/locale";
import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { readSource } from "./source-scan";

/**
 * RT-1774 (PERF-AC-02): the first render no longer waits for the catalog and
 * the App chunk one after the other. Both fetches start in the same tick; the
 * render waits for both; either failure shows BootFailed (RT-962).
 */

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
} {
  let resolve: (v: T) => void = () => undefined;
  let reject: (e: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function harness(painted: Locale) {
  const catalog = deferred<void>();
  const app = deferred<ComponentType>();
  const rendered: ReactNode[] = [];
  const deps = {
    painted,
    loadCatalog: vi.fn((_: Locale) => catalog.promise),
    loadApp: vi.fn(() => app.promise),
    prefetchWhenIdle: vi.fn((_: Locale) => undefined),
    render: vi.fn((node: ReactNode) => {
      rendered.push(node);
      render(node as React.JSX.Element);
    }),
    reload: vi.fn(),
  } satisfies BootDeps;
  return { deps, catalog, app, rendered };
}

const TestApp = (): React.JSX.Element => <h1>Console up</h1>;

describe("parallel boot (RT-1774)", () => {
  test("the catalog fetch and the App import start together, before either resolves", () => {
    const { deps } = harness("ar");
    void boot(deps);
    expect(deps.loadCatalog).toHaveBeenCalledWith("ar");
    expect(deps.loadApp).toHaveBeenCalledTimes(1);
    expect(deps.render).not.toHaveBeenCalled();
  });

  test("renders only once both are in, then prefetches the other locale", async () => {
    const { deps, catalog, app } = harness("ar");
    const done = boot(deps);
    app.resolve(TestApp);
    await Promise.resolve();
    expect(deps.render).not.toHaveBeenCalled();
    catalog.resolve();
    await done;
    expect(screen.getByRole("heading", { name: "Console up" })).toBeTruthy();
    expect(deps.prefetchWhenIdle).toHaveBeenCalledWith("en");
  });

  test("an English paint prefetches Arabic", async () => {
    const { deps, catalog, app } = harness("en");
    const done = boot(deps);
    catalog.resolve();
    app.resolve(TestApp);
    await done;
    expect(deps.prefetchWhenIdle).toHaveBeenCalledWith("ar");
  });

  test("a failed catalog shows BootFailed in the painted language, even if the App arrives later", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { deps, catalog, app } = harness("ar");
    const done = boot(deps);
    const failure = new Error("offline");
    catalog.reject(failure);
    await done;
    expect(logged).toHaveBeenCalledWith("[boot] first render failed", failure);
    app.resolve(TestApp);
    await Promise.resolve();
    expect(deps.render).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "إعادة المحاولة" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Console up" })).toBeNull();
    expect(deps.prefetchWhenIdle).not.toHaveBeenCalled();
    screen.getByRole("button", { name: "إعادة المحاولة" }).click();
    expect(deps.reload).toHaveBeenCalledTimes(1);
  });

  test("a failed App chunk shows BootFailed too", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { deps, catalog, app } = harness("en");
    const done = boot(deps);
    app.reject(new Error("chunk failed"));
    catalog.resolve();
    await done;
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  test("a render that throws ends at BootFailed, not an unhandled rejection", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { deps, catalog, app } = harness("en");
    deps.render.mockImplementationOnce(() => {
      throw new Error("render broke");
    });
    const done = boot(deps);
    catalog.resolve();
    app.resolve(TestApp);
    await expect(done).resolves.toBeUndefined();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  test("a prefetch that cannot be scheduled leaves the Console up", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { deps, catalog, app } = harness("ar");
    deps.prefetchWhenIdle.mockImplementationOnce(() => {
      throw new Error("no scheduler");
    });
    const done = boot(deps);
    catalog.resolve();
    app.resolve(TestApp);
    await expect(done).resolves.toBeUndefined();
    expect(screen.getByRole("heading", { name: "Console up" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "إعادة المحاولة" })).toBeNull();
    expect(logged).toHaveBeenCalledWith(
      "[boot] other-locale prefetch not scheduled",
      expect.any(Error),
    );
  });

  test("main.tsx imports the App with import(), not statically", () => {
    const src = readSource("src/main.tsx");
    expect(src).toContain('import("./App")');
    expect(src).not.toMatch(/^import\s+\{[^}]*\bApp\b[^}]*\}\s+from\s+"\.\/App";?$/m);
  });
});
