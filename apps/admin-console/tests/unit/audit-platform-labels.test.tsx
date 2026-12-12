import { type MessageKey, t } from "@/i18n";
import { setLocale } from "@/i18n/locale";
import { auditActionLabelKey } from "@/lib/auditActionLabel";
import type { AuditRow } from "@/lib/useAuditSearch";
import { afterEach, describe, expect, test } from "vitest";

/**
 * RT-784 (RT-777 S5): platform support-session rows in the tenant's own audit
 * view. Action codes and metadata come from the pinned `audit.openapi.yaml`
 * (`AuditEvent`) and `platform-support-sessions.openapi.yaml`
 * (`SupportSessionAuditMetadata`, `CrossTenantAccessAuditMetadata`). Each row
 * keeps its verbatim, LTR-isolated action code; a known code also gets a
 * recognisable label. An unknown code renders the code alone.
 * RT-1750: the classic audit screen is retired; VNext Organization › Audit renders these labels
 * (vnext-org-audit tests). This file keeps the label logic shared by both.
 */

const SESSION = "01a16955-845f-7559-99ae-7197bef2b47e";

function platformRow(action: string, metadata: Record<string, unknown>): AuditRow {
  return {
    id: `row-${action}-${String(metadata.outcome ?? "")}`,
    occurred_at: "2026-10-23T15:16:14Z",
    action,
    actor_user_id: "b74f1728-0000-4000-8000-000000000001",
    actor_label: "platform_support",
    store_id: null,
    target_type: null,
    target_id: null,
    request_id: "22222222-2222-4222-8222-222222222222",
    metadata,
  };
}

const opened = platformRow("platform.support_session.opened", {
  actor_kind: "platform_admin",
  outcome: "succeeded",
  support_session_id: SESSION,
  purpose: "customer_support",
  ticket_ref: "RT-782",
  expires_at: "2026-10-23T16:16:14Z",
});
const renewed = platformRow("platform.support_session.renewed", {
  actor_kind: "platform_admin",
  outcome: "succeeded",
  support_session_id: SESSION,
  purpose: "customer_support",
  ticket_ref: null,
  expires_at: "2026-10-23T17:16:14Z",
});
const ended = platformRow("platform.support_session.ended", {
  actor_kind: "platform_admin",
  outcome: "succeeded",
  support_session_id: SESSION,
  purpose: "customer_support",
  ticket_ref: "RT-782",
  end_reason: "operator",
});
const accessed = platformRow("platform.cross_tenant.accessed", {
  actor_kind: "platform_admin",
  outcome: "succeeded",
  support_session_id: SESSION,
  purpose: "customer_support",
  method: "GET",
  route: "/api/v1/sales/:saleId",
});
const refused = platformRow("platform.cross_tenant.accessed", {
  actor_kind: "platform_admin",
  outcome: "rejected",
  reason: "support_session_read_only",
  support_session_id: SESSION,
  purpose: "customer_support",
  method: "POST",
  route: "/api/v1/stores",
});

const CASES: { row: AuditRow; en: string; ar: string }[] = [
  { row: opened, en: "Support session opened", ar: "فُتحت جلسة دعم" },
  { row: renewed, en: "Support session renewed", ar: "جُدّدت جلسة دعم" },
  { row: ended, en: "Support session ended", ar: "انتهت جلسة دعم" },
  { row: accessed, en: "Platform support access", ar: "وصول دعم المنصة" },
  { row: refused, en: "Platform support access refused", ar: "رُفض وصول دعم المنصة" },
];

describe("RT-784 audit labels for platform support-session rows", () => {
  afterEach(() => setLocale("en"));

  test("each known platform row gets its label in English and Arabic", () => {
    for (const { row, en, ar } of CASES) {
      const key = auditActionLabelKey(row) as MessageKey;
      expect(key).toBeDefined();
      setLocale("en");
      expect(t(key)).toBe(en);
      setLocale("ar");
      expect(t(key)).toBe(ar);
    }
  });

  test("an unknown future platform action gets no label", () => {
    const future = platformRow("platform.support_session.suspended", { outcome: "succeeded" });
    expect(auditActionLabelKey(future)).toBeUndefined();
    expect(auditActionLabelKey(platformRow("platform.break_glass.started", {}))).toBeUndefined();
  });

  test("an unrecognised cross-tenant outcome, or no metadata, falls back to the neutral access label", () => {
    const odd = platformRow("platform.cross_tenant.accessed", { outcome: "partial" });
    expect(auditActionLabelKey(odd)).toBe("audit.action.crossTenantAccessed");
    const bare: AuditRow = { ...accessed, metadata: undefined };
    expect(auditActionLabelKey(bare)).toBe("audit.action.crossTenantAccessed");
    const nullMeta = { ...accessed, metadata: null } as unknown as AuditRow;
    expect(auditActionLabelKey(nullMeta)).toBe("audit.action.crossTenantAccessed");
  });

  test("codes that only look like object keys get no label (no prototype lookup)", () => {
    for (const action of ["constructor", "__proto__", "toString", "hasOwnProperty", ""]) {
      expect(auditActionLabelKey(platformRow(action, {}))).toBeUndefined();
    }
  });

  test("a non-string action from a malformed row gets no label and does not throw", () => {
    const malformed = { ...opened, action: 42 } as unknown as AuditRow;
    expect(auditActionLabelKey(malformed)).toBeUndefined();
  });

  test("non-platform rows get no label", () => {
    const shift: AuditRow = {
      id: "e1",
      occurred_at: "2026-06-01T09:30:00Z",
      action: "shift.forced_close",
      actor_label: "Omar Khaled",
    };
    expect(auditActionLabelKey(shift)).toBeUndefined();
  });
});
