/**
 * RT-454 S3 — the `trackedLines:*` IPC channels, shared by the preload bridge and the main-process
 * handlers (`pos-sales/tracked-lines.yaml`). The credential never crosses the bridge: main resolves it.
 */
export const TRACKED_LINES_IPC_CHANNELS = {
  /** Whether tracked selling is on for this till (the safety-feed gate) and how fresh the data is. */
  STATUS: 'trackedLines:status',
  /** The lots of one product the till may offer, in the server's FEFO order. */
  LOTS: 'trackedLines:lots',
  /** The Tracked Line Validation of one chosen lot for one draft line. */
  VALIDATE: 'trackedLines:validate',
} as const;
