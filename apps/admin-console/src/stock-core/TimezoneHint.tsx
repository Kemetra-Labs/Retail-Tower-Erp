import { formatDateTime, useT } from "@/i18n";
import type { CountTimezoneDetails } from "@/lib/count-session-queries";

/** Machine names, kept left to right in an Arabic sentence. */
function Zone({ name }: Readonly<{ name: string }>): React.JSX.Element {
  return <bdi dir="ltr">{name}</bdi>;
}

/** The two time zones as they are set (RTV-44); without the store's, only ERPNext's. */
export function ZonePair({
  store,
  site,
}: Readonly<{ store: string | null; site: string }>): React.JSX.Element {
  const t = useT();
  return (
    <span data-testid="count-zones">
      {store === null
        ? t.rich("counts.zone.site", { site: <Zone name={site} /> })
        : t.rich("counts.zone.pair", { store: <Zone name={store} />, site: <Zone name={site} /> })}
    </span>
  );
}

/**
 * RTV-44: why the time zones refuse a Count Cut or an approval, and what to do. Both consoles show
 * it under the refusal. A store on UTC most likely never had its zone chosen, so it is named first.
 */
export function TimezoneHint({
  zones,
}: Readonly<{ zones: CountTimezoneDetails }>): React.JSX.Element {
  const t = useT();
  const { reason, storeTimezone: store, siteTimezone: site, retryAt } = zones;
  const recount = reason === "zones_differ" || reason === "zone_changed";
  return (
    <div data-testid="count-timezone">
      {site === null ? null : (
        <p>
          <ZonePair store={store} site={site} />
        </p>
      )}
      {reason === "site_zone_unreported" ? <p>{t("counts.zone.unreported")}</p> : null}
      {reason === "site_zone_unrecognised" ? <p>{t("counts.zone.unrecognised")}</p> : null}
      {reason === "zones_differ" ? (
        <p>{t(store === "UTC" ? "counts.zone.fixStore" : "counts.zone.fixEither")}</p>
      ) : null}
      {reason === "zone_changed" ? <p>{t("counts.zone.changed")}</p> : null}
      {retryAt === null ? null : (
        <p>
          <strong>
            {t("counts.zone.retryAt", { time: formatDateTime(retryAt, { timeZone: store }) })}
          </strong>
        </p>
      )}
      {reason === "clock_change_hour" ? <p>{t("counts.zone.clock")}</p> : null}
      {recount ? <p>{t("counts.zone.recount")}</p> : null}
    </div>
  );
}
