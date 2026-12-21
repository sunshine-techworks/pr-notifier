import { describe, expect, it } from 'vitest'

import {
  checkInstallState,
  CLEAR_INSTALL_STATE_COOKIE,
  INSTALL_STATE_COOKIE_NAME,
  INSTALL_STATE_TTL_MS,
  issueInstallState,
} from './install-state'

const secret = 'test-secret'
const now = 1_700_000_000_000

describe('issueInstallState', () => {
  it('returns a cookie that carries the issued state', () => {
    const { state, setCookie } = issueInstallState(secret, now)

    expect(setCookie.startsWith(`${INSTALL_STATE_COOKIE_NAME}=${state};`)).toBe(true)
  })

  it('sets the cookie attributes that protect and scope it', () => {
    const { setCookie } = issueInstallState(secret, now)

    expect(setCookie).toContain('Max-Age=600')
    expect(setCookie).toContain('Path=/slack/oauth')
    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).toContain('Secure')
    expect(setCookie).toContain('SameSite=Lax')
  })

  it('issues a different state on every call', () => {
    expect(issueInstallState(secret, now).state).not.toBe(issueInstallState(secret, now).state)
  })

  it('throws when the secret is empty', () => {
    expect(() => issueInstallState('', now)).toThrow()
  })
})

describe('CLEAR_INSTALL_STATE_COOKIE', () => {
  it('expires the cookie with the same scoping attributes', () => {
    expect(CLEAR_INSTALL_STATE_COOKIE).toBe(
      `${INSTALL_STATE_COOKIE_NAME}=; Max-Age=0; Path=/slack/oauth; HttpOnly; Secure; SameSite=Lax`,
    )
  })
})

describe('checkInstallState', () => {
  it('returns ok when the cookie matches the query state', () => {
    const { state } = issueInstallState(secret, now)

    expect(checkInstallState(state, `${INSTALL_STATE_COOKIE_NAME}=${state}`, secret, now)).toEqual({
      ok: true,
    })
  })

  it('returns ok when the cookie is among several other cookies', () => {
    const { state } = issueInstallState(secret, now)
    const header = `a=1; ${INSTALL_STATE_COOKIE_NAME}=${state}; b=2`

    expect(checkInstallState(state, header, secret, now)).toEqual({ ok: true })
  })

  it('returns missing_state when the query state is undefined', () => {
    const { state } = issueInstallState(secret, now)

    expect(checkInstallState(undefined, `${INSTALL_STATE_COOKIE_NAME}=${state}`, secret, now))
      .toEqual({ ok: false, reason: 'missing_state' })
  })

  it('returns missing_state when the query state is empty', () => {
    expect(checkInstallState('', 'a=1', secret, now)).toEqual({
      ok: false,
      reason: 'missing_state',
    })
  })

  it('returns missing_cookie when the Cookie header is absent', () => {
    const { state } = issueInstallState(secret, now)

    expect(checkInstallState(state, undefined, secret, now)).toEqual({
      ok: false,
      reason: 'missing_cookie',
    })
  })

  it('returns missing_cookie when other cookies are present but not the state cookie', () => {
    const { state } = issueInstallState(secret, now)

    expect(checkInstallState(state, 'a=1; b=2', secret, now)).toEqual({
      ok: false,
      reason: 'missing_cookie',
    })
  })

  it('returns state_mismatch when the cookie holds a different valid state', () => {
    const first = issueInstallState(secret, now)
    const second = issueInstallState(secret, now)

    expect(
      checkInstallState(first.state, `${INSTALL_STATE_COOKIE_NAME}=${second.state}`, secret, now),
    ).toEqual({ ok: false, reason: 'state_mismatch' })
  })

  it('returns invalid_state when the state was signed with another secret', () => {
    const { state } = issueInstallState('other-secret', now)

    expect(checkInstallState(state, `${INSTALL_STATE_COOKIE_NAME}=${state}`, secret, now))
      .toEqual({ ok: false, reason: 'invalid_state' })
  })

  it('returns invalid_state when the state has expired', () => {
    const { state } = issueInstallState(secret, now)
    const later = now + INSTALL_STATE_TTL_MS + 1

    expect(checkInstallState(state, `${INSTALL_STATE_COOKIE_NAME}=${state}`, secret, later))
      .toEqual({ ok: false, reason: 'invalid_state' })
  })

  it('returns invalid_state when query state and cookie match but are not a signed state', () => {
    expect(checkInstallState('garbage', `${INSTALL_STATE_COOKIE_NAME}=garbage`, secret, now))
      .toEqual({ ok: false, reason: 'invalid_state' })
  })

  it('returns invalid_state when the secret is empty', () => {
    const { state } = issueInstallState(secret, now)

    expect(checkInstallState(state, `${INSTALL_STATE_COOKIE_NAME}=${state}`, '', now)).toEqual({
      ok: false,
      reason: 'invalid_state',
    })
  })
})
