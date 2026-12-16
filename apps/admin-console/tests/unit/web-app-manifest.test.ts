import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

/**
 * RT-1848 (RT-1826 slice M-5): the Console is installable on a phone home screen through a static,
 * same-origin web app manifest. The hosted CSP is `default-src 'self'`, which also governs
 * `manifest-src` and `img-src`, so every reference must be a same-origin path. There is deliberately
 * no service worker: nothing may cache business data on the device (RT-231 D4, PD-3 connected-first).
 */
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const publicDir = join(root, "public");
const page = new DOMParser().parseFromString(
  readFileSync(join(root, "index.html"), "utf8"),
  "text/html",
);

interface ManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose: string;
}
interface Manifest {
  id: string;
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: string;
  theme_color: string;
  background_color: string;
  icons: ManifestIcon[];
}

const manifest = JSON.parse(readFileSync(join(publicDir, "manifest.json"), "utf8")) as Manifest;

/** Width and height from a PNG's IHDR chunk. */
function pngSize(path: string): [number, number] {
  const bytes = readFileSync(path);
  expect(bytes.subarray(1, 4).toString("latin1")).toBe("PNG");
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

describe("web app manifest (RT-1848)", () => {
  test("index.html links the manifest, the icons and the theme colour by same-origin paths", () => {
    expect(page.querySelector('link[rel="manifest"]')?.getAttribute("href")).toBe("/manifest.json");
    expect(page.querySelector('link[rel="icon"]')?.getAttribute("href")).toBe("/icons/icon.svg");
    expect(page.querySelector('link[rel="apple-touch-icon"]')?.getAttribute("href")).toBe(
      "/icons/apple-touch-icon.png",
    );
    expect(page.querySelector('meta[name="theme-color"]')?.getAttribute("content")).toBe(
      manifest.theme_color,
    );
  });

  test("opens at the root so the role-based landing still decides the first screen", () => {
    expect(manifest).toMatchObject({ id: "/", start_url: "/", scope: "/", display: "standalone" });
    expect(manifest.name).toBe("Retail Tower");
    expect(manifest.short_name.length).toBeLessThanOrEqual(12);
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/);
  });

  test("every icon is a same-origin file of the stated size, with a 192, a 512 and a maskable one", () => {
    for (const icon of manifest.icons) {
      expect(icon.src).toMatch(/^\/icons\/[a-z0-9-]+\.(png|svg)$/);
      const path = join(publicDir, icon.src);
      if (icon.type === "image/png") {
        const [w, h] = pngSize(path);
        expect(`${w}x${h}`).toBe(icon.sizes);
      } else {
        expect(readFileSync(path, "utf8")).toContain("<svg");
      }
    }
    const png = (sizes: string, purpose: string) =>
      manifest.icons.some(
        (i) => i.type === "image/png" && i.sizes === sizes && i.purpose === purpose,
      );
    expect(png("192x192", "any")).toBe(true);
    expect(png("512x512", "any")).toBe(true);
    expect(png("512x512", "maskable")).toBe(true);
    expect(pngSize(join(publicDir, "icons/apple-touch-icon.png"))).toEqual([180, 180]);
  });

  test("no service worker is registered or shipped: business data is never cached on the device", () => {
    const sources = filesUnder(join(root, "src")).filter((f) => /\.(ts|tsx|js|mjs)$/.test(f));
    for (const file of sources) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/serviceWorker\s*\.\s*register/);
    }
    expect(filesUnder(publicDir).filter((f) => /(^|\/)(sw|service-worker)\.js$/.test(f))).toEqual(
      [],
    );
    expect(manifest).not.toHaveProperty("serviceworker");
  });
});
