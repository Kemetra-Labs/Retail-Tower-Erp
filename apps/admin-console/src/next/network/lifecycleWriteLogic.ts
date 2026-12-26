import type { MessageKey } from "@/i18n";
import { type Draft, type FlowAction, initialDraft } from "@/lib/flowTypes";
import { type LifecycleActionId, actionsFor } from "@/lib/lifecycleLogic";
import { isPrefilled } from "@/lib/pairingLogic";

/**
 * RT-1799 (N5b) the device lifecycle writes of the Stores & team workspace (RT-1747 plan section 4):
 * revoke, retire, replace and move from the Device page, each in its own sheet behind the server's
 * impact preview, on the classic flow (`useLifecycleFlow`). Pure parts only.
 */

export const LIFECYCLE_PANEL: Readonly<Record<FlowAction, string>> = {
  revoke: "device-revoke",
  replace: "device-replace",
  move: "device-move",
  retire: "device-retire",
};

const BY_PANEL: ReadonlyMap<string, FlowAction> = new Map(
  (Object.entries(LIFECYCLE_PANEL) as [FlowAction, string][]).map(([a, p]) => [p, a]),
);

export function actionOfPanel(value: string | null): FlowAction | null {
  return value === null ? null : (BY_PANEL.get(value) ?? null);
}

export const ACTIONS_HEADING = "d-net-actions-h";
export const actionButtonId = (action: FlowAction): string => `d-net-act-${action}`;

/** Each sheet gives focus back to its button, or to the actions heading once the button is gone. */
export const LIFECYCLE_OPENERS = Object.fromEntries(
  (Object.keys(LIFECYCLE_PANEL) as FlowAction[]).map((a) => [
    LIFECYCLE_PANEL[a],
    { opener: actionButtonId(a), fallback: ACTIONS_HEADING },
  ]),
);

/** Irreversible actions: shown last and set apart, in the danger style (classic order). */
const DESTRUCTIVE: readonly LifecycleActionId[] = ["revoke", "retire"];

export function isDestructive(action: FlowAction): boolean {
  return DESTRUCTIVE.includes(action);
}

/** The actions a device offers (classic `actionsFor`), safe ones first, the destructive last. */
export function orderedActions(trustState: string): readonly FlowAction[] {
  const actions = actionsFor(trustState);
  return [
    ...actions.filter((a) => !isDestructive(a)),
    ...DESTRUCTIVE.filter((a) => actions.includes(a)),
  ];
}

export const ACTION_LABELS: Readonly<Record<FlowAction, MessageKey>> = {
  revoke: "devices.actions.revoke",
  replace: "devices.actions.replace",
  move: "devices.actions.move",
  retire: "devices.actions.retire",
};

export const ACTION_TITLES: Readonly<Record<FlowAction, MessageKey>> = {
  revoke: "devices.revoke.title",
  retire: "devices.retire.title",
  replace: "devices.issue.title.replace",
  move: "devices.issue.title.move",
};

export const ACTION_CONFIRMS: Readonly<Record<FlowAction, MessageKey>> = {
  revoke: "devices.revoke.confirm",
  retire: "devices.retire.confirm",
  replace: "devices.issue.confirm",
  move: "devices.issue.confirm",
};

/** The draft differs from where the sheet started: closing it asks first (RT-1744). */
export function isDirtyDraft(action: FlowAction, draft: Draft, deviceStoreId: string): boolean {
  const start = initialDraft(action, deviceStoreId);
  const top = (
    ["reason", "note", "retireReason", "acknowledge", "confirmCodes", "unanswered"] as const
  ).some((k) => draft[k] !== start[k]);
  return (
    top ||
    (Object.keys(start.issue) as (keyof Draft["issue"])[]).some(
      (k) => draft.issue[k] !== start.issue[k] && !isPrefilled(draft.issue, k),
    )
  );
}
