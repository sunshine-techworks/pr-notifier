import { createHmac } from 'node:crypto'

import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { createSignedState, verifySignedState } from './oauth-state'

const schema = z.object({ nonce: z.string(), exp: z.number() })
const secret = 'test-secret'
const now = 1_000_000

/**
 * Builds a validly signed state from an arbitrary raw data part.
 */
function signRaw(dataPart: string, key: string): string {
  return `${dataPart}.${createHmac('sha256', key).update(dataPart).digest('base64url')}`
}

describe('createSignedState and verifySignedState', () => {
  it('returns the payload on a round trip', () => {
    const state = createSignedState({ nonce: 'abc', exp: now + 1000 }, secret)

    expect(verifySignedState(state, secret, schema, now)).toEqual({ nonce: 'abc', exp: now + 1000 })
  })

  it('returns null when the data part is tampered', () => {
    const state = createSignedState({ nonce: 'abc', exp: now + 1000 }, secret)
    const [, signature] = state.split('.')
    const forgedData = Buffer.from(JSON.stringify({ nonce: 'evil', exp: now + 1000 })).toString(
      'base64url',
    )

    expect(verifySignedState(`${forgedData}.${signature}`, secret, schema, now)).toBeNull()
  })

  it('returns null when the signature is tampered', () => {
    const state = createSignedState({ nonce: 'abc', exp: now + 1000 }, secret)
    const [data, signature] = state.split('.')
    const flipped = (signature?.startsWith('A') ? 'B' : 'A') + (signature ?? '').slice(1)

    expect(verifySignedState(`${data}.${flipped}`, secret, schema, now)).toBeNull()
  })

  it('returns null when the signature has the wrong length', () => {
    const state = createSignedState({ nonce: 'abc', exp: now + 1000 }, secret)

    expect(verifySignedState(`${state}AA`, secret, schema, now)).toBeNull()
  })

  it('returns null when verified with a different secret', () => {
    const state = createSignedState({ nonce: 'abc', exp: now + 1000 }, secret)

    expect(verifySignedState(state, 'other-secret', schema, now)).toBeNull()
  })

  it('returns null when the state has expired', () => {
    const state = createSignedState({ nonce: 'abc', exp: now + 1000 }, secret)

    expect(verifySignedState(state, secret, schema, now + 1001)).toBeNull()
  })

  it('returns null at the exact expiry instant', () => {
    const state = createSignedState({ nonce: 'abc', exp: now + 1000 }, secret)

    expect(verifySignedState(state, secret, schema, now + 1000)).toBeNull()
  })

  it('returns null when the state has no dot', () => {
    expect(verifySignedState('nodothere', secret, schema, now)).toBeNull()
  })

  it('returns null when the state has more than one dot', () => {
    const state = createSignedState({ nonce: 'abc', exp: now + 1000 }, secret)

    expect(verifySignedState(`${state}.extra`, secret, schema, now)).toBeNull()
  })

  it('returns null when the signed data is not JSON', () => {
    const state = signRaw(Buffer.from('not json').toString('base64url'), secret)

    expect(verifySignedState(state, secret, schema, now)).toBeNull()
  })

  it('returns null when the signed payload fails the schema', () => {
    const state = createSignedState({ nonce: 123, exp: now + 1000 }, secret)

    expect(verifySignedState(state, secret, schema, now)).toBeNull()
  })

  it('throws on create and returns null on verify when the secret is empty', () => {
    expect(() => createSignedState({ nonce: 'abc', exp: now + 1000 }, '')).toThrow()

    const forged = signRaw(
      Buffer.from(JSON.stringify({ nonce: 'abc', exp: now + 1000 })).toString('base64url'),
      '',
    )
    expect(verifySignedState(forged, '', schema, now)).toBeNull()
  })
})
