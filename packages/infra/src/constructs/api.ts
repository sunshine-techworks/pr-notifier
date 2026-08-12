import * as cdk from 'aws-cdk-lib'
import * as apigateway from 'aws-cdk-lib/aws-apigateway'
import * as acm from 'aws-cdk-lib/aws-certificatemanager'
import * as lambda from 'aws-cdk-lib/aws-lambda'
import * as ssm from 'aws-cdk-lib/aws-ssm'
import type { Construct } from 'constructs'

export interface ApiConstructProps {
  webhookIngestLambda: lambda.Function
  slackCommandsLambda: lambda.Function
  slackEventsLambda: lambda.Function
  slackOAuthLambda: lambda.Function
  githubOAuthLambda: lambda.Function
}

/** Custom domain the public API answers on. Hard-coded because Slack and
 * GitHub app config carry this URL too; changing it requires manual updates
 * on those providers and is intentionally not a runtime knob. */
const API_DOMAIN_NAME = 'pr-notify-api.sunshinetech.com.au'

/**
 * API Gateway construct for PR Notify
 *
 * Creates a REST API with routes for GitHub webhooks and Slack interactions,
 * fronted by a custom domain with TLS 1.2-only. The custom domain is required
 * because the default `<id>.execute-api.<region>.amazonaws.com` endpoint
 * permits TLS 1.0/1.1 negotiation for backward compatibility and AWS does not
 * expose a knob to disable it -- Slack's Marketplace review rejects that.
 */
export class ApiConstruct extends cdk.NestedStack {
  public readonly api: apigateway.RestApi

