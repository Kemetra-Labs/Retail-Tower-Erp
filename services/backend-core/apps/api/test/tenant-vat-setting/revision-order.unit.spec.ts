/**
 * RT-1694 — revision ids of one tenant strictly increase (provisioning-feed.yaml 1.3.0-draft "Revision order and the
 * site fence"). Pure, no database.
 */
import { revisionIdAfter } from "../../src/tenant-vat-setting/vat-setting.service";

describe("RT-1694 revisionIdAfter (the site fence's revision order)", () => {
  const LATEST = "0190f0a0-0000-7000-8000-000000000005";

  it("takes the first draw with no latest revision", () => {
    expect(revisionIdAfter(null, () => "0190F0A0-0000-7000-8000-000000000001")).toBe("0190f0a0-0000-7000-8000-000000000001");
  });

  it("draws again until the id sorts after the latest", () => {
    const draws = ["0190f0a0-0000-7000-8000-000000000003", LATEST, "0190f0a0-0000-7000-8000-000000000009"];
    expect(revisionIdAfter(LATEST, () => draws.shift()!)).toBe("0190f0a0-0000-7000-8000-000000000009");
  });

  it("gives up rather than write an id out of order", () => {
    expect(() => revisionIdAfter(LATEST, () => LATEST)).toThrow(/no id after/);
  });
});
