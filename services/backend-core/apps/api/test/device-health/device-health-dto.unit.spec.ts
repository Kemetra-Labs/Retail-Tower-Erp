/**
 * RT-327: the closed heartbeat body (AD-DEVICE-001 D-1) and the policy change
 * body / channel path. Mirrors `pos-device-health.openapi.yaml`.
 */
import {
  ChannelParamSchema,
  HeartbeatReportSchema,
  PosVersionPolicyChangeSchema,
} from "../../src/device-health/dto";

const FULL = {
  app_version: "1.4.0",
  update_channel: "stable",
  update_state: "idle",
  pending_version: "1.4.1",
  schema_head: "0042_local_outbox",
  source_clock_at: "2026-10-21T10:00:00.000Z",
};

describe("HeartbeatReportSchema", () => {
  it("accepts a full beat and an empty one", () => {
    expect(HeartbeatReportSchema.safeParse(FULL).success).toBe(true);
    expect(HeartbeatReportSchema.safeParse({}).success).toBe(true);
  });

  it("accepts null where the contract allows it, as the same as omitting", () => {
    const nulls = {
      app_version: null,
      update_channel: null,
      update_state: null,
      pending_version: null,
      schema_head: null,
      source_clock_at: null,
    };
    expect(HeartbeatReportSchema.safeParse(nulls).success).toBe(true);
  });

  it.each(["device_id", "tenant_id", "store_id", "last_seen_at", "hostname", "anything"])(
    "refuses the unknown or identity key %s",
    (key) => {
      expect(HeartbeatReportSchema.safeParse({ ...FULL, [key]: "x" }).success).toBe(false);
    },
  );

  it.each([
    ["app_version", "1.4"],
    ["app_version", "1.4.0+build.5"],
    ["app_version", `1.4.0-${"a".repeat(30)}`],
    ["app_version", 14],
    ["update_channel", "beta"],
    ["update_state", "sleeping"],
    ["pending_version", "latest"],
    ["schema_head", "../etc/passwd"],
    ["schema_head", "x".repeat(65)],
    ["schema_head", ""],
    ["source_clock_at", "yesterday"],
    ["source_clock_at", 1_700_000_000],
  ])("refuses %s = %j", (key, value) => {
    expect(HeartbeatReportSchema.safeParse({ ...FULL, [key]: value }).success).toBe(false);
  });

  describe("RT-1312 F1: sale_queue", () => {
    const QUEUE = { pending: 3, dead_letter: 1, held_previous_pairing: 0, oldest_pending_at: "2026-11-10T09:00:00.000Z" };

    it("accepts a full queue, an empty one with no oldest time, and null as omitted", () => {
      expect(HeartbeatReportSchema.safeParse({ ...FULL, sale_queue: QUEUE }).success).toBe(true);
      const empty = { pending: 0, dead_letter: 0, held_previous_pairing: 0, oldest_pending_at: null };
      expect(HeartbeatReportSchema.safeParse({ ...FULL, sale_queue: empty }).success).toBe(true);
      expect(HeartbeatReportSchema.safeParse({ ...FULL, sale_queue: null }).success).toBe(true);
    });

    it.each([
      ["a missing count", { pending: 3, dead_letter: 1, oldest_pending_at: null }],
      ["a missing oldest time", { pending: 3, dead_letter: 1, held_previous_pairing: 0 }],
      ["a negative count", { ...QUEUE, pending: -1 }],
      ["a fractional count", { ...QUEUE, dead_letter: 1.5 }],
      ["a count over 1000000", { ...QUEUE, held_previous_pairing: 1_000_001 }],
      ["a count as a string", { ...QUEUE, pending: "3" }],
      ["an oldest time that is not an instant", { ...QUEUE, oldest_pending_at: "yesterday" }],
      ["an unknown key (no sale ids)", { ...QUEUE, sale_ids: ["s-1"] }],
    ])("refuses %s", (_why, queue) => {
      expect(HeartbeatReportSchema.safeParse({ ...FULL, sale_queue: queue }).success).toBe(false);
    });
  });

  describe("RT-1635: void_queue and return_queue", () => {
    const Q = { pending: 2, held_previous_pairing: 1 };

    it.each(["void_queue", "return_queue"])("accepts a %s with both counts, an empty one, and null as omitted", (key) => {
      expect(HeartbeatReportSchema.safeParse({ ...FULL, [key]: Q }).success).toBe(true);
      expect(HeartbeatReportSchema.safeParse({ ...FULL, [key]: { pending: 0, held_previous_pairing: 0 } }).success).toBe(true);
      expect(HeartbeatReportSchema.safeParse({ ...FULL, [key]: null }).success).toBe(true);
    });

    it.each([
      ["a missing count", { pending: 1 }],
      ["a negative count", { ...Q, pending: -1 }],
      ["a fractional count", { ...Q, held_previous_pairing: 0.5 }],
      ["a count over 1000000", { ...Q, pending: 1_000_001 }],
      ["a dead-letter count (not in the contract)", { ...Q, dead_letter: 0 }],
      ["an unknown key (no void ids)", { ...Q, void_ids: ["v-1"] }],
    ])("refuses %s", (_why, queue) => {
      expect(HeartbeatReportSchema.safeParse({ ...FULL, void_queue: queue }).success).toBe(false);
      expect(HeartbeatReportSchema.safeParse({ ...FULL, return_queue: queue }).success).toBe(false);
    });
  });

  describe("RT-1636: device_seq", () => {
    const SEQ = { pairing_floor: 100, last_issued: 105 };

    it("accepts a window, an empty window (floor = last_issued), and null as omitted", () => {
      expect(HeartbeatReportSchema.safeParse({ ...FULL, device_seq: SEQ }).success).toBe(true);
      expect(HeartbeatReportSchema.safeParse({ ...FULL, device_seq: { pairing_floor: 0, last_issued: 0 } }).success).toBe(true);
      expect(HeartbeatReportSchema.safeParse({ ...FULL, device_seq: null }).success).toBe(true);
    });

    it.each([
      ["a missing bound", { pairing_floor: 1 }],
      ["a negative floor", { ...SEQ, pairing_floor: -1 }],
      ["a fractional seq", { ...SEQ, last_issued: 105.5 }],
      ["a seq above the safe-integer range", { ...SEQ, last_issued: Number.MAX_SAFE_INTEGER + 1 }],
      ["last_issued below the floor", { pairing_floor: 10, last_issued: 9 }],
      ["an unknown key (no event ids)", { ...SEQ, sale_ids: ["s-1"] }],
    ])("refuses %s", (_why, seq) => {
      expect(HeartbeatReportSchema.safeParse({ ...FULL, device_seq: seq }).success).toBe(false);
    });
  });

  it("refuses a body that is not an object", () => {
    expect(HeartbeatReportSchema.safeParse([]).success).toBe(false);
    expect(HeartbeatReportSchema.safeParse("beat").success).toBe(false);
    expect(HeartbeatReportSchema.safeParse(null).success).toBe(false);
  });
});

