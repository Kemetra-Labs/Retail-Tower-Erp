import { type ReactNode, createContext, useContext } from "react";
import type { VNextAdapter } from "../types";
import type { Workspace } from "../workspaces";

/** What every part of the shell reads: the adapter from composition and the workspaces offered. */
export interface ShellValue {
  readonly adapter: VNextAdapter;
  readonly workspaces: readonly Workspace[];
  /**
   * Switches the scope the way the scope switcher does (unsaved-work guard, server switch, then the
   * toast with Undo). Workspaces call it when a row names a store (RT-1721, Stores now). Resolves
   * true when the scope changed.
   */
  readonly pickScope: (storeId: string | null, storeName: string | null) => Promise<boolean>;
}

const Ctx = createContext<ShellValue | null>(null);

export function ShellProvider({
  value,
  children,
}: Readonly<{ value: ShellValue; children: ReactNode }>): React.JSX.Element {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useShell(): ShellValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("VNext shell parts render inside <VNextShell>");
  return v;
}
