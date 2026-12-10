import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import * as client from "@/lib/client";
import { describe, expect, test } from "vitest";

/**
 * RT-1109 boundary. The vouchers page calls Backend-Core only, through the four
 * generated-client wrappers of vouchers-admin.openapi.yaml. Its own code
 * (src/vouchers/**) holds no hand-rolled fetch and never touches browser
 * storage, so a voucher code cannot outlive the issue drawer (acceptance
 * criterion 1: codes never reach browser storage; a reload cannot show them).
 * RT-1761 (W7): the voucher logic moved to src/lib, and VNext Sales > Vouchers uses the same
 * wrappers; both are held to the same rules. The VNext list keeps its (non-secret) status and
 * store filters in the URL, so only it is exempt from the URL rule.
 */
function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}
function filesUnder(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) filesUnder(full, acc);
    else if (/\.(ts|tsx)$/.test(entry)) acc.push(full);
  }
  return acc;
}

const clientSrc = stripComments(readFileSync(join(process.cwd(), "src/lib/client.ts"), "utf8"));
const read = (files: readonly string[]) =>
  files.map((f) => stripComments(readFileSync(join(process.cwd(), f), "utf8"))).join("\n");
const MOVED = [
  "useVouchers",
  "voucherLogic",
  "voucherOutcomes",
  "voucherIssueForm",
  "voucherCodes",
];
const codePath = [
  ...filesUnder(join(process.cwd(), "src/vouchers")).map((f) => f.slice(process.cwd().length + 1)),
  ...MOVED.map((m) => `src/lib/${m}.ts`),
  "src/next/sales/VoucherIssueSheet.tsx",
  "src/next/sales/VoucherView.tsx",
  "src/next/sales/vouchersLogic.ts",
];
/** Every file that handles a voucher, a code or a voucher write. */
const voucherSrc = read(codePath);
/** The same plus the VNext list (filters in the URL). */
const withList = `${voucherSrc}\n${read(["src/next/sales/Vouchers.tsx"])}`;

describe("voucher wrappers", () => {
  test("the four wrappers are exported", () => {
    expect(typeof client.consoleIssueVouchers).toBe("function");
    expect(typeof client.consoleListVouchers).toBe("function");
    expect(typeof client.consoleGetVoucher).toBe("function");
    expect(typeof client.consoleCancelVoucher).toBe("function");
  });

  test("they call the generated voucher paths, never a hand-rolled fetch", () => {
    expect(clientSrc).toContain('"/api/v1/vouchers"');
    expect(clientSrc).toContain('"/api/v1/vouchers/{voucher_id}"');
    expect(clientSrc).toContain('"/api/v1/vouchers/{voucher_id}/cancel"');
    expect(clientSrc).not.toMatch(/\bfetch\s*\(/);
  });
});

describe("the vouchers page's own code", () => {
  test("reaches Backend-Core only through the voucher wrappers", () => {
    expect(withList).not.toMatch(/\bfetch\s*\(/);
    expect(withList).not.toMatch(/XMLHttpRequest|axios/);
    expect(withList).not.toMatch(/\/api\/resource|\/api\/method|frappe|erpnext/i);
    const wrappers = new Set(withList.match(/\bconsole[A-Z]\w+(?=\()/g) ?? []);
    expect([...wrappers].sort()).toEqual([
      "consoleCancelVoucher",
      "consoleGetVoucher",
      "consoleIssueVouchers",
      "consoleListVouchers",
    ]);
  });

  test("never touches browser storage, the URL or a log with voucher data", () => {
    expect(voucherSrc).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/);
    expect(voucherSrc).not.toMatch(/history\.(push|replace)State|searchParams/);
    expect(voucherSrc).not.toMatch(/console\.(log|info|warn|error|debug)/);
  });

  test("the issue response is not a react-query mutation or query", () => {
    expect(withList).not.toMatch(/useMutation/);
  });
});
