import { describe, expect, it } from 'vitest'

import { buildOAuthRedirectUri } from './handler'

describe('buildOAuthRedirectUri', () => {
  it('builds the callback URL from the host without a stage segment', () => {
    // Regression guard: the original code injected /${stage}/ (e.g. /prod/),
    // which is correct for the raw execute-api URL but wrong for the custom
    // domain whose base path mapping already serves the stage at the root.
    const uri = buildOAuthRedirectUri('pr-notify-api.sunshinetech.com.au')

    expect(uri).toBe('https://pr-notify-api.sunshinetech.com.au/slack/oauth/callback')
  })

  it('never includes a /prod/ stage prefix', () => {
    const uri = buildOAuthRedirectUri('pr-notify-api.sunshinetech.com.au')

    expect(uri).not.toContain('/prod/')
  })

  it('works for an arbitrary self-hosted domain', () => {
    const uri = buildOAuthRedirectUri('pr-notify.example.com')

    expect(uri).toBe('https://pr-notify.example.com/slack/oauth/callback')
  })
})
