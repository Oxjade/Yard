import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { createFollowSync } from "./follow-sync"

/** An account on a server whose answers wait until the test lets them through. */
function account(following: string[] = []) {
  const list = new Set(following)
  const sent: string[] = []
  const waiting: { run: () => void; fail: () => void }[] = []
  const save = (id: string, on: boolean) => {
    sent.push(`${on ? "follow" : "unfollow"} ${id}`)
    return new Promise<void>((resolve, reject) => {
      waiting.push({ run: () => { if (on) list.add(id); else list.delete(id); resolve() }, fail: () => reject(new Error("offline")) })
    })
  }
  const settle = async (how: "run" | "fail" = "run") => {
    waiting.shift()?.[how]()
    await new Promise((r) => setImmediate(r))
  }
  return { list, sent, save, settle }
}

const never = () => assert.fail("nothing failed")

describe("follow taps", () => {
  it("keeps a follow tapped while the account's list was loading", async () => {
    const a = account(["b_old"])
    const follows = createFollowSync(a.save)
    const since = follows.now()
    const read = [...a.list] // the server read the list before the tap reached it
    void follows.change("b_new", true, never)
    assert.deepEqual(follows.merge(read, ["b_new", "b_old"], since), ["b_new", "b_old"], "while it is being saved")
    await a.settle()
    assert.deepEqual(follows.merge(read, ["b_new", "b_old"], since), ["b_new", "b_old"], "and once it is saved")
  })

  it("keeps an unfollow tapped while the list was loading", async () => {
    const a = account(["b_old"])
    const follows = createFollowSync(a.save)
    const since = follows.now()
    void follows.change("b_old", false, never)
    await a.settle()
    assert.deepEqual(follows.merge(["b_old"], [], since), [])
  })

  it("takes the account's list for everything else, and for taps saved before it was read", async () => {
    const a = account()
    const follows = createFollowSync(a.save)
    void follows.change("b_x", true, never)
    await a.settle()
    assert.deepEqual(follows.merge(["b_phone"], ["b_x"], follows.now()), ["b_phone"], "unfollowed since on another device")
  })

  it("sends quick taps one at a time, so the last one wins", async () => {
    const a = account()
    const follows = createFollowSync(a.save)
    void follows.change("b_x", true, never)
    void follows.change("b_x", false, never)
    assert.deepEqual(a.sent, ["follow b_x"])
    await a.settle()
    assert.deepEqual(a.sent, ["follow b_x", "unfollow b_x"])
    await a.settle()
    assert.deepEqual([...a.list], [])
  })

  it("sends nothing more when quick taps end where they started", async () => {
    const a = account()
    const follows = createFollowSync(a.save)
    for (const on of [true, false, true]) void follows.change("b_x", on, never)
    await a.settle()
    assert.deepEqual(a.sent, ["follow b_x"])
    assert.deepEqual([...a.list], ["b_x"])
  })

  it("says what the account still has when a change can't be saved", async () => {
    const a = account()
    const follows = createFollowSync(a.save)
    const failed: boolean[] = []
    void follows.change("b_x", true, (saved) => failed.push(saved))
    await a.settle("fail")
    assert.deepEqual(failed, [false])
  })

  it("sends nothing for an account that signed out", async () => {
    const a = account()
    const follows = createFollowSync(a.save)
    void follows.change("b_x", true, never)
    void follows.change("b_x", false, never)
    follows.clear()
    await a.settle()
    assert.deepEqual(a.sent, ["follow b_x"])
  })

  it("keeps the next account's tap apart from a save the last account left running", async () => {
    const a = account()
    const follows = createFollowSync(a.save)
    void follows.change("b_x", false, never) // signs out while this is on its way
    follows.clear()
    void follows.change("b_x", true, never)
    await a.settle()
    const since = follows.now()
    assert.deepEqual(a.sent, ["unfollow b_x", "follow b_x"], "the old save sends nothing for the new account")
    assert.deepEqual(follows.merge([], ["b_x"], since), ["b_x"], "the new tap is still being saved")
  })
})
