/** RTV-20 B5 — a till's Pricing Health states (spec 043 §6.4, §10.1). Pure. */
import { deviceHealthStates, type DeviceFacts, type StoreFacts } from "../../src/pricing/health/device-health";

const NOW = new Date("2026-12-10T12:00:00Z");
const store: StoreFacts = {
  headRevision: 7,
  criticalRevision: null,
  inEffectRevision: null,
  atRiskRevision: null,
  maxStalenessSeconds: 3600,
  now: NOW,
};
const current: DeviceFacts = {
  receivedRevision: 7,
  appliedRevision: 7,
  failedRevision: null,
  clockState: "anchored",
  lastCheckAt: new Date("2026-12-10T11:55:00Z"),
  rolledBackRecently: false,
};
const states = (device: Partial<DeviceFacts>, over: Partial<StoreFacts> = {}) =>
  deviceHealthStates({ ...current, ...device }, { ...store, ...over });

describe("deviceHealthStates", () => {
  it.each([
    ["on the current revision", {}, {}, ["applied"]],
    ["behind", { receivedRevision: 6, appliedRevision: 6 }, {}, ["pending"]],
    ["received but not applied", { appliedRevision: 6 }, {}, ["pending", "received"]],
    ["failed to apply a newer one", { appliedRevision: 6, receivedRevision: 6, failedRevision: 7 }, {}, ["pending", "failed"]],
    ["failed once, applied later", { failedRevision: 6 }, {}, ["applied"]],
    ["never applied", { receivedRevision: null, appliedRevision: null }, {}, ["never_applied"]],
    ["no revision reached the Store", { appliedRevision: null }, { headRevision: null }, ["never_applied"]],
    ["just inside the staleness bound", { lastCheckAt: new Date("2026-12-10T11:00:00Z") }, {}, ["applied"]],
    ["past it", { lastCheckAt: new Date("2026-12-10T10:59:59Z") }, {}, ["applied", "stale"]],
    ["never checked", { lastCheckAt: null }, {}, ["applied", "stale"]],
    ["suspect clock and a rollback", { clockState: "suspect", rolledBackRecently: true }, {}, ["applied", "clock_suspect", "clock_rolled_back"]],
    ["a critical revision it lacks", { appliedRevision: 5, receivedRevision: 5 }, { criticalRevision: 6 }, ["pending", "critical_not_applied"]],
    ["a critical revision it has", {}, { criticalRevision: 6 }, ["applied"]],
    ["a revision in effect it lacks", { appliedRevision: 6, receivedRevision: 6 }, { inEffectRevision: 7 }, ["pending", "missed_pre_delivery"]],
    ["nothing it lacks is in effect", { appliedRevision: 6, receivedRevision: 6 }, { inEffectRevision: 6 }, ["pending"]],
    ["an upcoming revision within warn lead it lacks", { appliedRevision: 6, receivedRevision: 6 }, { atRiskRevision: 7 }, ["pending", "pre_delivery_at_risk"]],
    ["an upcoming revision within warn lead it already applied", {}, { atRiskRevision: 7 }, ["applied"]],
    [
      "both an in-effect revision and a newer at-risk revision it lacks",
      { appliedRevision: 5, receivedRevision: 5 },
      { headRevision: 8, inEffectRevision: 6, atRiskRevision: 8 },
      ["pending", "missed_pre_delivery", "pre_delivery_at_risk"],
    ],
  ] as const)("%s", (_name, device, over, expected) => {
    expect(states(device, over)).toEqual(expected);
  });
});
