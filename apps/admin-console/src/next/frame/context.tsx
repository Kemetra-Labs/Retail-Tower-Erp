import { type ReactNode, createContext, useContext } from "react";
import type { VNextAdapter } from "../types";
import type { Workspace } from "../workspaces";

/** What every part of the shell reads: the adapter from composition and the workspaces offered. */
interface ShellValue {
  readonly adapter: VNextAdapter;
  readonly workspaces: readonly Workspace[];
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
