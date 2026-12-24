/** RTV-58: the support notice sweep's rules, sign of life and emails, without a database. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { supportNoticesEnabled, SUPPORT_NOTICES_ALIVE_KEY, SUPPORT_NOTICES_ALIVE_TTL_MS } from "@data-pulse-2/shared";

const redisSet = jest.fn();
const redisCtor = jest.fn();
jest.mock("ioredis", () => ({
  __esModule: true,
  default: class {
    constructor(...args: unknown[]) {
      redisCtor(...args);
    }
    set = redisSet;
    on = jest.fn();
    disconnect = jest.fn();
  },
}));

import { RedisSupportNoticeHeartbeat } from "../../src/platform-support-sessions/support-notice.heartbeat";
import {
  SUPPORT_NOTICE_JOB_NAME,
  SupportNoticeIncompleteError,
  SupportNoticeProcessor,
  type SupportNoticeProcessorDeps,
} from "../../src/platform-support-sessions/support-notice.processor";
import type { ClaimedNotice, DueNotice, SupportNoticeRepository, SupportNoticeTimes } from "../../src/platform-support-sessions/support-notice.repository";
import { renderSupportNoticeEmail, type SupportNoticeEmail } from "../../src/platform-support-sessions/support-notice.template";

const notice = (id: string, over: Partial<DueNotice> = {}): DueNotice => ({
  id,
  subject: "emergency",
  to: `${id}@shop.test`,
  shopName: "Nile Shop",
  staffName: "Sam",
  repair: false,
  canAct: true,
  recovery: null,
  ...over,
});
const due = (id: string): ClaimedNotice => ({ kind: "due", notice: notice(id) });

const NO_TIMES: SupportNoticeTimes = { failingSince: null, lastSent: null };
const at = (minute: number): Date => new Date(Date.UTC(2026, 0, 1, 0, minute));

function setup(queues: Record<string, ClaimedNotice[]>, over: Partial<SupportNoticeProcessorDeps> = {}) {
  const marked: string[] = [];
  const sent: SupportNoticeEmail[] = [];
  const lines: string[] = [];
  const repo: jest.Mocked<SupportNoticeRepository> = {
    isUsable: jest.fn(async () => true),
    listTenantIds: jest.fn(async () => Object.keys(queues)),
    claimNext: jest.fn(async (tenant: string) => queues[tenant]!.shift() ?? null),
    markSent: jest.fn(async (_tenant: string, id: string) => void marked.push(id)),
    recentTimes: jest.fn(async (_tenant: string) => NO_TIMES),
  };
  const beat = jest.fn(async () => undefined);
  const outcomes: string[] = [];
  const processor = new SupportNoticeProcessor({
    repo,
    mail: { real: true, send: async (m) => void sent.push(m) },
    heartbeat: { beat },
    enabled: true,
    record: (o) => void outcomes.push(o),
    log: (line) => void lines.push(JSON.stringify(line)),
    ...over,
  });
  return { processor, repo, beat, sent, marked, outcomes, lines, run: () => processor.process(SUPPORT_NOTICE_JOB_NAME) };
}

describe("RTV-58 support notice sweep", () => {
  it("is off unless SUPPORT_NOTICES_ENABLED is exactly true, and then touches nothing", async () => {
    expect([undefined, "", "1", "TRUE", "yes", " true "].map((v) => supportNoticesEnabled({ SUPPORT_NOTICES_ENABLED: v }))).toEqual([
      false, false, false, false, false, true,
    ]);
    const s = setup({ a: [due("1")] }, { enabled: false });
    expect(await s.run()).toMatchObject({ state: "off" });
    expect(s.repo.isUsable).not.toHaveBeenCalled();
    expect(s.beat).not.toHaveBeenCalled();
  });

  it("reaches the worker container through Compose, off by default", () => {
    const compose = readFileSync(resolve(__dirname, "../../../../docker-compose.prod.yml"), "utf8");
    const worker = /\n  worker:\n([\s\S]*?)\n  [a-z]/.exec(compose)![1];
    expect(worker).toContain("SUPPORT_NOTICES_ENABLED: ${SUPPORT_NOTICES_ENABLED:-}\n");
  });

  it("sends each tenant's notices, marks them sent and leaves a sign of life", async () => {
    const s = setup({ a: [due("1"), { kind: "skipped" }, due("2")], b: [due("3")] });
    expect(await s.run()).toEqual({ state: "swept", sent: 3, failed: 0, skipped: 1, failedTenants: 0 });
    expect(s.marked).toEqual(["1", "2", "3"]);
    expect(s.outcomes).toEqual(["sent", "skipped", "sent", "sent"]);
    expect(s.beat).toHaveBeenCalledTimes(1);
  });

  it("one refused address stops nothing, is not marked sent, and never appears in the log", async () => {
    const s = setup(
      { a: [due("1"), due("2")] },
      {
        mail: {
          real: true,
          send: async (m) => {
            if (m.to.startsWith("1@")) throw new Error("refused 1@shop.test");
          },
        },
      },
    );
    expect(await s.run()).toMatchObject({ sent: 1, failed: 1 });
    expect(s.marked).toEqual(["2"]);
    expect(s.beat).toHaveBeenCalledTimes(1);
    expect(s.lines.join()).toContain("send_failed");
    expect(s.lines.join()).not.toMatch(/@|Nile|Sam|refused/);
  });

  it.each([
    ["the table is not usable", (r: jest.Mocked<SupportNoticeRepository>) => r.isUsable.mockResolvedValue(false), "resolves"],
    ["a claim fails", (r: jest.Mocked<SupportNoticeRepository>) => r.claimNext.mockRejectedValueOnce(new Error("db")), "rejects"],
    ["a sent mark fails", (r: jest.Mocked<SupportNoticeRepository>) => r.markSent.mockRejectedValueOnce(new Error("db")), "rejects"],
  ])("leaves no sign of life when %s", async (_name, breakIt, ends) => {
    const s = setup({ a: [due("1")], b: [due("2")] });
    breakIt(s.repo);
    if (ends === "rejects") {
      await expect(s.run()).rejects.toThrow(SupportNoticeIncompleteError);
      expect(s.marked).toContain("2"); // the other tenant is still served
    } else {
      expect(await s.run()).toMatchObject({ state: "unusable" });
    }
    expect(s.beat).not.toHaveBeenCalled();
  });

  it("leaves no sign of life when the mail transport drops every mail", async () => {
    const s = setup({ a: [] }, { mail: { real: false, send: async () => undefined } });
    await s.run();
    expect(s.beat).not.toHaveBeenCalled();
  });

  it("a failed sign of life does not fail the sweep", async () => {
    const s = setup({ a: [due("1")] }, { heartbeat: { beat: async () => Promise.reject(new Error("redis://secret")) } });
    expect(await s.run()).toMatchObject({ sent: 1 });
    expect(s.lines.join()).not.toContain("secret");
  });

  it("starts no new send once the tick's time is used up", async () => {
    let now = 0;
    const s = setup(
      { a: [due("1"), due("2")], b: [due("3")] },
      { clock: () => now, mail: { real: true, send: async () => void (now += 60_000) } },
    );
    expect(await s.run()).toMatchObject({ sent: 1 });
    expect(s.beat).not.toHaveBeenCalled(); // tenant b was not reached
  });

  it.each<[string, SupportNoticeTimes, SupportNoticeTimes, boolean]>([
    ["nothing was tried", NO_TIMES, NO_TIMES, true],
    ["a notice is failing and none was sent", { failingSince: at(5), lastSent: null }, NO_TIMES, false],
    ["a notice is failing that is newer than the last sent one", { failingSince: at(5), lastSent: at(4) }, NO_TIMES, false],
    ["another shop's notice was sent since", { failingSince: at(5), lastSent: null }, { failingSince: null, lastSent: at(6) }, true],
    ["a newer notice fails in another shop", { failingSince: at(5), lastSent: at(6) }, { failingSince: at(7), lastSent: null }, false],
  ])("a tick with nothing due, when %s", async (_name, a, b, alive) => {
    const s = setup({ a: [], b: [] });
    s.repo.recentTimes.mockImplementation(async (tenant) => (tenant === "a" ? a : b));
    expect(await s.run()).toMatchObject({ sent: 0, failed: 0 });
    expect(s.beat).toHaveBeenCalledTimes(alive ? 1 : 0);
    expect(s.lines.join().includes("mail_down_no_sign_of_life")).toBe(!alive);
  });

  it("finishes the send in hand and claims nothing more once it is stopped", async () => {
    const s = setup({ a: [due("1"), due("2")], b: [due("3")] }, { mail: { real: true, send: async () => s.processor.stop() } });
    expect(await s.run()).toMatchObject({ sent: 1, failedTenants: 0 });
    expect(s.marked).toEqual(["1"]);
    expect(s.beat).not.toHaveBeenCalled();
  });

  it("the sign of life is the shared key with its time to live", async () => {
    process.env["REDIS_URL"] = "redis://localhost:6379";
    redisSet.mockResolvedValue("OK");
    const heartbeat = new RedisSupportNoticeHeartbeat();
    await heartbeat.beat();
    await heartbeat.beat();
    expect(redisCtor).toHaveBeenCalledTimes(1);
    expect(redisSet).toHaveBeenCalledWith(SUPPORT_NOTICES_ALIVE_KEY, "1", "PX", SUPPORT_NOTICES_ALIVE_TTL_MS);
    heartbeat.onModuleDestroy();
    delete process.env["REDIS_URL"];
  });
});

describe("RTV-58 support notice email", () => {
  it("names the shop and the staff member, in Arabic and English", () => {
    for (const subject of ["request", "emergency"] as const) {
      const mail = renderSupportNoticeEmail(notice("1", { subject }));
      for (const text of [mail.textBody, mail.htmlBody]) {
        expect(text.match(/Nile Shop/g)!.length).toBeGreaterThanOrEqual(2);
        expect(text.match(/Sam/g)).toHaveLength(2);
      }
      expect(mail.tags).toEqual({ template_id: "support-access.notice", subject });
    }
    expect(renderSupportNoticeEmail(notice("1", { subject: "suspension", staffName: null })).textBody).toContain("suspended the account of Nile Shop");
  });

  it("says whether support wants to view or to repair", () => {
    expect(renderSupportNoticeEmail(notice("1", { subject: "request" })).textBody).toContain("permission to view the account");
    expect(renderSupportNoticeEmail(notice("1", { subject: "request", repair: true })).textBody).toContain("make technical repairs");
  });

  it("does not send someone without the support page to it", () => {
    expect(renderSupportNoticeEmail(notice("1")).textBody).toContain("in the Retail Tower Console");
    const other = renderSupportNoticeEmail(notice("1", { canAct: false })).textBody;
    expect(other).not.toContain("Console");
    expect(other).toContain("If you are not the shop's owner");
  });

  it.each([
    ["recovery_started", true, ["started adding a new owner to Nile Shop", "at least 72 hours", "Any visit to it by you stops this"], "72 ساعة"],
    ["recovery_started", false, ["cancel it in the Retail Tower Console"], "ألغِ"],
    ["recovery_completed", true, ["Sam from Retail Tower support invited a new owner to Nile Shop", "Any visit to it by you stops this"], "دعوة"],
    ["recovery_accepted", false, ["A new owner joined Nile Shop", "contact Retail Tower support"], "انضم"],
  ] as const)("an owner recovery (%s, told as owner: %s) says what happens and how to stop it", (subject, toldAsOwner, english, arabic) => {
    const mail = renderSupportNoticeEmail(notice("1", { subject, recovery: { waitHours: 72, toldAsOwner } }));
    for (const text of english) expect(mail.textBody).toContain(text);
    expect(mail.textBody).toContain(arabic);
    expect(mail.textBody).not.toMatch(/suspended|@/);
  });

  it("works without a staff name, and carries no link", () => {
    const mail = renderSupportNoticeEmail(notice("1", { staffName: null }));
    expect(mail.textBody).toContain("A Retail Tower support staff member entered");
    expect(mail.textBody + mail.htmlBody).not.toMatch(/https?:|href/);
  });

  it("a name cannot add a line, a header, markup or a direction change", () => {
    const mail = renderSupportNoticeEmail(notice("1", { shopName: "A\r\nBcc: x@y.z \u202E<b>", staffName: "S".repeat(200) }));
    expect(mail.subject).not.toMatch(/[\r\n\u202E]/);
    expect(mail.htmlBody).toContain("&lt;b&gt;");
    expect(mail.htmlBody).not.toContain("<b>");
    expect(mail.textBody).not.toContain("S".repeat(81));
  });
});
