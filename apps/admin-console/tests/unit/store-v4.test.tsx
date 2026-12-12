import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, test, vi } from "vitest";

const listStores = vi.fn();
const readStore = vi.fn();
vi.mock("@/lib/rf2-queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rf2-queries")>();
  return {
    ...actual,
    listStores: (...a: unknown[]) => listStores(...a),
    readStore: (...a: unknown[]) => readStore(...a),
  };
});
vi.mock("react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router")>();
  return { ...actual, useParams: () => ({ storeId: "s1" }) };
});
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: { active_tenant: { id: "t1", name: "Northstar Retail" } },
  }),
}));

import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { StoreDetail } from "@/stores/StoreDetail";
import { storeInitial } from "@/stores/StoreInitials";

function renderWith(ui: ReactNode): void {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The band's facts as «label → figure», read from the served `dl`. */
/**
 * RT-1012 (v4.0): the store list band shows the whole roster's counts (the
 * list is unpaged), the rows carry the initials tile as decoration, and the
 * detail page numbers its sections in the board's order.
 */
describe("storeInitial (RT-1012)", () => {
  test("is the first grapheme of the name, not a stripped word or half a pair", () => {
    expect(storeInitial("cairo mall")).toBe("C");
    expect(storeInitial("فرع المعادي")).toBe("ف");
    expect(storeInitial("😀 Shop")).toBe("😀");
    expect(storeInitial("  ")).toBe("?");
    expect(storeInitial(undefined)).toBe("?");
  });
});

describe("StoreDetail sections (RT-1012)", () => {
  beforeEach(() => {
    readStore.mockReset();
    act(() => setLocale("en"));
  });

  test("sections 01-04 in the board's order, each linking where its flow lives", async () => {
    readStore.mockResolvedValue({
      status: 200,
      data: { id: "s1", code: "CFC", name: "Cairo Festival City", is_active: true },
    });
    renderWith(<StoreDetail />);
    await screen.findByRole("heading", { name: "Cairo Festival City", level: 1 });

    const sections = [...document.querySelectorAll("section.detail-panel")];
    const index = (s: Element) => s.querySelector(".section-index")?.textContent;
    expect(sections.map(index)).toEqual(["01", "02", "03", "04"]);
    expect(sections.map((s) => s.querySelector("h2")?.textContent)).toEqual([
      "Store details",
      "Timing",
      "This store's devices",
      "Store status",
    ]);
    // The number is decoration beside the heading, never part of its name.
    for (const s of sections) {
      expect(s.querySelector(".section-index")?.getAttribute("aria-hidden")).toBe("true");
      expect(s.querySelector("h2")?.textContent).not.toMatch(/^\d/);
    }

    const timing = within(sections[1] as HTMLElement).getByRole("link", {
      name: "Change time zone",
    });
    const status = within(sections[3] as HTMLElement).getByRole("link", {
      name: "Suspend or activate this store",
    });
    // RT-1750: VNext opens the time zone review in its own panel; status is on the store page.
    expect(timing.getAttribute("href")).toBe("/next/network/stores/s1?panel=store-timezone");
    expect(status.getAttribute("href")).toBe("/next/network/stores/s1");
    expect(
      within(sections[2] as HTMLElement)
        .getByRole("link", { name: "Devices in this store" })
        .getAttribute("href"),
    ).toBe("/next/network/devices?store=s1");
  });

  test("the entity band keeps the one h1 and the one primary; the ornament is hidden", async () => {
    readStore.mockResolvedValue({
      status: 200,
      data: { id: "s1", code: "CFC", name: "Cairo Festival City", is_active: false },
    });
    renderWith(<StoreDetail />);
    await screen.findByRole("heading", { name: "Cairo Festival City", level: 1 });
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    const hero = document.querySelector(".store-hero") as HTMLElement;
    expect(within(hero).getByRole("link", { name: "Edit store" }).className).toBe("btn-primary");
    expect(hero.querySelector(".store-hero__art")?.getAttribute("aria-hidden")).toBe("true");
    expect(hero.querySelector(".store-initials")?.getAttribute("aria-hidden")).toBe("true");
    // No fact the server does not serve: no device or open-shift counts.
    expect(hero.querySelector("dl")).toBeNull();
  });
});

describe("StoreDetail section 04 follows the state (RT-1012)", () => {
  test("a suspended store offers to activate, not to suspend", async () => {
    readStore.mockResolvedValue({
      status: 200,
      data: { id: "s1", code: "CFC", name: "Cairo Festival City", is_active: false },
    });
    renderWith(<StoreDetail />);
    await screen.findByRole("heading", { name: "Cairo Festival City", level: 1 });
    const status = document.querySelector("section.store-section--status") as HTMLElement;
    expect(within(status).getByRole("link", { name: "Activate this store" })).toBeDefined();
    expect(status.textContent).not.toMatch(/Suspending a store/);
  });
});
