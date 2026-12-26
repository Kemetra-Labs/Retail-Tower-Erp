import { type MessageKey, useT } from "@/i18n";
import { errorCodeOf, requestIdOf } from "@/lib/backend-envelope";
import { setCountSelfApprovalSetting, setCountSessionsSetting } from "@/lib/count-session-queries";
import { setShipmentTransfersSetting } from "@/lib/inventory-queries";
import { setPurchaseOrdersSetting } from "@/lib/purchase-order-queries";
import {
  PRECONDITIONS_UNMET,
  type SwitchOutcome as TrackedOutcome,
} from "@/lib/trackedSellingLogic";
import {
  type SwitchOutcome as TransfersOutcome,
  classifySwitch,
} from "@/lib/transfersActivationLogic";
import { purchasingKeys } from "@/lib/usePurchasing";
import { useTrackedSellingSwitch } from "@/lib/useTrackedSelling";
import { useVatSettingPublish } from "@/lib/useVatSetting";
import type { PublishOutcome as VatOutcome, VatSettingRead } from "@/lib/vatSettingLogic";
import type { CountOutcome } from "@/stock-core/countLogic";
import { useCountCommand } from "@/stock-core/useCounts";
import { useQueryClient } from "@tanstack/react-query";
import { useOrgWriteCopy } from "./writeCopy";

/**
 * RT-1793 (O5) the four Organization switches, each through its classic client function and
 * classifier, with its answer in the classic catalog's words:
 * - saved: a toast; the read is replaced or fetched again as classic does (a tracked-selling change
 *   replaces the read the shell's tracking signal uses, so the navigation follows at once);
 * - refused: a line with the code and request id; nothing changed;
 * - unknown: no answer arrived, so whether it changed is unknown; the sheet reads the setting again
 *   before it offers the switch again.
 * The writes are whole-value PUTs without a key: a repeat is a no-op on the server.
 */
export type SwitchAnswer =
  | { kind: "saved"; note: string }
  | { kind: "refused" | "unknown"; text: string; code?: string; requestId?: string };

export interface FeatureSwitch {
  send: (enabled: boolean, reason?: string) => Promise<SwitchAnswer>;
  /** The read this switch shows: fetched again after any answer but saved. */
  queryKey: readonly unknown[];
}

type T = ReturnType<typeof useT>;

function trackedAnswer(o: TrackedOutcome, t: T): SwitchAnswer {
  switch (o.kind) {
    case "saved":
      return {
        kind: "saved",
        note: t(o.setting.enabled ? "trackedSelling.saved.on" : "trackedSelling.saved.off"),
      };
    case "failed":
      return { kind: "unknown", text: t("trackedSelling.failed") };
    case "unmet":
      return {
        kind: "refused",
        text: t("trackedSelling.unmet"),
        code: PRECONDITIONS_UNMET,
        requestId: o.requestId,
      };
    case "forbidden":
      return { kind: "refused", text: t("trackedSelling.forbidden"), requestId: o.requestId };
    case "rateLimited":
      return {
        kind: "refused",
        text: o.retryAfter
          ? t("trackedSelling.rateLimitedFor", { count: o.retryAfter })
          : t("trackedSelling.rateLimited"),
      };
    case "rejected":
      return {
        kind: "refused",
        text: t("trackedSelling.rejected", { status: o.status }),
        code: o.code,
        requestId: o.requestId,
      };
    case "unavailable":
      return { kind: "refused", text: t("trackedSelling.unavailable") };
    case "sessionExpired":
      return { kind: "refused", text: t("trackedSelling.sessionExpired") };
  }
}

function transfersAnswer(o: TransfersOutcome, t: T, noAnswer: string): SwitchAnswer {
  if (o.kind === "ok") return { kind: "saved", note: t("transfers.activation.saved") };
  if (o.kind === "failed") return { kind: "unknown", text: noAnswer };
  return { kind: "refused", text: t(o.messageKey), code: o.code };
}

