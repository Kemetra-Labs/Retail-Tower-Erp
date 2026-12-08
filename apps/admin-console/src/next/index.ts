/**
 * RT-1717: the public surface of the VNext shell (`/next`). The composition layer (src/shell) wires
 * the gate, the owner-only preview rule and the adapter; everything under src/next is presentation
 * and imports only foundation folders.
 */
export { VNextShell } from "./frame/VNextShell";
export { WorkspacePage } from "./pages/WorkspacePage";
export { FoundationGallery } from "./pages/FoundationGallery";
export type { ScopeInfo, ScopeStoreRow, ScopeStores, VNextAdapter } from "./types";
export { NEXT_BASE, WORKSPACES, workspacePath, workspaceVisible } from "./workspaces";
export type { Workspace, WorkspaceId } from "./workspaces";
