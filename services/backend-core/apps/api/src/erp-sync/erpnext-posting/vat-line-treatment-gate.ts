/**
 * RTV-133: VAT per product. Only the exact text `true` in `RT_VAT_LINE_TREATMENT_ENABLED` turns it on, for the whole
 * deployment; unset is off. While it is off the category of each line is kept (0194) but nothing shows it: not the
 * posting feed, a re-resolve or the "VAT registered" setting.
 *
 * Before it goes on: the Connector that posts a line by its category (RTV-134), the Console part (RTV-135) and an
 * accountant's review. An older Connector ignores the field without an error and posts every line at the standard rate,
 * and a posted document is final. Then run the Connector's VAT step (`ensure_vat`) on every site whose VAT is on and
 * check that its `lineTemplates` is empty: nothing brings a site that already took its last VAT revision up to date by
 * itself, and there the first zero-rated or exempt sale would hold all posting. Last, turn it on only when no sale of a
 * shop with VAT on waits for the Connector's answer: one already posted at 14% whose answer was lost is offered again
 * with its category, and a zero-rated or exempt line then stops it for reconciliation. Read per request.
 */
export function isVatLineTreatmentEnabled(): boolean {
  return process.env["RT_VAT_LINE_TREATMENT_ENABLED"] === "true";
}
