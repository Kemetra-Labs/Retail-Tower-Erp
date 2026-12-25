/**
 * RTV-143 Stock › Not selling, first section: batches still recorded as sellable that have expired,
 * then those expiring within the server's 30 days (`listInventorySafetyFindings`). Recorded
 * quantities are not a shelf count, so every row says to check the shelf. The only action opens the
 * write-off form filled in; nothing moves, returns or changes price from here.
 */
import { useOverviewSession } from "@/attention/useOverviewPanels";
import { useT } from "@/i18n";
import { type DatedFinding, datedFindings, daysUntilExpiry } from "@/lib/expiry";
import { trimQuantity } from "@/lib/quantity";
import { useProductNames } from "@/stock-core/useCounts";
import { useExpiringStock } from "@/stock-core/useExpiringStock";
import { useShell } from "../frame/context";
import { Panel } from "../today/parts";
import { Pill } from "../ui";
import type { StockCopy } from "./copy";
import { Mono, NameOrRef, PanelReadError } from "./countParts";
import { DraftButton, Loading } from "./parts";
import { writeOffSeedLink } from "./writeOffSeed";

const HEADING = "d-stock-expiry-h";
const READ_KEYS = {
  failed: "notSelling.expiry.failed",
  notFound: "notSelling.expiry.notFound",
} as const;

/** Expired or expiring soon, in words and a shape, then how many days. */
function When({ finding }: Readonly<{ finding: DatedFinding }>): React.JSX.Element {
  const t = useT();
  const expired = finding.kind === "expired_lot_sellable";
  const days = daysUntilExpiry(finding.expiryDate, finding.storeBusinessDate);
  function word(): string {
    if (days === null) return t("reorder.unknown");
    if (days < 0) return t("notSelling.expiry.expiredDays", { count: -days });
    if (days === 0) return t("notSelling.expiry.today");
    return t("notSelling.expiry.daysLeft", { count: days });
  }
  return (
    <>
      <Pill kind={expired ? "crit" : "warn"}>
        {t(expired ? "notSelling.expiry.expired" : "notSelling.expiry.soon")}
      </Pill>
      <span className="d-ns-days">{word()}</span>
    </>
  );
}

/** "30 recorded, check the shelf": a quantity the server did not send is Unknown, never 0. */
function Recorded({ finding }: Readonly<{ finding: DatedFinding }>): React.JSX.Element {
  const t = useT();
  if (!finding.sellableQuantity) return <p>{t("notSelling.expiry.unknownQty")}</p>;
  return (
    <p>
      {t.rich("notSelling.expiry.recorded", {
        qty: (
          <bdi dir="ltr" className="d-num">
            {trimQuantity(finding.sellableQuantity)}
          </bdi>
        ),
        unit: <bdi>{finding.stockingUnit}</bdi>,
      })}
    </p>
  );
}

interface RowProps {
  finding: DatedFinding;
  product: string | undefined;
  store: string | undefined;
  canWriteOff: boolean;
}

function Row({ finding, product, store, canWriteOff }: Readonly<RowProps>): React.JSX.Element {
  const t = useT();
  const batch = finding.identityKind === "batch";
  const storeName = store ?? t("reorder.unknown");
  return (
    <li className="d-ns-row">
      <div className="d-ns-head">
        <h3>
          <NameOrRef id={finding.tenantProductRef} name={product} />
        </h3>
        <p className="d-muted">
          <NameOrRef id={finding.storeId} name={store} />
        </p>
        <p>
          <span className="d-muted">
            {t(batch ? "notSelling.expiry.batch" : "notSelling.expiry.serial")}{" "}
          </span>
          <Mono value={finding.identityCode} />
        </p>
      </div>
      <dl className="d-ns-facts">
        <div>
          <dt>{t("notSelling.expiry.date")}</dt>
          <dd>
            <bdi dir="ltr" className="d-num">
              {finding.expiryDate}
            </bdi>
          </dd>
        </div>
        <div>
          <dt>{t("notSelling.expiry.status")}</dt>
          <dd className="d-ns-when">
            <When finding={finding} />
          </dd>
        </div>
      </dl>
      <div className="d-ns-next">
        <Recorded finding={finding} />
        {/* A serial number cannot go on a write-off, and the form needs the product's name. */}
        {canWriteOff && batch && product ? (
          <DraftButton
            label={t("notSelling.expiry.writeOff")}
            name={t("notSelling.expiry.writeOffFor", { product, store: storeName })}
            {...writeOffSeedLink({
              storeId: finding.storeId,
              productId: finding.tenantProductRef,
              productName: product,
              identityId: finding.trackingIdentityId,
              identityCode: finding.identityCode,
            })}
          />
        ) : null}
      </div>
    </li>
  );
}

function Rows({
  findings,
  canWriteOff,
}: Readonly<{ findings: readonly DatedFinding[]; canWriteOff: boolean }>): React.JSX.Element {
  const session = useOverviewSession();
  const stores = useShell().adapter.useStores().rows;
  const storeNames = new Map(stores.map((s) => [s.id, s.name]));
  const ids = [...new Set(findings.map((f) => f.tenantProductRef))];
  const productNames = useProductNames(session, ids);
  return (
    <ul className="d-ns-list">
      {findings.map((f) => (
        <Row
          key={`${f.trackingIdentityId}/${f.storeId}/${f.stockingUnit}`}
          finding={f}
          product={productNames.get(f.tenantProductRef)}
          store={storeNames.get(f.storeId)}
          canWriteOff={canWriteOff}
        />
      ))}
    </ul>
  );
}

export function NearExpiry({
  c,
  canWriteOff,
}: Readonly<{
  c: StockCopy;
  /** The member may open Stock › Write-offs (the workspace's own tab gate). */
  canWriteOff: boolean;
}>): React.JSX.Element | null {
  const t = useT();
  const session = useOverviewSession();
  const { shown, findings } = useExpiringStock(session);
  if (!shown) return null;
  const problem = findings.error ?? findings.inlineError;
  const rows = findings.data
    ? datedFindings(findings.data.findings, session.activeStoreId)
    : undefined;
  return (
    <Panel id={HEADING} title={t("notSelling.expiry.title")}>
      <p className="d-stock-pad">{t("notSelling.expiry.lead")}</p>
      {findings.isLoading ? <Loading c={c} /> : null}
      {problem ? (
        <PanelReadError c={c} error={problem} keys={READ_KEYS} retry={findings.retry} />
      ) : null}
      {rows?.length === 0 ? (
        <p className="d-stock-pad d-muted">{t("notSelling.expiry.empty")}</p>
      ) : null}
      {rows && rows.length > 0 ? (
        <>
          <Rows findings={rows} canWriteOff={canWriteOff} />
          <p className="d-stock-foot d-muted">{t("notSelling.expiry.note")}</p>
        </>
      ) : null}
    </Panel>
  );
}
