/** RTV-58: reading the notice sender's sign of life. */
import { SUPPORT_NOTICES_ALIVE_KEY } from "@data-pulse-2/shared";

import { SupportNoticeLiveness } from "../../src/platform-support-sessions/support-notice.liveness";

const alive = (get: (key: string) => Promise<string | null>): Promise<boolean> => new SupportNoticeLiveness({ get }).isAlive();

describe("SupportNoticeLiveness", () => {
  const saved = process.env["SUPPORT_NOTICES_ENABLED"];
  beforeEach(() => { process.env["SUPPORT_NOTICES_ENABLED"] = "true"; });
  afterEach(() => {
    jest.useRealTimers();
    if (saved === undefined) delete process.env["SUPPORT_NOTICES_ENABLED"];
    else process.env["SUPPORT_NOTICES_ENABLED"] = saved;
  });

  it("is not alive while this API's own switch is off, whatever the key says", async () => {
    delete process.env["SUPPORT_NOTICES_ENABLED"];
    const get = jest.fn(async () => "1");
    expect(await alive(get)).toBe(false);
    expect(get).not.toHaveBeenCalled();
  });

  it("is alive only while the key is there", async () => {
    const get = jest.fn(async () => "1");
    expect(await alive(get)).toBe(true);
    expect(get).toHaveBeenCalledWith(SUPPORT_NOTICES_ALIVE_KEY);
    expect(await alive(async () => null)).toBe(false);
  });

  it("is not alive when Redis fails or does not answer in a second", async () => {
    expect(await alive(() => Promise.reject(new Error("down")))).toBe(false);
    jest.useFakeTimers();
    const slow = alive(() => new Promise(() => undefined));
    await jest.advanceTimersByTimeAsync(1000);
    expect(await slow).toBe(false);
  });
});
