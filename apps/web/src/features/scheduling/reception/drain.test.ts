import { describe, expect, it, vi } from "vitest"
import { createMoveQueue, type Move } from "./moves.ts"

const MOVE: Move = { id: "a", name: "Patient", to: "arrived" }

function queue(send: () => Promise<unknown>) {
  return createMoveQueue({
    send,
    onWaiting: () => undefined,
    onSent: () => undefined,
    onFailed: () => undefined,
  })
}

describe("sending what still waits before signing out", () => {
  it("sends the waiting step at once and reports that it arrived", async () => {
    const send = vi.fn(async () => undefined)
    const moves = queue(send)
    moves.add(MOVE)
    expect(await moves.drain()).toBe(true)
    expect(send).toHaveBeenCalledOnce()
  })

  it("reports a refusal, also of a step already on its way", async () => {
    const moves = queue(() => Promise.reject(new Error("offline")))
    moves.add(MOVE)
    void moves.flush()
    expect(await moves.drain()).toBe(false)
  })
})
