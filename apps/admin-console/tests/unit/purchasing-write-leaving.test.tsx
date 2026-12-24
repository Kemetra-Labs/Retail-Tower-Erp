import { createQueryClient } from "@/lib/query";
import { ANSWER_LIMIT_MS, usePurchasingWrite } from "@/lib/usePurchasing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, test } from "vitest";

/** RTV-46: the key of a write that may be recorded lives only in this tab, so leaving asks first. */

function leavingAsks(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

function write(answerLimitMs?: number) {
  const client = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const lost = () => Promise.reject(new Error("offline"));
  return renderHook(() => usePurchasingWrite("tenant", lost, "slot", answerLimitMs), { wrapper });
}

test("leaving asks while a locked form's write is unclear, and no longer once it is given up", async () => {
  const { result } = write(ANSWER_LIMIT_MS);
  expect(leavingAsks()).toBe(false);
  await act(async () => void (await result.current.submit({ a: 1 })));
  expect(result.current.unclear).toEqual({ a: 1 });
  expect(leavingAsks()).toBe(true);
  act(() => result.current.forget());
  expect(leavingAsks()).toBe(false);
});

test("a form that can still be changed does not hold the tab", async () => {
  const { result } = write();
  await act(async () => void (await result.current.submit({ a: 1 })));
  expect(leavingAsks()).toBe(false);
});
