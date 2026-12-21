import { randomBytes, timingSafeEqual } from 'node:crypto'

import { createSignedState, verifySignedState } from '@pr-notify/core'
import { z } from 'zod'

export const INSTALL_STATE_COOKIE_NAME = 'pr_notify_oauth_state'
export const INSTALL_STATE_TTL_MS = 10 * 60 * 1000

// SameSite=Lax is required: Slack returns to the callback with a cross-site top-level GET,
// which Lax cookies survive and Strict cookies do not.
const COOKIE_ATTRIBUTES = 'Path=/slack/oauth; HttpOnly; Secure; SameSite=Lax'

export const CLEAR_INSTALL_STATE_COOKIE =
  `${INSTALL_STATE_COOKIE_NAME}=; Max-Age=0; ${COOKIE_ATTRIBUTES}`

const installStateSchema = z.object({
  nonce: z.string().min(1),
  exp: z.number(),
})

export type InstallStateCheck =
  | { ok: true }
  | { ok: false; reason: 'missing_state' | 'missing_cookie' | 'state_mismatch' | 'invalid_state' }

/**
 * Issues a signed, expiring state and the cookie that binds it to the requesting browser.
 * The per-request nonce keeps every state unique even within the same millisecond.
 */
export function issueInstallState(
  secret: string,
  now: number,
): { state: string; setCookie: string } {
  const nonce = randomBytes(32).toString('base64url')
  const state = createSignedState({ nonce, exp: now + INSTALL_STATE_TTL_MS }, secret)
  const maxAgeSeconds = INSTALL_STATE_TTL_MS / 1000
  return {
    state,
    setCookie:
      `${INSTALL_STATE_COOKIE_NAME}=${state}; Max-Age=${maxAgeSeconds}; ${COOKIE_ATTRIBUTES}`,
  }
}

/**
 * Reads one cookie value from a raw Cookie header.
 */
function readCookie(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) {
    return undefined
  }
  const prefix = `${name}=`
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim()
    if (trimmed.startsWith(prefix)) {
      return trimmed.slice(prefix.length)
    }
  }
  return undefined
}

/**
 * Compares two strings in constant time.
 */
function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

/**
 * Confirms the callback's state matches the browser cookie and carries a valid, unexpired signature.
 * The cookie match proves the same browser started the flow; the signature proves we issued it.
 */
export function checkInstallState(
  queryState: string | undefined,
  cookieHeader: string | undefined,
  secret: string,
  now: number,
): InstallStateCheck {
  if (!queryState) {
    return { ok: false, reason: 'missing_state' }
  }

  const cookieState = readCookie(cookieHeader, INSTALL_STATE_COOKIE_NAME)
  if (!cookieState) {
    return { ok: false, reason: 'missing_cookie' }
  }

  if (!safeEqual(cookieState, queryState)) {
    return { ok: false, reason: 'state_mismatch' }
  }

  if (verifySignedState(queryState, secret, installStateSchema, now) === null) {
    return { ok: false, reason: 'invalid_state' }
  }

  return { ok: true }
}
