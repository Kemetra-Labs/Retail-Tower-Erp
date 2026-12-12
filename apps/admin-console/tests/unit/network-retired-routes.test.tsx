import { deviceRoutes } from "@/shell/deviceRoutes";
import { rf2Routes } from "@/shell/rf2Routes";
import { rf5Routes } from "@/shell/rf5Routes";
import { rf6Routes } from "@/shell/rf6Routes";
import { settingsRoutes } from "@/shell/settingsRoutes";
import { render, screen } from "@testing-library/react";
import {
  Route,
  RouterProvider,
  createMemoryRouter,
  createRoutesFromElements,
  useLocation,
} from "react-router";
import { describe, expect, test } from "vitest";

/**
 * RT-1750: the real Stores & team and Organization route families send the retired classic
 * screens to VNext.
 */
function Where() {
  const { pathname, search, hash } = useLocation();
  return <output>{`${pathname}${search}${hash}`}</output>;
}

function landAt(entry: string): Promise<string> {
  const router = createMemoryRouter(
    createRoutesFromElements(
      <Route path="/">
        {rf2Routes}
        {rf5Routes}
        {deviceRoutes}
        {rf6Routes}
        {settingsRoutes}
        <Route path="next/*" element={<Where />} />
      </Route>,
    ),
    { initialEntries: [entry] },
  );
  render(<RouterProvider router={router} />);
  return screen.findByRole("status").then((el) => el.textContent ?? "");
}

describe("retired Stores & team screens (RT-1750)", () => {
  test.each([
    ["/stores", "/next/network/stores"],
    ["/stores?q=cairo", "/next/network/stores?q=cairo"],
    ["/stores/new", "/next/network/stores?panel=store-new"],
    ["/stores/s%201/edit", "/next/network/stores/s%201?panel=store-edit"],
    ["/operators", "/next/network/team"],
    ["/devices?store=s1&state=revoked", "/next/network/devices?store=s1&state=revoked"],
    ["/devices/pairing-codes", "/next/network/pairing"],
    ["/devices/d1?tab=history#top", "/next/network/devices/d1?tab=history#top"],
  ])("%s lands on %s", async (from, to) => {
    expect(await landAt(from)).toBe(to);
  });
});

describe("retired Organization screens (RT-1750)", () => {
  test.each([
    ["/settings", "/next/org"],
    ["/settings#top", "/next/org#top"],
    ["/audit", "/next/org/audit"],
    ["/audit?actor=u1#top", "/next/org/audit?actor=u1#top"],
  ])("%s lands on %s", async (from, to) => {
    expect(await landAt(from)).toBe(to);
  });
});
