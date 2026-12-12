import { erpStatusRoutes } from "@/shell/erpStatusRoutes";
import { productReconciliationRoutes } from "@/shell/productReconciliationRoutes";
import { saleSyncRoutes } from "@/shell/saleSyncRoutes";
import { render, screen } from "@testing-library/react";
import {
  Route,
  RouterProvider,
  createMemoryRouter,
  createRoutesFromElements,
  useLocation,
} from "react-router";
import { describe, expect, test } from "vitest";

/** RT-1750: the real Books route families send the retired classic addresses to VNext Books. */
function Where() {
  const { pathname, search, hash } = useLocation();
  return <output>{`${pathname}${search}${hash}`}</output>;
}

function landAt(entry: string): string {
  const router = createMemoryRouter(
    createRoutesFromElements(
      <Route path="/">
        {erpStatusRoutes}
        {productReconciliationRoutes}
        {saleSyncRoutes}
        <Route path="next/*" element={<Where />} />
      </Route>,
    ),
    { initialEntries: [entry] },
  );
  render(<RouterProvider router={router} />);
  return screen.getByRole("status").textContent ?? "";
}

describe("retired Books addresses (RT-1750)", () => {
  test.each([
    ["/erp-connection/mappings?state=suggested", "/next/books/links?state=suggested"],
    [
      "/product-reconciliation/runs/r-1?class=attribute_drift",
      "/next/books/reconcile/r-1?class=attribute_drift",
    ],
    ["/sales-needing-repair?store=s-1", "/next/books/repair?store=s-1"],
    ["/quarantined-sales?state=written_off#top", "/next/books/refused?state=written_off#top"],
  ])("%s lands on %s", (from, to) => {
    expect(landAt(from)).toBe(to);
  });
});