function countAnswer(o: CountOutcome, saved: MessageKey, t: T, noAnswer: string): SwitchAnswer {
  if (o.kind === "ok") return { kind: "saved", note: t(saved) };
  // A 5xx says nothing about whether it changed: unknown, read again before asking again.
  if (o.kind === "failed" || o.status >= 500) {
    return {
      kind: "unknown",
      text: noAnswer,
      requestId: o.kind === "failed" ? undefined : o.requestId,
    };
  }
  const text =
    o.status === 429 && o.retryAfter
      ? t("counts.error.rateLimitedFor", { count: o.retryAfter })
      : t(o.messageKey);
  return { kind: "refused", text, code: o.code, requestId: o.requestId };
}

export function useTrackedSwitch(tenantId: string, role: string | null): FeatureSwitch {
  const t = useT();
  const sw = useTrackedSellingSwitch(tenantId, role ?? "");
  return {
    // The classic key (`useTrackedSelling`): the role is part of it.
    queryKey: ["tracked-selling", tenantId, role],
    send: async (enabled) => trackedAnswer(await sw.submit({ enabled }), t),
  };
}

export function useTransfersSwitch(tenantId: string): FeatureSwitch {
  const t = useT();
  const c = useOrgWriteCopy();
  const qc = useQueryClient();
  const queryKey = ["transfers", tenantId, "activation"];
  return {
    queryKey,
    send: async (enabled) => {
      let outcome: TransfersOutcome;
      try {
        const res = await setShipmentTransfersSetting(enabled);
        // A 5xx is no answer: whether the switch changed is unknown (classic words it generically).
        outcome = res.status >= 500 ? { kind: "failed" } : classifySwitch(res);
      } catch {
        outcome = { kind: "failed" };
      }
      // As classic: whatever the answer, the server decides what is shown next. A saved change also
      // refreshes the stock pages and every Transfers read (the setting's key among them).
      if (outcome.kind === "ok") {
        void qc.invalidateQueries({ queryKey: ["inventory"] });
        void qc.invalidateQueries({ queryKey: ["transfers"] });
      } else {
        void qc.invalidateQueries({ queryKey });
      }
      return transfersAnswer(outcome, t, c.switchNoAnswer);
    },
  };
}

function ordersRefusal(status: number, code: string | undefined): MessageKey {
  if (code === "purchase_orders_open") return "purchaseOrders.errors.openOrders";
  if (status === 401) return "purchasing.errors.session";
  if (status === 404) return "purchaseOrders.switch.notAllowed";
  return "purchaseOrders.switch.refused";
}

/** RTV-59 purchase orders on or off, a whole-value PUT without a key. */
export function useOrdersSettingSwitch(tenantId: string): FeatureSwitch {
  const t = useT();
  const c = useOrgWriteCopy();
  const qc = useQueryClient();
  const queryKey = purchasingKeys.list(tenantId, "order-switch-settings");
  return {
    queryKey,
    send: async (enabled) => {
      const res = await setPurchaseOrdersSetting(enabled).catch(() => undefined);
      // The setting row and Stock > Purchasing read it again, whatever the answer.
      void qc.invalidateQueries({ queryKey: purchasingKeys.all(tenantId) });
      if (!res || res.status >= 500) return { kind: "unknown", text: c.switchNoAnswer };
      if (res.status < 300) {
        return {
          kind: "saved",
          note: t(enabled ? "purchaseOrders.switch.savedOn" : "purchaseOrders.switch.savedOff"),
        };
      }
      const code = errorCodeOf(res.error);
      return {
        kind: "refused",
        text: t(ordersRefusal(res.status, code)),
        code,
        requestId: requestIdOf(res.error),
      };
    },
  };
}

