import { ClassicMoved } from "@/shell/ClassicMoved";
import { saleRoutes } from "@/shell/saleRoutes";
import { render, screen } from "@testing-library/react";
import {
  Route,
  RouterProvider,
  createMemoryRouter,
  createRoutesFromElements,
  useLocation,
} from "react-router";
import { describe, expect, test } from "vitest";

/** RT-1750: retired classic addresses land on their VNext page, keeping the query and hash. */
function Where() {
  const { pathname, search, hash } = useLocation();
  return <output>{`${pathname}${search}${hash}`}</output>;
}

const productAt = (p: { productId?: string }) =>
  `/next/products/product/${encodeURIComponent(p.productId ?? "")}`;

function landAt(entry: string): string {
  const router = createMemoryRouter(
    [
      { path: "/reports", element: <ClassicMoved to="/next/insights" /> },
      { path: "/catalog/products/:productId", element: <ClassicMoved to={productAt} /> },
      {
        path: "/catalog/products/:productId/edit",
        element: <ClassicMoved to={productAt} add={{ panel: "edit" }} />,
      },
      { path: "*", element: <Where /> },
    ],
    { initialEntries: [entry] },
  );
  render(<RouterProvider router={router} />);
  return screen.getByRole("status").textContent ?? "";
}

describe("ClassicMoved", () => {
  test("a fixed target keeps the query and the hash", () => {
    expect(landAt("/reports?from=2026-12-01#top")).toBe("/next/insights?from=2026-12-01#top");
  });

  test("a param target maps the id", () => {
    expect(landAt("/catalog/products/p-1")).toBe("/next/products/product/p-1");
  });

  test("added values merge into the existing query", () => {
    expect(landAt("/catalog/products/p-1/edit?store=s1#x")).toBe(
      "/next/products/product/p-1?store=s1&panel=edit#x",
    );
  });
});

describe("registered report addresses", () => {
  test("RT-1835: /lost-demand opens VNext Insights › Lost demand with its query", () => {
    const router = createMemoryRouter(
      createRoutesFromElements(
        <Route path="/">
          {saleRoutes}
          <Route path="*" element={<Where />} />
        </Route>,
      ),
      { initialEntries: ["/lost-demand?from=2026-12-01&to=2026-12-07"] },
    );
    render(<RouterProvider router={router} />);
    expect(screen.getByRole("status").textContent).toBe(
      "/next/insights/lost-demand?from=2026-12-01&to=2026-12-07",
    );
  });

  test("RT-1838: /cashier-exceptions opens VNext Insights › Cashier exceptions with its query", () => {
    const router = createMemoryRouter(
      createRoutesFromElements(
        <Route path="/">
          {saleRoutes}
          <Route path="*" element={<Where />} />
        </Route>,
      ),
      { initialEntries: ["/cashier-exceptions?from=2026-12-01&to=2026-12-07"] },
    );
    render(<RouterProvider router={router} />);
    expect(screen.getByRole("status").textContent).toBe(
      "/next/insights/cashier-exceptions?from=2026-12-01&to=2026-12-07",
    );
  });

  test("RTV-144: /cash-differences opens VNext Insights › Cash differences with its query", () => {
    const router = createMemoryRouter(
      createRoutesFromElements(
        <Route path="/">
          {saleRoutes}
          <Route path="*" element={<Where />} />
        </Route>,
      ),
      { initialEntries: ["/cash-differences?from=2026-12-01&to=2026-12-07"] },
    );
    render(<RouterProvider router={router} />);
    expect(screen.getByRole("status").textContent).toBe(
      "/next/insights/cash-differences?from=2026-12-01&to=2026-12-07",
    );
  });
});
