import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  CLEAR_INSTALL_STATE_COOKIE,
  INSTALL_STATE_COOKIE_NAME,
  issueInstallState,
} from './install-state'

const mocks = vi.hoisted(() => ({
  getAuthorizationUrl: vi.fn((state: string) =>
    `https://slack.com/oauth/v2/authorize?state=${encodeURIComponent(state)}`
  ),
  exchangeCodeForToken: vi.fn(),
  registerInstallation: vi.fn(),
  emitMetric: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock('@pr-notify/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@pr-notify/core')>()
  return {
    ...actual,
    ConsoleLogger: class {
      info = mocks.logger.info
      warn = mocks.logger.warn
      error = mocks.logger.error
      debug = mocks.logger.debug
    },
    OAuthServiceImpl: class {
      getAuthorizationUrl = mocks.getAuthorizationUrl
      exchangeCodeForToken = mocks.exchangeCodeForToken
    },
    WorkspaceDaoImpl: vi.fn(),
    WorkspaceServiceImpl: class {
      registerInstallation = mocks.registerInstallation
    },
  }
})

vi.mock('../shared/metrics', () => ({ emitMetric: mocks.emitMetric }))
vi.mock('@aws-sdk/client-dynamodb', () => ({ DynamoDBClient: vi.fn() }))
vi.mock('@aws-sdk/lib-dynamodb', () => ({ DynamoDBDocumentClient: { from: vi.fn() } }))

const SECRET = 'test-state-secret'

/**
 * Imports a fresh handler module so it reads the env set by the test.
 */
async function loadHandler(secret: string) {
  vi.resetModules()
  vi.stubEnv('OAUTH_STATE_SECRET', secret)
  vi.stubEnv('SLACK_APP_ID', 'A123')
  return import('./handler')
}

/**
 * Builds an API Gateway event with only the fields the handler reads set to meaningful values.
 */
function buildEvent(
  path: string,
  options: {
    query?: Record<string, string>
    headers?: Record<string, string>
  } = {},
): APIGatewayProxyEvent {
  return {
    body: null,
    headers: { Host: 'example.com', ...options.headers },
    multiValueHeaders: {},
    httpMethod: 'GET',
    isBase64Encoded: false,
    path,
    pathParameters: null,
    queryStringParameters: options.query ?? null,
    multiValueQueryStringParameters: null,
    stageVariables: null,
    requestContext: {
      accountId: '123456789012',
      apiId: 'api',
      authorizer: undefined,
      protocol: 'HTTP/1.1',
      httpMethod: 'GET',
      identity: {
        accessKey: null,
        accountId: null,
        apiKey: null,
        apiKeyId: null,
        caller: null,
        clientCert: null,
        cognitoAuthenticationProvider: null,
        cognitoAuthenticationType: null,
        cognitoIdentityId: null,
        cognitoIdentityPoolId: null,
        principalOrgId: null,
        sourceIp: '127.0.0.1',
        user: null,
        userAgent: null,
        userArn: null,
      },
      path,
      stage: 'prod',
      requestId: 'req',
      requestTimeEpoch: 0,
      resourceId: 'res',
      resourcePath: path,
    },
    resource: path,
  }
}

/**
 * Reads a response header as a string, failing the test if it is absent or not a string.
 */
function headerOf(result: APIGatewayProxyResult, name: string): string {
  const value = result.headers?.[name]
  if (typeof value !== 'string') {
    throw new Error(`Expected string header ${name}`)
  }
  return value
}

describe('buildOAuthRedirectUri', () => {
  it('builds the callback URL from the host without a stage segment', async () => {
    const { buildOAuthRedirectUri } = await loadHandler(SECRET)

    // The custom domain base path mapping already serves the stage at the root,
    // so a /prod/ prefix would break the byte-match Slack requires.
    expect(buildOAuthRedirectUri('pr-notify-api.sunshinetech.com.au')).toBe(
      'https://pr-notify-api.sunshinetech.com.au/slack/oauth/callback',
    )
  })

  it('never includes a /prod/ stage prefix', async () => {
    const { buildOAuthRedirectUri } = await loadHandler(SECRET)

    expect(buildOAuthRedirectUri('pr-notify-api.sunshinetech.com.au')).not.toContain('/prod/')
  })

  it('works for an arbitrary self-hosted domain', async () => {
    const { buildOAuthRedirectUri } = await loadHandler(SECRET)

    expect(buildOAuthRedirectUri('pr-notify.example.com')).toBe(
      'https://pr-notify.example.com/slack/oauth/callback',
    )
  })
})

describe('handler', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  describe('authorize', () => {
    it('returns 302 with the state in Location and a matching Set-Cookie', async () => {
      const { handler } = await loadHandler(SECRET)

      const result = await handler(buildEvent('/slack/oauth/authorize'))

      expect(result.statusCode).toBe(302)
      const location = new URL(headerOf(result, 'Location'))
      const state = location.searchParams.get('state')
      expect(state).toBeTruthy()
      expect(headerOf(result, 'Set-Cookie')).toContain(`${INSTALL_STATE_COOKIE_NAME}=${state};`)
      expect(result.headers?.['Cache-Control']).toBe('no-store')
    })

    it('returns 500 and issues no redirect when the secret is empty', async () => {
      const { handler } = await loadHandler('')

      const result = await handler(buildEvent('/slack/oauth/authorize'))

      expect(result.statusCode).toBe(500)
      expect(result.headers?.['Location']).toBeUndefined()
      expect(result.headers?.['Set-Cookie']).toBeUndefined()
      expect(mocks.getAuthorizationUrl).not.toHaveBeenCalled()
    })
  })

  describe('callback', () => {
    it('returns 400 and skips the token exchange when state is missing', async () => {
      const { handler } = await loadHandler(SECRET)

      const result = await handler(buildEvent('/slack/oauth/callback', { query: { code: 'c' } }))

      expect(result.statusCode).toBe(400)
      expect(result.headers?.['Content-Type']).toBe('text/html')
      expect(result.headers?.['Set-Cookie']).toBe(CLEAR_INSTALL_STATE_COOKIE)
      expect(result.body).toContain('<a href="/slack/oauth/authorize">Start the install again</a>')
      expect(mocks.exchangeCodeForToken).not.toHaveBeenCalled()
      expect(mocks.emitMetric).toHaveBeenCalledWith(
        expect.objectContaining({
          metricName: 'OAuthStateRejected',
          dimensions: { Reason: 'missing_state' },
        }),
      )
    })

    it('returns 400 and skips the token exchange when the cookie is missing', async () => {
      const { handler } = await loadHandler(SECRET)
      const { state } = issueInstallState(SECRET, Date.now())

      const result = await handler(
        buildEvent('/slack/oauth/callback', { query: { code: 'c', state } }),
      )

      expect(result.statusCode).toBe(400)
      expect(mocks.exchangeCodeForToken).not.toHaveBeenCalled()
    })

    it('does not log state or cookie values when rejecting', async () => {
      const { handler } = await loadHandler(SECRET)
      const { state } = issueInstallState(SECRET, Date.now())

      await handler(buildEvent('/slack/oauth/callback', { query: { code: 'c', state } }))

      expect(JSON.stringify(mocks.logger.warn.mock.calls)).not.toContain(state)
    })

    it('exchanges the code and clears the cookie when state and cookie match', async () => {
      const { handler } = await loadHandler(SECRET)
      const { state } = issueInstallState(SECRET, Date.now())
      mocks.exchangeCodeForToken.mockResolvedValue({
        ok: true,
        accessToken: 'xoxb-token',
        teamId: 'T1',
        teamName: 'Team',
      })

      const result = await handler(
        buildEvent('/slack/oauth/callback', {
          query: { code: 'c', state },
          headers: { cookie: `x=1; ${INSTALL_STATE_COOKIE_NAME}=${state}` },
        }),
      )

      expect(mocks.exchangeCodeForToken).toHaveBeenCalledWith('c')
      expect(result.statusCode).toBe(302)
      expect(result.headers?.['Location']).toBe('https://slack.com/app_redirect?app=A123')
      expect(result.headers?.['Set-Cookie']).toBe(CLEAR_INSTALL_STATE_COOKIE)
    })

    it('reads the Cookie header regardless of casing', async () => {
      const { handler } = await loadHandler(SECRET)
      const { state } = issueInstallState(SECRET, Date.now())
      mocks.exchangeCodeForToken.mockResolvedValue({ ok: false, error: 'invalid_code' })

      await handler(
        buildEvent('/slack/oauth/callback', {
          query: { code: 'c', state },
          headers: { Cookie: `${INSTALL_STATE_COOKIE_NAME}=${state}` },
        }),
      )

      expect(mocks.exchangeCodeForToken).toHaveBeenCalledTimes(1)
    })
  })
})