describe("instants PostgreSQL cannot represent (a 400, never a 500 or a swallowed store)", () => {
  const UNREPRESENTABLE = ["0000-01-01T00:00:00Z", "2026-10-21T10:00:00+16:00", "2026-10-21T10:00:00-15:60", "2026-10-21T10:00:00+99:00"];
  const REPRESENTABLE = ["0001-01-01T00:00:00Z", "2026-10-21T10:00:00.123456+15:59", "2026-10-21T10:00:00-15:59", "9999-12-31T23:59:59Z"];
  const change = (minSupportedGraceUntil: string) => ({
    latestVersion: "1.5.0",
    recommendedVersion: "1.4.2",
    minSupportedVersion: "1.4.0",
    minSupportedGraceUntil,
    expectedRevision: null,
  });

  it.each(UNREPRESENTABLE)("refuses %s", (instant) => {
    expect(HeartbeatReportSchema.safeParse({ source_clock_at: instant }).success).toBe(false);
    expect(PosVersionPolicyChangeSchema.safeParse(change(instant)).success).toBe(false);
  });

  it.each(REPRESENTABLE)("accepts %s", (instant) => {
    expect(HeartbeatReportSchema.safeParse({ source_clock_at: instant }).success).toBe(true);
    expect(PosVersionPolicyChangeSchema.safeParse(change(instant)).success).toBe(true);
  });
});

describe("ChannelParamSchema", () => {
  it("accepts the three channels and nothing else", () => {
    for (const channel of ["lab", "canary", "stable"]) expect(ChannelParamSchema.safeParse(channel).success).toBe(true);
    for (const channel of ["beta", "Stable", "", "stable "]) expect(ChannelParamSchema.safeParse(channel).success).toBe(false);
  });
});

describe("PosVersionPolicyChangeSchema", () => {
  const BODY = {
    latestVersion: "1.5.0",
    recommendedVersion: "1.4.2",
    minSupportedVersion: "1.4.0",
    minSupportedGraceUntil: "2026-11-01T00:00:00.000Z",
    expectedRevision: null,
  };

  it("accepts a full change with a null or positive expectedRevision", () => {
    expect(PosVersionPolicyChangeSchema.safeParse(BODY).success).toBe(true);
    expect(PosVersionPolicyChangeSchema.safeParse({ ...BODY, expectedRevision: 3 }).success).toBe(true);
  });

  it.each(["latestVersion", "recommendedVersion", "minSupportedVersion", "minSupportedGraceUntil", "expectedRevision"])(
    "refuses a body missing %s",
    (key) => {
      const { [key as keyof typeof BODY]: _omitted, ...rest } = BODY;
      expect(PosVersionPolicyChangeSchema.safeParse(rest).success).toBe(false);
    },
  );

  it("refuses unknown keys, bad versions, a bad instant and a non-positive revision", () => {
    expect(PosVersionPolicyChangeSchema.safeParse({ ...BODY, note: "why" }).success).toBe(false);
    expect(PosVersionPolicyChangeSchema.safeParse({ ...BODY, latestVersion: "1.5" }).success).toBe(false);
    expect(PosVersionPolicyChangeSchema.safeParse({ ...BODY, minSupportedGraceUntil: "soon" }).success).toBe(false);
    expect(PosVersionPolicyChangeSchema.safeParse({ ...BODY, expectedRevision: 0 }).success).toBe(false);
    expect(PosVersionPolicyChangeSchema.safeParse({ ...BODY, expectedRevision: 1.5 }).success).toBe(false);
  });
});
