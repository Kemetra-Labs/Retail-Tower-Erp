/**
 * RTV-95: the spending stop of the trial. It stands between the gateway and the provider and counts each
 * call at its highest possible price BEFORE the call, so the call that could pass the cap is never sent.
 * After the call the provider's own token counts replace that estimate; a call whose outcome is unknown
 * (timeout, network, provider fault) keeps it.
 */
import type { ModelProviderPort, ModelRequest, ModelResult, ModelUsage } from "../../../../../src/ai/ports/model-provider.port";
import { estimateInputTokens } from "../../../../../src/ai/token-estimate";

export interface TokenPrice {
  readonly inputUsdPerMillion: number;
  readonly outputUsdPerMillion: number;
}

/** Why the run cannot go on: the cap, a key or balance the provider refuses, or a request it calls wrong. */
export type Stop = { readonly reason: "cap" | "auth" | "bad_request"; readonly detail: string };

const costOf = (price: TokenPrice, input: number, output: number): number =>
  (input * price.inputUsdPerMillion + output * price.outputUsdPerMillion) / 1_000_000;

export const highestCost = (price: TokenPrice, request: ModelRequest): number =>
  costOf(price, estimateInputTokens(request), request.route.maxOutputTokens);

const usageOf = (result: ModelResult): ModelUsage | undefined => ("usage" in result ? result.usage : undefined);

/** What a finished call cost, or null when the provider did not say. */
function reportedCost(price: TokenPrice, result: ModelResult): number | null {
  if (result.kind === "rejected_input") return 0;
  if (result.kind === "unavailable") return result.cause === "rate_limited" || result.cause === "auth" ? 0 : null;
  const usage = usageOf(result);
  return usage?.inputTokens === undefined || usage.outputTokens === undefined ? null : costOf(price, usage.inputTokens, usage.outputTokens);
}

export class TrialMeter implements ModelProviderPort {
  readonly providerKey: string;
  calls = 0;
  spentUsd = 0;
  stop: Stop | undefined;
  /** The outcome of the call in progress or just finished; the runner clears it before each question. */
  last: ModelResult | undefined;

  constructor(
    private readonly inner: ModelProviderPort,
    private readonly price: TokenPrice,
    private readonly capUsd: number,
  ) {
    this.providerKey = inner.providerKey;
  }

  async generate(request: ModelRequest, signal: AbortSignal): Promise<ModelResult> {
    const highest = highestCost(this.price, request);
    if (this.stop === undefined && this.spentUsd + highest > this.capUsd) {
      this.stop = { reason: "cap", detail: `the next call could pass the cap of $${this.capUsd}` };
    }
    if (this.stop !== undefined) return { kind: "unavailable", cause: "disabled" };
    this.calls += 1;
    this.spentUsd += highest;
    let result: ModelResult;
    try {
      result = await this.inner.generate(request, signal);
    } catch (error) {
      // The adapter's own error: status, error type and request id only, never a body or the key.
      this.stop = { reason: "bad_request", detail: error instanceof Error ? error.message : "unknown error" };
      throw error;
    }
    this.last = result;
    this.spentUsd += (reportedCost(this.price, result) ?? highest) - highest;
    if (result.kind === "unavailable" && result.cause === "auth") {
      this.stop = { reason: "auth", detail: "the provider refused the key, or the account has no credit" };
    }
    return result;
  }
}
