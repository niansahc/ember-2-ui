import { describe, it, expect } from 'vitest'
import { claimModelReply } from './modelReplyOrder.js'

describe('claimModelReply', () => {
  it('accepts the newest request', () => {
    const isNewest = claimModelReply()
    expect(isNewest()).toBe(true)
  })
  it('rejects an older request once a newer one is sent', () => {
    const older = claimModelReply()
    const newer = claimModelReply()
    expect(older()).toBe(false)
    expect(newer()).toBe(true)
  })
})