/** Count sessions on or off, and the owner's self-approval exception (a reason when enabling). */
export function useCountSwitch(
  tenantId: string,
  which: "activation" | "self-approval",
): FeatureSwitch {
  const t = useT();
  const c = useOrgWriteCopy();
  const qc = useQueryClient();
  const command = useCountCommand();
  const queryKey = ["counts", tenantId, which];
  return {
    queryKey,
    send: async (enabled, reason) => {
      const outcome: CountOutcome = await command.run<unknown>(() =>
        which === "activation"
          ? setCountSessionsSetting({ enabled })
          : setCountSelfApprovalSetting(enabled ? { enabled, reason } : { enabled }),
      );
      // A saved change is fetched again by the count command (every "counts" read).
      if (outcome.kind !== "ok") void qc.invalidateQueries({ queryKey });
      return countAnswer(
        outcome,
        which === "activation" ? "counts.activation.saved" : "counts.selfSetting.saved",
        t,
        c.switchNoAnswer,
      );
    },
  };
}

function vatAnswer(o: VatOutcome, t: T): SwitchAnswer {
  const refused = (key: MessageKey, requestId?: string, code?: string): SwitchAnswer => ({
    kind: "refused",
    text: t(key),
    requestId,
    code,
  });
  switch (o.kind) {
    case "saved":
      return {
        kind: "saved",
        note: t(o.setting.vatRegistered ? "vatSetting.saved.on" : "vatSetting.saved.off"),
      };
    case "failed":
      return { kind: "unknown", text: t("vatSetting.failed") };
    case "changed":
      return refused("vatSetting.changed409", o.requestId, "vat_setting_changed_concurrently");
    case "unchanged":
      return refused("vatSetting.unchanged", o.requestId, "vat_setting_unchanged");
    case "productsOpen":
      return refused("vatSetting.productsOpen", o.requestId, "vat_products_without_category");
    case "ownerRequired":
      return refused("vatSetting.ownerRequired", o.requestId, "owner_required");
    case "forbidden":
      return refused("vatSetting.forbidden", o.requestId);
    case "unavailable":
      return refused("vatSetting.unavailable");
    case "sessionExpired":
      return refused("vatSetting.sessionExpired");
    case "inProgress":
      return refused("vatSetting.inProgress");
    case "rateLimited":
      return {
        kind: "refused",
        text: o.retryAfter
          ? t("vatSetting.rateLimitedFor", { count: o.retryAfter })
          : t("vatSetting.rateLimited"),
      };
    case "rejected":
      return {
        kind: "refused",
        text: t("vatSetting.rejected", { status: o.status }),
        code: o.code,
        requestId: o.requestId,
      };
  }
}

/**
 * RT-1795 (O4) the VAT registration, the owner's: the classic keyed publish (`useVatSettingPublish`,
 * `keepsWriteKey`: the key is kept for 425, 429 and no answer). Its caller is the Tax view, so the key
 * outlives the sheet: a retry after Back and a restored draft replays the same key. The body names
 * the revision the view read last (`expectedRevisionId`, as classic); a 409 or 422 re-reads.
 */
export function useVatSwitch(tenantId: string): FeatureSwitch {
  const t = useT();
  const c = useOrgWriteCopy();
  const qc = useQueryClient();
  const publish = useVatSettingPublish(tenantId);
  // The classic key (`useVatSetting`).
  const queryKey = ["vat-setting", tenantId];
  return {
    queryKey,
    send: async (enabled, reason) => {
      const read = qc.getQueryData<VatSettingRead>(queryKey);
      // Nothing is sent without a read to name its revision (the sheet blocks Send meanwhile).
      if (read?.kind !== "ok") return { kind: "refused", text: c.rereadFailed };
      const outcome = await publish.submit({
        expectedRevisionId: read.setting.latestRevisionId,
        vatRegistered: enabled,
        reason: reason ?? "",
        accountantConfirmed: true,
      });
      return vatAnswer(outcome, t);
    },
  };
}
