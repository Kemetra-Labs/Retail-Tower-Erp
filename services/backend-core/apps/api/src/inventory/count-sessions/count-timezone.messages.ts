/** What the activation readiness and the cut and approval refusals both say about time zones — Jira RTV-44. PURE. */
/** The ERPNext site's zone as far as a count may rely on it. */
export type SiteZone =
  | { readonly status: 'known'; readonly name: string; readonly since: Date }
  | { readonly status: 'unrecognised'; readonly name: string }
  | { readonly status: 'unreported' };

/** Where a wrong zone is corrected. A store on UTC most likely never had its zone chosen, so it is named first. */
export function zonesDifferMessage(store: string, storeZone: string, siteZone: string): string {
  const where =
    storeZone === 'UTC'
      ? "Set the store's time zone in the Admin Console store settings"
      : "Correct the wrong one: the store's in the Admin Console store settings, or ERPNext's in its System Settings";
  return `${store} is set to ${storeZone} and the ERPNext site to ${siteZone}, so ERPNext would order sales and the count wrongly. ${where}. Counting is possible 26 hours after the change.`;
}

export const SITE_ZONE_UNREPORTED_MESSAGE =
  'The ERPNext Connector has not reported the time zone of the ERPNext site in the last 15 minutes. Check that the Connector runs and is up to date, then try again.';

export function siteZoneUnrecognisedMessage(siteZone: string): string {
  return `The time zone of the ERPNext site, ${siteZone}, is not recognised. Choose an Area/City name, such as Africa/Cairo, in the ERPNext System Settings.`;
}
