/**
 * RTV-82 data layer: the typed wrapper over `consoleListUnusualResults`, the stores whose last
 * full day is out of pattern. The server judges; the Console only shows its figures.
 */
import { apiClient } from "@/generated/client";
import type { ConsoleUnusualResultsSchema } from "@/generated/schema";

type Schemas = ConsoleUnusualResultsSchema.components["schemas"];

export type UnusualResults = Schemas["ConsoleUnusualResults"];
export type UnusualKind = UnusualResults["stores"][number]["findings"][number]["kind"];

/** GET /api/v1/unusual-results, for one store or every store the member may read. */
export async function consoleListUnusualResults(query: { store_id?: string }) {
  const { data, error, response } = await apiClient.GET("/api/v1/unusual-results", {
    params: { query },
  });
  return { status: response.status, data, error };
}
