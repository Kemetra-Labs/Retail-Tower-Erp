import { deviceRoutes } from "@/shell/deviceRoutes";
import { describe, expect, test } from "vitest";

/**
 * RT-1304 D-2: Download POS keeps its classic page. RT-1750 moved the device list (and its
 * header link to this page) to VNext Stores & team › Devices, which links here.
 */
describe("Download POS route (RT-1304 D-2)", () => {
  test("the route is registered before the :deviceId catch, so it is never read as a device id", () => {
    const paths: string[] = [];
    const collect = (node: unknown): void => {
      const el = node as { props?: { path?: string; children?: unknown } } | null;
      if (!el || typeof el !== "object") return;
      if (el.props?.path) paths.push(el.props.path);
      for (const child of [el.props?.children].flat()) collect(child);
    };
    collect(deviceRoutes);
    expect(paths).toContain("devices/download-pos");
    expect(paths.indexOf("devices/download-pos")).toBeLessThan(paths.indexOf("devices/:deviceId"));
  });
});
