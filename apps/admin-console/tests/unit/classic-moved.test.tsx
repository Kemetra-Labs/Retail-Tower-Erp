import { ClassicMoved } from "@/shell/ClassicMoved";
import { render, screen } from "@testing-library/react";
import { RouterProvider, createMemoryRouter, useLocation } from "react-router";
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
