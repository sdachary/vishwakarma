import assert from 'node:assert'
import { describe, it } from 'node:test'

describe('sanity', () => {
  it('passes basic math', () => {
    assert.strictEqual(1 + 1, 2)
  })

  it('handles Promises', async () => {
    const val = await Promise.resolve(42)
    assert.strictEqual(val, 42)
  })
})
