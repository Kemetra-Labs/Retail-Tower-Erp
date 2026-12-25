/**
 * RTV-83 — the morning summary email switch on Today shows what the server holds: nothing when the
 * read is refused, and the new state only after a save.
 */
import { EmailChoice } from "@/next/today/EmailChoice";
import { useTodayCopy } from "@/next/today/copy";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const put = vi.fn();
vi.mock("@/lib/morning-briefing-queries", () => ({
  consoleGetMorningBriefingEmail: () => get(),
  consoleSetMorningBriefingEmail: (body: unknown) => put(body),
}));
vi.mock("@/attention/useOverviewPanels", () => ({
  useOverviewSession: () => ({ tenantId: "t1", activeStoreId: null, role: "owner" }),
}));

function Harness() {
  return <EmailChoice c={useTodayCopy()} locale="en" />;
}

function renderSwitch() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("the morning summary email switch", () => {
  it("saves the choice with the current language and says when sending is off", async () => {
    let enabled = false;
    get.mockImplementation(async () => ({
      status: 200,
      data: { enabled, locale: "en", sending: false },
    }));
    put.mockImplementation(async () => {
      enabled = true;
      return { status: 200, data: { enabled, locale: "en", sending: false } };
    });
    renderSwitch();
    const box = await screen.findByRole("checkbox");
    expect(screen.getByText(/Sending is switched off/)).toBeTruthy();
    fireEvent.click(box);
    await waitFor(() => expect((box as HTMLInputElement).checked).toBe(true));
    expect(put).toHaveBeenCalledWith({ enabled: true, locale: "en" });
  });

  it("says a choice was not saved, and keeps the old one", async () => {
    get.mockResolvedValue({ status: 200, data: { enabled: false, locale: "en", sending: true } });
    put.mockResolvedValue({ status: 500 });
    renderSwitch();
    const box = await screen.findByRole("checkbox");
    fireEvent.click(box);
    expect((await screen.findByRole("alert")).textContent).toContain("Not saved");
    expect((box as HTMLInputElement).checked).toBe(false);
  });

  it("turns off without replacing the saved language", async () => {
    get.mockResolvedValue({ status: 200, data: { enabled: true, locale: "ar", sending: true } });
    put.mockResolvedValue({ status: 200, data: { enabled: false, locale: "ar", sending: true } });
    renderSwitch();
    fireEvent.click(await screen.findByRole("checkbox"));
    await waitFor(() => expect(put).toHaveBeenCalledWith({ enabled: false, locale: "ar" }));
  });

  it("shows nothing for a member the server refuses", async () => {
    get.mockResolvedValue({ status: 404 });
    renderSwitch();
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});
