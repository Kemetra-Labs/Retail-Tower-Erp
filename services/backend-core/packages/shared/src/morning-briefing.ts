/**
 * RTV-83 — `MORNING_BRIEFING_EMAIL_ENABLED`: only the exact string `true` turns the sending on. The
 * worker's sweep reads it to send; the API reads it to tell the member whether emails go out.
 */
export function morningBriefingEmailEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env["MORNING_BRIEFING_EMAIL_ENABLED"] ?? "").trim() === "true";
}
