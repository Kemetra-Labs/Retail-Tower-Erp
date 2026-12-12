import { countRoutes } from "@/shell/countRoutes";
import { redistributionRoutes } from "@/shell/redistributionRoutes";
import { stockDiscrepancyRoutes } from "@/shell/stockDiscrepancyRoutes";
import { render, screen } from "@testing-library/react";
import {
  Route,
  RouterProvider,
  createMemoryRouter,
  createRoutesFromElements,
  useLocation,
} from "react-router";
import { describe, expect, test } from "vitest";

/** RT-1750: the real Stock route families send retired classic addresses to VNext Stock. */
function Where() {
  const { pathname, search, hash } = useLocation();
  return <output>{`${pathname}${search}${hash}`}</output>;
}

function landAt(entry: string): string {
  const router = createMemoryRouter(
    createRoutesFromElements(
      <Route path="/">
        {countRoutes}
        {redistributionRoutes}
        {stockDiscrepancyRoutes}
        <Route path="next/*" element={<Where />} />
      </Route>,
    ),
    { initialEntries: [entry] },
  );
  render(<RouterProvider router={router} />);
  return screen.getByRole("status").textContent ?? "";
}

describe("retired Stock addresses (RT-1750)", () => {
  test.each([
    ["/stock-discrepancies", "/next/stock/diff"],
    ["/stock-discrepancies/s-1?x=1", "/next/stock/diff/s-1?x=1"],
    ["/inventory/redistribution", "/next/stock/redistribution"],
    ["/inventory/redistribution/p-9#top", "/next/stock/redistribution/p-9#top"],
    ["/inventory/stores/s-2/counts", "/next/stock/counts/s-2"],
  ])("%s lands on %s", (from, to) => {
    expect(landAt(from)).toBe(to);
  });
});
