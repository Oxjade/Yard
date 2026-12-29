import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { afterFailure, KEEP_MS, maskAddresses, maskEmail, postmarkProblem, resendProblem, whyNotSent } from "./failure"

const MIN = 60_000

describe("why an email didn't go out", () => {
  it("Resend: our key, our sender and our limit are told apart from a wrong address", () => {
    assert.equal(resendProblem(401, { name: "missing_api_key", message: "Missing API key in the authorization header." }), "account")
    assert.equal(resendProblem(403, { name: "invalid_api_key", message: "API key is invalid" }), "account")
    assert.equal(resendProblem(403, { name: "validation_error", message: "The yardstore.space domain is not verified. Please, add and verify your domain on https://resend.com/domains" }), "sender")
    assert.equal(resendProblem(403, { name: "validation_error", message: "You can only send testing emails to your own email address (owner@yard.test). To send emails to other recipients, please verify a domain at resend.com/domains, and change the `from` address to an email using this domain." }), "sender")
    assert.equal(resendProblem(422, { name: "invalid_from_address", message: "Invalid `from` field." }), "sender")
    assert.equal(resendProblem(429, { name: "daily_quota_exceeded", message: "You have reached your daily email sending quota." }), "quota")
    assert.equal(resendProblem(429, { name: "monthly_quota_exceeded", message: "You have reached your monthly email sending quota." }), "quota")
    assert.equal(resendProblem(429, { name: "rate_limit_exceeded", message: "Too many requests. You can only make 2 requests per second." }), "busy")
    assert.equal(resendProblem(422, { name: "validation_error", message: "Invalid `to` field. The email address needs to follow the `email@example.com` or `Name <email@example.com>` format." }), "address")
    assert.equal(resendProblem(422, { name: "missing_required_field", message: "Missing `subject` field." }), "content")
    for (const s of [500, 502, 503, 408]) assert.equal(resendProblem(s, null), "busy")
    assert.equal(resendProblem(409, { name: "concurrent_idempotent_requests" }), "busy")
  })

  it("Postmark: the same, by its own codes", () => {
    assert.equal(postmarkProblem(401, { ErrorCode: 10, Message: "No Account or Server API tokens were supplied" }), "account")
    assert.equal(postmarkProblem(422, { ErrorCode: 400, Message: "The 'From' address you supplied is not a Sender Signature" }), "sender")
    assert.equal(postmarkProblem(422, { ErrorCode: 405, Message: "You ran out of credits" }), "quota")
    assert.equal(postmarkProblem(422, { ErrorCode: 406, Message: "You tried to send to a recipient that has been marked as inactive." }), "address")
    assert.equal(postmarkProblem(422, { ErrorCode: 300, Message: "Invalid 'To' address: 'x'." }), "address")
    assert.equal(postmarkProblem(422, { ErrorCode: 300, Message: "Invalid 'From' address: 'x'." }), "sender")
    assert.equal(postmarkProblem(429, null), "busy")
    assert.equal(postmarkProblem(503, null), "busy")
  })

  it("an order email waits up to 72 hours, longer each time; a wrong address fails at once", () => {
    const order = (over: object) => afterFailure({ problem: "sender", transactional: true, attempts: 1, ageMs: 0, ...over })
    assert.deepEqual(order({ problem: "address" }), { fail: true })
    const waits = [1, 2, 3, 4, 5, 6, 7, 40].map((attempts) => order({ attempts }) as { fail: false; waitMs: number })
    assert.ok(waits.every((w) => !w.fail))
    for (let i = 1; i < waits.length; i++) assert.ok(waits[i].waitMs >= waits[i - 1].waitMs)
    assert.equal(waits[0].waitMs, MIN)
    for (const problem of ["account", "sender", "quota", "content", "busy"] as const) {
      assert.equal(order({ problem, attempts: 30, ageMs: KEEP_MS - 1 }).fail, false, problem)
      assert.equal(order({ problem, attempts: 30, ageMs: KEEP_MS }).fail, true, problem)
    }
  })

  it("other email keeps its few tries", () => {
    const other = (attempts: number, problem = "busy" as const) => afterFailure({ problem, transactional: false, attempts, ageMs: 0 })
    assert.equal(other(1).fail, false)
    assert.equal(other(5).fail, false)
    assert.equal(other(6).fail, true)
    assert.equal(afterFailure({ problem: "address", transactional: false, attempts: 1, ageMs: 0 }).fail, true)
  })

  it("the reason in plain words, for older rows too", () => {
    const why = (over: object) => whyNotSent({ status: "failed", problem: null, lastError: null, ...over })
    assert.equal(why({ status: "sent" }), null)
    assert.equal(why({ status: "pending" }), null, "just queued: nothing went wrong")
    assert.equal(why({ status: "pending", problem: "account", lastError: "resend 401: x" }), "The email service didn't accept Yard's account or key.")
    assert.equal(why({ status: "stub" }), "No email service is set up on the server.")
    assert.equal(why({ status: "suppressed", lastError: "address bounced or complained" }), "An earlier email to this address bounced or was reported as spam, so Yard stopped sending to it.")
    // Written before the problem was kept beside the error.
    assert.equal(why({ lastError: "resend 401: API key is invalid" }), "The email service didn't accept Yard's account or key.")
    assert.equal(why({ lastError: "resend 429: You have reached your daily email sending quota." }), "The email service's sending limit is used up.")
    assert.equal(why({ lastError: "postmark 422: The 'From' address you supplied is not a Sender Signature on your account." }), "The address Yard sends from isn't verified with the email service.")
    assert.equal(why({ lastError: "resend: TimeoutError" }), "The email service isn't answering.")
    assert.equal(why({ lastError: "The recipient address isn't valid." }), "The address isn't a valid email address.")
    assert.equal(why({ lastError: "email template x is missing url" }), "Yard couldn't write this email.")
  })

  it("never shows an address in full", () => {
    assert.equal(maskEmail("ada.obi@gmail.com"), "a•••@gmail.com")
    assert.equal(maskEmail("nonsense"), "•••")
    assert.equal(maskAddresses("only to your own email address (owner@yard.test). Verify"), "only to your own email address (o•••@yard.test). Verify")
  })
})
