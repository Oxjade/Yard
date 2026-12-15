import { beforeEach, describe, it } from "node:test"
import assert from "node:assert/strict"
import { clearCheckoutDraftFor, keepCheckoutDraftForRetry, readCheckoutDraft, writeCheckoutDraft, type CheckoutDraft } from "./draft"

/* The checkout draft around a payment: kept when the shopper leaves for the payment page, cleared
 * only by the confirmation of the checkout it was placed as. sessionStorage is faked in memory. */

const store = new Map<string, string>()
;(globalThis as unknown as { window: unknown }).window = {
  sessionStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
}

const draft = (owner: string, extra: Partial<CheckoutDraft> = {}) =>
  ({
    owner,
    step: 3,
    furthest: 3,
    contact: { name: "Ada", email: owner, phone: "08012345678" },
    address: { country: "NG", line1: "12 Allen Avenue", landmark: "Opposite the bank" },
    shipping: {},
    payment: { method: "card" },
    idempotencyKey: "key-1",
    ...extra,
  }) as unknown as CheckoutDraft

describe("checkout draft around a payment", () => {
  beforeEach(() => store.clear())

  it("keeps the form and drops the attempt key when leaving to pay", () => {
    writeCheckoutDraft(draft("ada@example.test"))
    keepCheckoutDraftForRetry("ada@example.test", "chk_1")
    const kept = readCheckoutDraft("ada@example.test")
    assert.equal(kept?.contact.phone, "08012345678")
    assert.equal(kept?.idempotencyKey, undefined)
    assert.equal(kept?.placedGroupId, "chk_1")
  })

  it("leaves another account's draft as it is", () => {
    writeCheckoutDraft(draft("bola@example.test"))
    keepCheckoutDraftForRetry("ada@example.test", "chk_1")
    const other = readCheckoutDraft("bola@example.test")
    assert.equal(other?.idempotencyKey, "key-1")
    assert.equal(other?.placedGroupId, undefined)
  })

  it("is cleared by the confirmation of the checkout it was placed as", () => {
    writeCheckoutDraft(draft("ada@example.test"))
    keepCheckoutDraftForRetry("ada@example.test", "chk_1")
    clearCheckoutDraftFor("chk_1")
    assert.equal(readCheckoutDraft("ada@example.test"), null)
  })

  it("is not cleared by an older checkout's confirmation", () => {
    writeCheckoutDraft(draft("ada@example.test"))
    keepCheckoutDraftForRetry("ada@example.test", "chk_2")
    clearCheckoutDraftFor("chk_1")
    assert.notEqual(readCheckoutDraft("ada@example.test"), null)
  })

  it("is not cleared once the shopper edits it again", () => {
    writeCheckoutDraft(draft("ada@example.test"))
    keepCheckoutDraftForRetry("ada@example.test", "chk_1")
    const edited: CheckoutDraft = { ...readCheckoutDraft("ada@example.test")!, idempotencyKey: "key-2" }
    delete edited.placedGroupId
    writeCheckoutDraft(edited)
    clearCheckoutDraftFor("chk_1")
    assert.equal(readCheckoutDraft("ada@example.test")?.idempotencyKey, "key-2")
  })
})
