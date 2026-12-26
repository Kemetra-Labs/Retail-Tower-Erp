import { type MessageKey, useT } from "@/i18n";
import type { TenantVatSetting } from "@/lib/vat-setting-queries";
import { Link } from "react-router";

type LineTreatment = NonNullable<TenantVatSetting["lineTreatment"]>;

/** The products that stop VAT from being turned on, by the filter that lists them (RTV-125). */
const PRODUCT_ROWS = [
  ["undecided", "unclassified", "vatSetting.lines.undecided"],
  ["otherRate", "other", "vatSetting.lines.otherRate"],
] as const satisfies readonly (readonly [
  keyof LineTreatment["productsWithoutCategory"],
  string,
  MessageKey,
])[];

const WAITING_ROWS = [
  ["needCategory", "vatSetting.lines.waitNeedCategory"],
  ["beforeBooksStart", "vatSetting.lines.waitBeforeBooks"],
  ["creditHeld", "vatSetting.lines.waitCreditHeld"],
] as const satisfies readonly (readonly [keyof LineTreatment["waitingSales"], MessageKey])[];

/** RTV-135: whether products still stop VAT from being turned on. Backend-Core refuses it too. */
export function productsBlockVat(setting: TenantVatSetting): boolean {
  const open = setting.lineTreatment?.productsWithoutCategory;
  return open !== undefined && open.undecided + open.otherRate > 0;
}

/** The open products, each count a link to their list when this person may open Products. */
export function ProductsWithoutCategory({
  lines,
  registered,
  linkProducts,
}: Readonly<{ lines: LineTreatment; registered: boolean; linkProducts: boolean }>) {
  const t = useT();
  const open = PRODUCT_ROWS.filter(([field]) => lines.productsWithoutCategory[field] > 0);
  if (open.length === 0) return <p>{t("vatSetting.lines.productsReady")}</p>;
  return (
    <>
      <ul>
        {open.map(([field, filter, key]) => {
          const text = t(key, { count: lines.productsWithoutCategory[field] });
          return (
            <li key={field}>
              {linkProducts ? <Link to={`/next/products?tax=${filter}`}>{text}</Link> : text}
            </li>
          );
        })}
      </ul>
      {registered ? null : <p>{t("vatSetting.lines.turnOnNote")}</p>}
      <p>{t("vatSetting.lines.storeNote")}</p>
    </>
  );
}

/** The sales not posted yet and why. They inform; they never stop the switch. */
export function WaitingSales({ lines }: Readonly<{ lines: LineTreatment }>) {
  const t = useT();
  const waiting = lines.waitingSales;
  if (waiting.total === 0) return <p>{t("vatSetting.lines.waitingNone")}</p>;
  return (
    <>
      <p>{t("vatSetting.lines.waiting", { count: waiting.total })}</p>
      <ul>
        {WAITING_ROWS.filter(([field]) => waiting[field] > 0).map(([field, key]) => (
          <li key={field}>{t(key, { count: waiting[field] })}</li>
        ))}
      </ul>
    </>
  );
}
