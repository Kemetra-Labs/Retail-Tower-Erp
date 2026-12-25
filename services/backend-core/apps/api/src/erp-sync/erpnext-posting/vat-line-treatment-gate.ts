/**
 * RTV-133: VAT per product. Only the exact text `true` in `RT_VAT_LINE_TREATMENT_ENABLED` turns it on, for the whole
 * deployment; unset is off. While it is off the category of each line is kept (0195) but nothing shows it: not the
 * posting feed, a re-resolve or the "VAT registered" setting.
 *
 * Before it goes on: the Connector that posts a line by its category (RTV-134), the Console part (RTV-135) and an
 * accountant's review. An older Connector ignores the field without an error and posts every line at the standard rate,
 * and a posted document is final. Read per request.
 */
export function isVatLineTreatmentEnabled(): boolean {
  return process.env["RT_VAT_LINE_TREATMENT_ENABLED"] === "true";
}
