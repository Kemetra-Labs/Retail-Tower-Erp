import { useCallback, useState } from "react";

/**
 * RT-1717: the two presentation choices the shell remembers per browser: sidebar open or rail, and
 * row density. Neither is a permission or a setting on the server. Storage access is guarded: a
 * blocked store simply leaves the default for this page.
 */
export type NavMode = "full" | "rail";
export type Density = "comfy" | "compact";

export const NAV_KEY = "rt.vnext.nav.v1";
export const DENSITY_KEY = "rt.vnext.density.v1";

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage unavailable: the choice holds for this page only.
  }
}

export function useShellPrefs(): {
  nav: NavMode;
  setNav: (next: NavMode) => void;
  density: Density;
  setDensity: (next: Density) => void;
} {
  const [nav, setNavState] = useState<NavMode>(() => {
    const stored = read(NAV_KEY);
    if (stored === "full" || stored === "rail") return stored;
    return window.innerWidth <= 1024 ? "rail" : "full";
  });
  const [density, setDensityState] = useState<Density>(() =>
    read(DENSITY_KEY) === "compact" ? "compact" : "comfy",
  );
  const setNav = useCallback((next: NavMode) => {
    write(NAV_KEY, next);
    setNavState(next);
  }, []);
  const setDensity = useCallback((next: Density) => {
    write(DENSITY_KEY, next);
    setDensityState(next);
  }, []);
  return { nav, setNav, density, setDensity };
}
