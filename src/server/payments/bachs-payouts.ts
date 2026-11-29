import "server-only"
import {
  availableBalanceMinor,
  destinationBody,
  findPayoutByReference,
  parseBachsBanks,
  parseBachsDestination,
  parseBachsPayoutObject,
  payoutBody,
  type BachsBank,
  type BachsDestination,
  type BachsPayout,
} from "./bachs-payouts-core"
import { paymentsConfig, type BachsConfig } from "./config"
import { bachs, ProviderError } from "./providers"

/**
 * Bachs payouts over HTTP (bachs-payouts-core.ts has the shapes), through the same Bachs client,
 * key and error mapping as checkout (providers.ts `bachs`). Only the courier wallet top-ups use it
 * (src/server/shipping/courier-topup.ts). Every call must run OUTSIDE a database transaction.
 *
 * Errors: a ProviderError with `definitive` = Bachs read the request and refused it (nothing was
 * created). Anything else, a 409 included (an idempotency or duplicate-reference clash), leaves the
 * outcome unknown: the caller looks the payout up by its reference before sending anything again.
 */

export type BachsPayoutClient = {
  banks(country?: string): Promise<BachsBank[]>
  createDestination(input: { bankCode: string; accountNumber: string }): Promise<BachsDestination>
  destination(id: string): Promise<BachsDestination>
  createPayout(input: { destinationId: string; amountMinor: number; currency: string; reference: string; narration?: string }): Promise<BachsPayout>
  payout(id: string): Promise<BachsPayout>
  payoutByReference(reference: string): Promise<BachsPayout | null>
  availableMinor(currency?: string): Promise<number | null>
}

/** Reads a Bachs answer, turning a shape problem into an "unknown outcome" provider error. */
function read<T>(path: string, fn: () => T): T {
  try {
    return fn()
  } catch (e) {
    throw new ProviderError(`Bachs ${path}: ${e instanceof Error ? e.message : String(e)}`, false)
  }
}

export function bachsPayoutClient(cfg: BachsConfig): BachsPayoutClient {
  return {
    async banks(country = "NG") {
      const json = await bachs<unknown>(cfg, "GET", `/v1/reference/banks?country=${encodeURIComponent(country)}`, undefined, undefined, 10_000)
      return read("GET /v1/reference/banks", () => parseBachsBanks(json))
    },
    async createDestination(input) {
      const json = await bachs<unknown>(cfg, "POST", "/v1/payouts/destinations", destinationBody(input))
      return read("POST /v1/payouts/destinations", () => parseBachsDestination(json))
    },
    async destination(id) {
      const json = await bachs<unknown>(cfg, "GET", `/v1/payouts/destinations/${encodeURIComponent(id)}`, undefined, undefined, 10_000)
      return read("GET /v1/payouts/destinations", () => parseBachsDestination(json))
    },
    async createPayout(input) {
      const body = payoutBody(input)
      try {
        const json = await bachs<unknown>(cfg, "POST", "/v1/payouts", body, input.reference, 20_000)
        return read("POST /v1/payouts", () => parseBachsPayoutObject(json, input.currency))
      } catch (e) {
        // A 409 is a clash with an earlier request under the same key or reference: it may exist.
        if (e instanceof ProviderError && e.httpStatus === 409) throw new ProviderError(e.message, false, 409, e.code)
        throw e
      }
    },
    async payout(id) {
      const json = await bachs<unknown>(cfg, "GET", `/v1/payouts/${encodeURIComponent(id)}`, undefined, undefined, 10_000)
      return read("GET /v1/payouts/{id}", () => parseBachsPayoutObject(json))
    },
    async payoutByReference(reference) {
      const json = await bachs<unknown>(cfg, "GET", `/v1/payouts?reference=${encodeURIComponent(reference)}&limit=10`, undefined, undefined, 10_000)
      return read("GET /v1/payouts", () => findPayoutByReference(json, reference))
    },
    async availableMinor(currency = "NGN") {
      const json = await bachs<unknown>(cfg, "GET", "/v1/balances", undefined, undefined, 10_000)
      return read("GET /v1/balances", () => availableBalanceMinor(json, currency))
    },
  }
}

/** The client for this deployment's Bachs key, or null when Yard doesn't take payments with Bachs. */
export function configuredBachsPayouts(): BachsPayoutClient | null {
  const cfg = paymentsConfig()
  return cfg.provider === "bachs" && cfg.bachs ? bachsPayoutClient(cfg.bachs) : null
}
