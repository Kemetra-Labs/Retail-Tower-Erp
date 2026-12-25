/** RTV-83 data layer: the member's own morning summary email choice. */
import { apiClient } from "@/generated/client";
import type { MorningBriefingSchema } from "@/generated/schema";

export type BriefingEmailChoice =
  MorningBriefingSchema.components["schemas"]["BriefingEmailChoice"];
export type BriefingEmailPreference =
  MorningBriefingSchema.components["schemas"]["BriefingEmailPreference"];

/** GET /api/v1/morning-briefing/email */
export async function consoleGetMorningBriefingEmail() {
  const { data, error, response } = await apiClient.GET("/api/v1/morning-briefing/email");
  return { status: response.status, data, error };
}

/** PUT /api/v1/morning-briefing/email */
export async function consoleSetMorningBriefingEmail(body: BriefingEmailChoice) {
  const { data, error, response } = await apiClient.PUT("/api/v1/morning-briefing/email", { body });
  return { status: response.status, data, error };
}
