import { describe, expect, it, vi } from "vitest"
import {
  isLeaving,
  registerPendingSend,
  registerUnsaved,
  signOutIfSafe,
} from "./unsaved.ts"

function attempt(answer: boolean) {
  const confirm = vi.fn(() => answer)
  const signOut = vi.fn()
  const sendFailed = vi.fn()
  return {
    confirm,
    signOut,
    sendFailed,
    run: () => signOutIfSafe({ confirm, signOut, sendFailed }),
  }
}

describe("signing out", () => {
  it("asks first while something is unsaved", async () => {
    const release = registerUnsaved(() => true)
    const stay = attempt(false)
    await stay.run()
    expect(stay.confirm).toHaveBeenCalledOnce()
    expect(stay.signOut).not.toHaveBeenCalled()
    expect(isLeaving()).toBe(false)
    release()
    const free = attempt(false)
    await free.run()
    expect(free.confirm).not.toHaveBeenCalled()
    expect(free.signOut).toHaveBeenCalledOnce()
  })

  it("sends waiting changes first and stays when one is refused", async () => {
    const order: string[] = []
    const release = registerPendingSend(async () => {
      order.push("send")
      return true
    })
    await signOutIfSafe({
      confirm: () => true,
      signOut: () => order.push("sign out"),
      sendFailed: () => undefined,
    })
    expect(order).toEqual(["send", "sign out"])
    release()
    const releaseFailing = registerPendingSend(async () => false)
    const failed = attempt(true)
    await failed.run()
    expect(failed.sendFailed).toHaveBeenCalledOnce()
    expect(failed.signOut).not.toHaveBeenCalled()
    releaseFailing()
  })

  it("says so and stays when the server never answers", async () => {
    vi.useFakeTimers()
    const release = registerPendingSend(() => new Promise<boolean>(() => {}))
    const sending: boolean[] = []
    const hung = attempt(true)
    const run = signOutIfSafe({
      confirm: hung.confirm,
      signOut: hung.signOut,
      sendFailed: hung.sendFailed,
      sending: (on) => sending.push(on),
      timeoutMs: 1000,
    })
    await vi.advanceTimersByTimeAsync(1000)
    await run
    expect(sending).toEqual([true, false])
    expect(hung.sendFailed).toHaveBeenCalledWith("silent")
    expect(hung.signOut).not.toHaveBeenCalled()
    release()
    vi.useRealTimers()
  })
})
