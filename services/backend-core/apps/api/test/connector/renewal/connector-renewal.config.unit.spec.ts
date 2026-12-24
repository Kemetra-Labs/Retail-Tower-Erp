/** RTV-119 — the renewal switch is off by default, and an invalid lead time is the default. */
import { connectorRenewalEnabled, connectorRenewalLeadDays } from "../../../src/connector/connector-renewal.config";

describe("RTV-119 — renewal configuration", () => {
  it("only `true` turns it on", () => {
    for (const value of ["true", " TRUE "]) expect(connectorRenewalEnabled({ CONNECTOR_SELF_RENEWAL_ENABLED: value })).toBe(true);
    for (const value of [undefined, "", "1", "yes", "on", "false"]) {
      expect(connectorRenewalEnabled({ CONNECTOR_SELF_RENEWAL_ENABLED: value })).toBe(false);
    }
  });

  it("takes 1 to 60 days, else 21", () => {
    for (const [value, days] of [["1", 1], ["60", 60], [" 30 ", 30]] as const) {
      expect(connectorRenewalLeadDays({ CONNECTOR_SELF_RENEWAL_LEAD_DAYS: value })).toBe(days);
    }
    for (const value of [undefined, "", "0", "61", "-1", "1.5", "90", "soon"]) {
      expect(connectorRenewalLeadDays({ CONNECTOR_SELF_RENEWAL_LEAD_DAYS: value })).toBe(21);
    }
  });
});
