import { Link } from "react-router";
import { Ic } from "../icons";
import { type OrgCopy, viewLabelsOf } from "./copy";
import type { OrgView } from "./orgLogic";

/**
 * RT-1788 Organization Overview (RT-1749 section 3.1): the facts already loaded (organization, role,
 * scope) and one card per view the role may open. It reads nothing: several settings reads write an
 * audit row, so a visit here must not add rows the classic pages would not add (AC f).
 */
export function Overview({
  c,
  tenantName,
  roleLabel,
  scopeName,
  views,
}: Readonly<{
  c: OrgCopy;
  tenantName: string;
  roleLabel: string;
  scopeName: string;
  views: readonly OrgView[];
}>): React.JSX.Element {
  const label = viewLabelsOf(c);
  const body: Partial<Record<OrgView, string>> = {
    setup: c.cardSetup,
    "cash-policy": c.cardCash,
    "write-offs": c.cardWriteOffs,
    "offline-prices": c.cardOffline,
    tax: c.cardTax,
    features: c.cardFeatures,
    brand: c.cardBrand,
    audit: c.cardAudit,
  };
  const cards = views.flatMap((id) => {
    const text = body[id];
    return text ? [[id, label[id], text] as const] : [];
  });
  return (
    <div className="d-stack">
      <section className="d-panel" aria-labelledby="d-org-facts-h">
        <div className="d-panel__h">
          <h2 id="d-org-facts-h">{c.facts}</h2>
        </div>
        <dl className="d-org-facts">
          <div>
            <dt className="d-muted">{c.factOrg}</dt>
            <dd>
              <bdi>{tenantName}</bdi>
            </dd>
          </div>
          <div>
            <dt className="d-muted">{c.factRole}</dt>
            <dd>{roleLabel}</dd>
          </div>
          <div>
            <dt className="d-muted">{c.factScope}</dt>
            <dd>
              <bdi>{scopeName}</bdi>
            </dd>
          </div>
        </dl>
      </section>
      <p className="d-muted">{c.overviewLead}</p>
      <ul className="d-org-cards">
        {cards.map(([id, title, body]) => (
          <li key={id} className="d-panel d-org-card">
            <h2 className="d-org-h3">{title}</h2>
            <p>{body}</p>
            <Link className="d-btn d-btn--sm" to={`/next/org/${id}`}>
              {c.open}
              <Ic name="arrow" size="sm" flip />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
