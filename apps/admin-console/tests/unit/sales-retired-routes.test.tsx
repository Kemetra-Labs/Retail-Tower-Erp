import { offerRoutes } from "@/shell/offerRoutes";
import { payerRoutes } from "@/shell/payerRoutes";

import { voucherRoutes } from "@/shell/voucherRoutes";
import { render, screen } from "@testing-library/react";
import {
  Route,
  RouterProvider,
  createMemoryRouter,
  createRoutesFromElements,
  useLocation,
} from "react-router";
import { describe, expect, test } from "vitest";

/** RT-1750: the real Sales route families send the retired classic lists to VNext Sales. */
function Where() {
  const { pathname, search, hash } = useLocation();
  return <output>{`${pathname}${search}${hash}`}</output>;
}

function landAt(entry: string): string {
  const router = createMemoryRouter(
    createRoutesFromElements(
      <Route path="/">
        {offerRoutes}
        {payerRoutes}
        {voucherRoutes}
        <Route path="next/*" element={<Where />} />
      </Route>,
    ),
    { initialEntries: [entry] },
  );
  render(<RouterProvider router={router} />);
  return screen.getByRole("status").textContent ?? "";
}

describe("retired Sales lists (RT-1750)", () => {
  test.each([
    ["/vouchers", "/next/sales/vouchers"],
    ["/payer-accounts", "/next/sales/payers"],
    ["/offers?state=active", "/next/sales/offers?state=active"],
  ])("%s lands on %s", (from, to) => {
    expect(landAt(from)).toBe(to);
  });
});
