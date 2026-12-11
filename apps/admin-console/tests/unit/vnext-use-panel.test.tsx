import { usePanel } from "@/next/panel/usePanel";
import { act, cleanup, render, screen } from "@testing-library/react";
import { Outlet, RouterProvider, createMemoryRouter, useLocation } from "react-router";
import { afterEach, describe, expect, test } from "vitest";

/**
 * RT-1799 (N5b) `usePanel.open`: it answers whether it opened, moves nothing once the page is gone
 * (as `close`), and `replace` hands one panel's entry to the next (a done step's next action).
 */

let api: ReturnType<typeof usePanel> | null = null;

function Page() {
  api = usePanel({});
  return <output data-testid="panel">{api.panel ?? ""}</output>;
}

function Where() {
  const loc = useLocation();
  return <output data-testid="where">{`${loc.pathname}${loc.search}`}</output>;
}

function mount() {
  const router = createMemoryRouter(
    [
      {
        element: (
          <>
            <Outlet />
            <Where />
          </>
        ),
        children: [
          { path: "/page", element: <Page /> },
          { path: "/other", element: <p>other</p> },
        ],
      },
    ],
    { initialEntries: ["/page"] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

const where = () => screen.getByTestId("where").textContent;

afterEach(() => {
  cleanup();
  api = null;
});

describe("usePanel.open", () => {
  test("opens with its own entry and answers true", async () => {
    const router = mount();
    let opened = false;
    await act(async () => {
      opened = api?.open("a") ?? false;
    });
    expect(opened).toBe(true);
    expect(where()).toBe("/page?panel=a");
    await act(async () => {
      await router.navigate(-1);
    });
    expect(where()).toBe("/page");
  });

  test("after the page is left, a late open moves nothing and answers false", async () => {
    const router = mount();
    const late = api;
    await act(async () => {
      await router.navigate("/other");
    });
    let opened = true;
    await act(async () => {
      opened = late?.open("a") ?? true;
    });
    expect(opened).toBe(false);
    expect(where()).toBe("/other");
  });

  test("replace swaps the open panel's entry: one Back still leaves the panel", async () => {
    const router = mount();
    await act(async () => {
      api?.open("a");
    });
    await act(async () => {
      api?.open("b", { replace: true });
    });
    expect(where()).toBe("/page?panel=b");
    await act(async () => {
      await router.navigate(-1);
    });
    expect(where()).toBe("/page");
  });
});
