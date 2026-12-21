import { createHmac, timingSafeEqual } from 'node:crypto'

import type { z } from 'zod'

/**
 * Computes the base64url HMAC-SHA256 signature of the encoded payload.
 */
function sign(dataPart: string, secret: string): string {
  return createHmac('sha256', secret).update(dataPart).digest('base64url')
}

/**
 * Creates a tamper-evident state token of the form `<base64url(JSON)>.<base64url(HMAC)>`.
 * An empty secret is rejected because an empty HMAC key lets anyone forge a valid signature.
 */
export function createSignedState(
  payload: Readonly<Record<string, unknown>>,
  secret: string,
): string {
  if (secret.length === 0) {
    throw new Error('Cannot sign state with an empty secret')
  }
  const dataPart = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${dataPart}.${sign(dataPart, secret)}`
}

/**
 * Verifies the signature, shape and expiry of a state token.
 * Returns null on any failure so callers cannot distinguish (or leak) why a state was rejected.
 */
export function verifySignedState<T extends { exp: number }>(
  state: string,
  secret: string,
  schema: z.ZodType<T>,
  now: number = Date.now(),
): T | null {
  if (secret.length === 0) {
    return null
  }

  const parts = state.split('.')
  const [dataPart, signaturePart] = parts
  if (parts.length !== 2 || !dataPart || !signaturePart) {
    return null
  }

  const given = Buffer.from(signaturePart)
  const expected = Buffer.from(sign(dataPart, secret))
  // timingSafeEqual throws on unequal lengths
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return null
  }

  try {
    const json: unknown = JSON.parse(Buffer.from(dataPart, 'base64url').toString('utf8'))
    const parsed = schema.safeParse(json)
    if (!parsed.success || parsed.data.exp <= now) {
      return null
    }
    return parsed.data
  } catch {
    return null
  }
}