  constructor(scope: Construct, id: string, props: ApiConstructProps) {
    super(scope, id)

    // Cert ARN is provisioned manually because the sunshinetech.com.au DNS
    // is not in Route 53; ACM validation CNAMEs are added at the registrar
    // before deploy. Storing the ARN in SSM keeps the deploy declarative.
    const apiCertArn = ssm.StringParameter.fromStringParameterName(
      this,
      'ApiCertArnParam',
      '/pr-notify/api-cert-arn',
    )

    const apiCertificate = acm.Certificate.fromCertificateArn(
      this,
      'ApiCertificate',
      apiCertArn.stringValue,
    )

    // Create REST API as REGIONAL so the cert lives in the same region as
    // the API and there's no CloudFront layer in the request path.
    this.api = new apigateway.RestApi(this, 'PrNotifyApi', {
      restApiName: 'PR Notify API',
      description: 'API Gateway for PR Notify webhooks and Slack interactions',
      endpointConfiguration: {
        types: [apigateway.EndpointType.REGIONAL],
      },
      // RestApi.domainName creates both the DomainName resource and the
      // BasePathMapping that wires this API to it; no separate constructs
      // needed. TLS_1_2 here is what Slack's scanner verifies.
      domainName: {
        domainName: API_DOMAIN_NAME,
        certificate: apiCertificate,
        endpointType: apigateway.EndpointType.REGIONAL,
        securityPolicy: apigateway.SecurityPolicy.TLS_1_2,
      },
      deployOptions: {
        stageName: 'prod',
        // ERROR-only logging + dataTraceEnabled disabled keeps customer PII
        // out of CloudWatch. dataTraceEnabled logs full request/response
        // bodies (GitHub webhook payloads, Slack event payloads, OAuth
        // codes), which would be a privacy regression for any workspace
        // that installs the app. Lambda handlers still emit their own
        // structured logs separately for debugging.
        loggingLevel: apigateway.MethodLoggingLevel.ERROR,
        dataTraceEnabled: false,
        metricsEnabled: true,
      },
      // Enable CORS for Slack interactions
      defaultCorsPreflightOptions: {
        allowOrigins: apigateway.Cors.ALL_ORIGINS,
        allowMethods: ['POST', 'OPTIONS'],
      },
    })

    // GitHub webhook endpoint
    // POST /webhooks/github - receives webhook events from GitHub App
    const webhooksResource = this.api.root.addResource('webhooks')
    const githubWebhookResource = webhooksResource.addResource('github')
    githubWebhookResource.addMethod(
      'POST',
      new apigateway.LambdaIntegration(props.webhookIngestLambda, {
        // Use proxy integration for full request/response control
        proxy: true,
      }),
    )

    // Slack endpoints
    // POST /slack/commands - slash command handler
    // POST /slack/events - Events API handler
    // POST /slack/interactions - Block actions and interactive components
    const slackResource = this.api.root.addResource('slack')

    const slackCommandsResource = slackResource.addResource('commands')
    slackCommandsResource.addMethod(
      'POST',
      new apigateway.LambdaIntegration(props.slackCommandsLambda, {
        proxy: true,
      }),
    )

    const slackEventsResource = slackResource.addResource('events')
    slackEventsResource.addMethod(
      'POST',
      new apigateway.LambdaIntegration(props.slackEventsLambda, {
        proxy: true,
      }),
    )

    // Interactions endpoint uses the same events Lambda
    // Block actions and interactive components come through here
    const slackInteractionsResource = slackResource.addResource('interactions')
    slackInteractionsResource.addMethod(
      'POST',
      new apigateway.LambdaIntegration(props.slackEventsLambda, {
        proxy: true,
      }),
    )

    // OAuth endpoints for workspace installation
    // GET /slack/oauth/authorize - redirects to Slack's authorization page
    // GET /slack/oauth/callback - handles the redirect from Slack after authorization
    const slackOAuthResource = slackResource.addResource('oauth')

    const slackOAuthAuthorizeResource = slackOAuthResource.addResource('authorize')
    slackOAuthAuthorizeResource.addMethod(
      'GET',
      new apigateway.LambdaIntegration(props.slackOAuthLambda, {
        proxy: true,
      }),
    )

    const slackOAuthCallbackResource = slackOAuthResource.addResource('callback')
    slackOAuthCallbackResource.addMethod(
      'GET',
      new apigateway.LambdaIntegration(props.slackOAuthLambda, {
        proxy: true,
      }),
    )

    // --- Outputs ---

    // Public base URL clients should use. Always the custom domain.
    const publicBaseUrl = `https://${API_DOMAIN_NAME}`

    // The non-null assertion is safe: we passed `domainName` to RestApi above,
    // so CDK guarantees the DomainName resource exists on this.api.
    const customDomain = this.api.domainName
    if (!customDomain) {
      throw new Error('Expected RestApi.domainName to be defined when domainName prop is set')
    }

    new cdk.CfnOutput(this, 'ApiEndpoint', {
      value: publicBaseUrl,
      description: 'Public base URL for PR Notify API',
    })

    // DNS target the operator adds at the registrar as a CNAME for
    // pr-notify-api.sunshinetech.com.au -- regional API Gateways expose
    // domainNameAliasDomainName for this purpose.
    new cdk.CfnOutput(this, 'ApiCustomDomainCnameTarget', {
      value: customDomain.domainNameAliasDomainName,
      description: `CNAME target to set at the DNS registrar for ${API_DOMAIN_NAME}`,
    })

    new cdk.CfnOutput(this, 'GitHubWebhookUrl', {
      value: `${publicBaseUrl}/webhooks/github`,
      description: 'URL to configure in GitHub App webhook settings',
    })

    new cdk.CfnOutput(this, 'SlackCommandsUrl', {
      value: `${publicBaseUrl}/slack/commands`,
      description: 'URL to configure in Slack App slash command settings',
    })

    new cdk.CfnOutput(this, 'SlackEventsUrl', {
      value: `${publicBaseUrl}/slack/events`,
      description: 'URL to configure in Slack App Event Subscriptions',
    })

    new cdk.CfnOutput(this, 'SlackOAuthAuthorizeUrl', {
      value: `${publicBaseUrl}/slack/oauth/authorize`,
      description: 'URL for "Add to Slack" button',
    })

    new cdk.CfnOutput(this, 'SlackOAuthCallbackUrl', {
      value: `${publicBaseUrl}/slack/oauth/callback`,
      description: 'URL to configure as OAuth Redirect URL in Slack App',
    })

    // GitHub OAuth callback for verified account linking
    const githubResource = this.api.root.addResource('github')
    const githubOAuthResource = githubResource.addResource('oauth')
    const githubOAuthCallbackResource = githubOAuthResource.addResource('callback')
    githubOAuthCallbackResource.addMethod(
      'GET',
      new apigateway.LambdaIntegration(props.githubOAuthLambda, {
        proxy: true,
      }),
    )

    new cdk.CfnOutput(this, 'GitHubOAuthCallbackUrl', {
      value: `${this.api.url}github/oauth/callback`,
      description: 'URL to configure as Callback URL in GitHub App settings',
    })
  }
}
