import { act, renderHook } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

/** RT-1704: a slower earlier file read never overwrites the latest pick. */
import { useLatestRead } from "@/books-cutover/useLatestRead";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("useLatestRead", () => {
  test("only the latest pick's result is applied", async () => {
    const apply = vi.fn();
    const { result } = renderHook(() => useLatestRead<string>(apply));
    const first = deferred<string>();
    const second = deferred<string>();
    act(() => result.current.read(() => first.promise));
    act(() => result.current.read(() => second.promise));
    await act(async () => second.resolve("second"));
    await act(async () => first.resolve("first"));
    expect(apply.mock.calls).toEqual([
      [undefined, true],
      [undefined, true],
      ["second", false],
    ]);
  });

  test("a failed read is reported and clears on the next pick", async () => {
    const apply = vi.fn();
    const { result } = renderHook(() => useLatestRead<string>(apply));
    const bad = deferred<string>();
    act(() => result.current.read(() => bad.promise));
    await act(async () => bad.reject(new Error("unreadable")));
    expect(result.current.failed).toBe(true);
    // The failed pick stays unsettled: nothing after (undefined, true).
    expect(apply).toHaveBeenLastCalledWith(undefined, true);
    act(() => result.current.read(undefined));
    expect(result.current.failed).toBe(false);
    expect(apply).toHaveBeenLastCalledWith(undefined, false);
  });

  test("a stale failure is ignored", async () => {
    const apply = vi.fn();
    const { result } = renderHook(() => useLatestRead<string>(apply));
    const stale = deferred<string>();
    act(() => result.current.read(() => stale.promise));
    act(() => result.current.read(() => Promise.resolve("fresh")));
    await act(async () => stale.reject(new Error("late")));
    expect(result.current.failed).toBe(false);
    expect(apply).toHaveBeenLastCalledWith("fresh", false);
  });
});
