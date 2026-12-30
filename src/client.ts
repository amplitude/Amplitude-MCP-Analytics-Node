import { MCPAnalyticsConfig } from './config.js';
import {
  createServerContext,
  getCurrentContext,
  setIdentity as setIdentityOnCtx,
  setRationale as setRationaleOnCtx,
} from './context/index.js';
import type { ClientInfoResolver, IdentityResolver, McpServerContext, McpTenant, McpToolContext, McpToolMeta, SetIdentityInput } from './context/types.js';
import { clientNameSource, readClientIdentity, selectClientIdentity } from './context/client-attribution.js';
import { buildServerContext, resolveTransport } from './core/build-context.js';
import type { PrivacyConfig } from './core/privacy.js';
import {
  TrackingProxy,
  installTrackCounter,
  installTrackHook,
  registerExitHook,
  settleUnflushedCount,
} from './core/delivery/index.js';
import {
  type CallToolResult,
  lookupRegisteredTool,
  type McpExtra,
  type McpServerLike,
  readRequest,
  type ToolHandler,
  type ToolResult,
} from './core/mcp.js';
import { installModelToolParam } from './core/model-tool-param.js';
import { installRationaleToolParam } from './core/rationale-tool-param.js';
import { byteSize } from './core/serialize.js';
import {
  currentServerScope,
  installServerScopeDispatch,
  type ServerScope,
} from './core/server-scope.js';
import { installInitializeHook } from './core/initialize-hook.js';
import { installElicitationHook } from './core/elicitation-hook.js';
import { installToolCallHook, wasToolCallDispatched } from './core/tool-call-hook.js';
import { classifyPreDispatchRejection } from './core/tool-call-rejection.js';
import { installToolsListHook } from './core/tools-list-hook.js';
import {
  createFeedbackHandler,
  registerFeedbackToolOnServer,
  type CreateFeedbackToolHandlerOptions,
  type FeedbackToolDependencies,
  type RegisterFeedbackToolOptions,
} from './core/feedback-tool.js';
import { buildToolError, classifyError, toolErrorResult, type ToolErrorInput } from './errors.js';
import { ConfigurationError } from './exceptions.js';
import {
  emitElicitationCompleted,
  emitSessionEnded,
  emitSessionInitialized,
  emitToolCallRejected,
  emitToolsListed,
} from './tracking/events/index.js';
import { trackServerEvent } from './tracking/track-server-event.js';
import { trackToolEvent } from './tracking/track-tool-event.js';
import type { TrackEventOptions } from './tracking/types.js';
import { instrumentTool as instrumentToolFactory } from './tracking/instrument-tool.js';
import type { AmplitudeClientLike, AmplitudeEvent } from './types.js';
import { getLogger } from './utils/logger.js';
import { isBundlerEnvironment, tryRequire } from './utils/resolve-module.js';

/** Marks a server whose `connect` we've already wrapped, to stay idempotent. */
const INSTRUMENTED = Symbol.for('amplitude.mcp.instrumented');
const FIXED_REJECTION_MESSAGE = 'Tool call rejected before the tool ran';

function recordHandshakeClient(ctx: McpServerContext, clientInfo: unknown): void {
  ctx.client = {
    ...ctx.client,
    ...selectClientIdentity(
      readClientIdentity(clientInfo, 'handshake'),
      readClientIdentity(ctx.client, clientNameSource(ctx.client)),
    ),
  };
}

/**
 * Per-connection options for `instrumentServer()`. The identity fields sit at
 * the server-identity step of the fallback chain. Scoped to THIS server
 * binding: hosts that build one `McpServer` per request can safely pass
 * per-request values — concurrent bindings do not overwrite each other.
 */
export interface InstrumentServerOptions {
  userId?: string;
  deviceId?: string;
  tenant?: McpTenant;
  /** How subjects authenticate to this server (e.g. `'oauth'`). Emitted as
   *  `[MCP] Auth Type` on every event derived from the server scope. */
  authType?: string;
  /**
   * MCP client info when the host resolves it out-of-band (e.g. from an
   * OAuth client registration or a per-session cache). Bound once for this
   * binding; the handshake `clientInfo` and {@link resolveClientInfo} win over
   * it. Prefer {@link resolveClientInfo} on a per-request server, since a value
   * bound here is fixed for the binding's lifetime.
   */
  client?: { name?: string; version?: string; userAgent?: string };
  /**
   * Resolve MCP client info per request, from the request's own OAuth claims or
   * headers. This is the hook for supplying a client **name** on a transport
   * where the `initialize` handshake and the later requests are served by
   * different server instances (stateless Streamable HTTP, serverless): the
   * protocol carries `clientInfo` only on `initialize`, so there is nothing on
   * a `tools/call` to read it from.
   *
   * Wins over every SDK-derived source. Return `undefined`, or only the fields
   * you know, to fall through for the rest.
   *
   * @example Client name from a verified token claim
   * ```typescript
   * analytics.instrumentServer(server, {
   *   resolveClientInfo: ({ authInfo }) => ({ name: authInfo?.client_name as string }),
   * });
   * ```
   */
  resolveClientInfo?: ClientInfoResolver;
  /**
   * Resolve subject identity per request. The callback receives the request's
   * MCP `authInfo`; consumers may also consult their own trusted application or
   * request-local context. This uses the same resolver contract as
   * `instrumentTool` and wins over the static identity fields above.
   */
  resolveIdentity?: IdentityResolver;
  /**
   * Correlation session id when the host manages sessions itself (e.g. an
   * `Mcp-Session-Id` header validated against an external session store).
   * Events emit its SHA-256 digest as `[MCP] Session ID` and as the value
   * after `session-id:` in the fallback `user_id`. A session id carried by the
   * transport still wins when present.
   */
  sessionId?: string;
  /**
   * Negotiated MCP protocol version when the host tracks it out-of-band
   * (e.g. a per-session cache for legacy clients that only send the
   * `MCP-Protocol-Version` header on initialize). The per-request header /
   * `_meta` value still wins when present.
   */
  protocolVersion?: string;
  /**
   * Custom enrichment attached to the server scope. These key/value pairs are
   * emitted as event properties on every event derived from this server —
   * including the default connection events (`[MCP] Session Initialized` /
   * `[MCP] Session Ended` / `[MCP] Tools Listed`). On collision the SDK's
   * per-event outcome values win; avoid `[MCP] `-prefixed keys, which are
   * reserved for SDK-derived properties.
   */
  extra?: Record<string, unknown>;
}

export interface AmplitudeMCPAnalyticsOptions {
  /** Logical name of the MCP server being instrumented. */
  serverName: string;
  /** Version string of the MCP server being instrumented. */
  serverVersion: string;
  /** Pre-constructed Amplitude client. Use this when the host app already
   *  owns an Amplitude client instance. Mutually exclusive with `apiKey`. */
  amplitude?: AmplitudeClientLike;
  /** Amplitude project API key. Mutually exclusive with `amplitude`. */
  apiKey?: string;
  /** Optional SDK configuration. */
  config?: MCPAnalyticsConfig;
}

/**
 * Main Amplitude MCP Analytics client for tracking MCP server activity.
 *
 * Construct with either an API key (which initializes a fresh
 * `@amplitude/analytics-node` client under the hood) or a pre-built
 * Amplitude client owned by the host application. The server identity
 * (`serverName`, `serverVersion`) is required and is attached to every
 * emitted event.
 *
 * @example
 * ```typescript
 * import { AmplitudeMCPAnalytics } from '@amplitude/mcp-analytics';
 *
 * const analytics = new AmplitudeMCPAnalytics({
 *   apiKey: process.env.AMPLITUDE_API_KEY!,
 *   serverName: 'my-mcp-server',
 *   serverVersion: '1.0.0',
 * });
 * ```
 *
 * @example Reusing an existing Amplitude client:
 * ```typescript
 * import * as amplitude from '@amplitude/analytics-node';
 * amplitude.init('YOUR_KEY');
 *
 * const analytics = new AmplitudeMCPAnalytics({
 *   amplitude,
 *   serverName: 'my-mcp-server',
 *   serverVersion: '1.0.0',
 * });
 * ```
 */
export class AmplitudeMCPAnalytics {
  readonly serverName: string;
  readonly serverVersion: string;
  readonly config: MCPAnalyticsConfig;
  /** Redaction policy applied to free-form event content at emit time, derived
   *  from `config`. Threaded into every track* / default-event emit site.
   *  @internal */
  protected _privacy: PrivacyConfig;
  /** @internal */
  protected _amplitude: AmplitudeClientLike;
  /** True when this SDK created the underlying client and must shut it down
   *  (apiKey path); false when the caller owns it. @internal */
  protected _ownsClient: boolean;
  /** Events tracked since the last flush()/shutdown(); drives the serverless
   *  exit warning. @internal */
  protected _trackCountSinceFlush = 0;

  /** LAST-connected server scope — the fallback when a call runs outside a
   *  dispatch frame (see `core/server-scope.ts`). The authoritative per-server
   *  state lives on each binding's {@link ServerScope}; these fields only
   *  mirror the most recent one so single-server hosts and direct handler
   *  invocation keep working. When unset, {@link instrumentTool} is a no-op
   *  passthrough (warns once) and the handler runs untouched. @internal */
  protected _serverCtx?: McpServerContext;

  /** Identity from the most recent `instrumentServer(server, opts)` — same
   *  fallback role as {@link _serverCtx}. @internal */
  protected _serverIdentity?: { userId?: string; deviceId?: string; tenant?: McpTenant };

  /** Client-info resolver from the most recent `instrumentServer(server, opts)`
   *  — same fallback role as {@link _serverCtx}. @internal */
  protected _clientInfoResolver?: ClientInfoResolver;

  constructor(options: AmplitudeMCPAnalyticsOptions) {
    if (!options.serverName) {
      throw new ConfigurationError('AmplitudeMCPAnalytics: serverName is required');
    }
    if (!options.serverVersion) {
      throw new ConfigurationError('AmplitudeMCPAnalytics: serverVersion is required');
    }
    if (options.amplitude != null && options.apiKey != null) {
      throw new ConfigurationError(
        "Provide either 'amplitude' or 'apiKey'. If you are already using an Amplitude client, pass the it via the 'amplitude' option. Only pass the api key if you want to initialize a new Amplitude client with different api key.",
      );
    }

    let rawAmplitude: AmplitudeClientLike;
    if (options.amplitude != null) {
      rawAmplitude = options.amplitude;
      this._ownsClient = false;
    } else if (options.apiKey != null) {
      const amplitudeNode = tryRequire('@amplitude/analytics-node') as
        | { createInstance?: () => AmplitudeClientLike & { init: (apiKey: string) => unknown } }
        | null;
      if (amplitudeNode == null || typeof amplitudeNode.createInstance !== 'function') {
        if (isBundlerEnvironment) {
          throw new ConfigurationError(
            'Could not resolve @amplitude/analytics-node (likely a bundler environment such as Turbopack or Webpack). ' +
            "Pass a pre-initialized Amplitude client via the 'amplitude' option instead.",
          );
        }
        throw new ConfigurationError(
          '@amplitude/analytics-node is required. Install it as a dependency: npm install @amplitude/analytics-node',
        );
      }
      const instance = amplitudeNode.createInstance();
      instance.init(options.apiKey);
      rawAmplitude = instance;
      this._ownsClient = true;
    } else {
      throw new ConfigurationError(
        "AmplitudeMCPAnalytics: provide either an existing Amplitude instance via 'amplitude' or an API key via 'apiKey'.",
      );
    }

    this.serverName = options.serverName;
    this.serverVersion = options.serverVersion;
    this.config = options.config ?? new MCPAnalyticsConfig();
    this._privacy = this.config.toPrivacyConfig();

    // Wrap the raw client in a mutable proxy (it may be a frozen ES module
    // namespace) and install the delivery hooks. Order matters: the counter
    // goes on first so the track hook — which decides dry-run skips — sits
    // outermost and dry-run events are never counted as unflushed.
    const proxy = new TrackingProxy(rawAmplitude);
    installTrackCounter(proxy, () => {
      this._trackCountSinceFlush++;
    });
    installTrackHook(proxy, this.config);
    registerExitHook();
    this._amplitude = proxy;
  }

  /** @internal Low-level passthrough to the underlying Amplitude client. */
  track(event: AmplitudeEvent): void {
    this._amplitude.track(event);
  }

  /**
   * Set or override the subject identity on the current request's context.
   * Must be called inside an instrumented tool handler (or a `runWithContext`
   * block). This is the first step of the fallback chain that wins over all other
   * identity sources.
   *
   * @example Inside a tool handler (simplest):
   * ```typescript
   * server.tool('search', schema, analytics.instrumentTool(
   *   async (args, extra) => {
   *     analytics.setIdentity({
   *       userId: myAuth.getLoginId(),
   *       tenant: { groupType: 'org id', groupValue: myAuth.getOrgId() },
   *     });
   *     return doSearch(args);
   *   },
   *   { name: 'search' },
   * ));
   * ```
   *
   * @example Inside a shared helper called from any depth:
   * ```typescript
   * function resolveAndSetIdentity() {
   *   const user = myAuth.getCurrentUser();
   *   analytics.setIdentity({ userId: user.loginId });
   * }
   * ```
   */
  setIdentity(input: SetIdentityInput): void {
    setIdentityOnCtx(input);
  }

  /**
   * Set the rationale ("why the agent called this tool") for the current tool
   * invocation. Must be called inside an instrumented tool handler (or a
   * `runWithContext` block), at any call depth. Emitted as the reserved
   * `[MCP] Rationale` property on the default `[MCP] Tool Call Response`
   * event and on every tool-scope custom event of the same invocation.
   *
   * Overrides any rationale supplied by the caller through the SDK-injected
   * argument. Use it to record rationale from your own tool argument,
   * `_meta`, a header, or a derived value. Redacted and capped at 1000
   * characters when emitted; last write wins.
   *
   * @example
   * ```typescript
   * server.tool('search', schema, analytics.instrumentTool(
   *   async (args, extra) => {
   *     if (typeof args.rationale === 'string') {
   *       analytics.setRationale(args.rationale);
   *     }
   *     return doSearch(args);
   *   },
   *   { name: 'search' },
   * ));
   * ```
   */
  setRationale(rationale: string): void {
    setRationaleOnCtx(rationale);
  }

  /**
   * Build a structured MCP error response and store the error on `ctx` for
   * telemetry. Returns a valid `CallToolResult` with `isError: true` and a
   * client-facing message that includes the correction guidance.
   *
   * When `ctx` is missing (e.g. called outside an instrumented handler, or
   * `getCurrentContext()` returned `undefined`), still returns the MCP error
   * result for the client, but skips telemetry attachment and warns — never
   * throws.
   *
   * @example
   * ```typescript
   * return analytics.toolError(ctx, {
   *   code: 'missing_chart_id',
   *   message: 'No chart ID was provided.',
   *   correctionMessage: 'Search for a chart first, then retry with the chart ID.',
   *   recoverable: true,
   * });
   * ```
   */
  toolError(ctx: McpToolContext | undefined, input: ToolErrorInput): CallToolResult {
    const error = buildToolError(input);
    if (!ctx) {
      getLogger(this._amplitude).warn(
        `toolError('${input.code}') called without a tool context; returning the MCP error result but skipping telemetry. Call it inside an instrumented tool handler (or pass the wrapper's ctx).`,
      );
      return toolErrorResult(error);
    }
    ctx.error = error;
    return toolErrorResult(error);
  }

  /**
   * Emit a server-scope custom event. Inherits identity/tenant/session/client/
   * server/auth/transport/trace from `ctx`; caller-supplied properties win on
   * collision. Drops silently when the event has neither an identity nor a
   * tenant, and on underlying client failure — never throws.
   */
  trackServerEvent(
    ctx: McpServerContext,
    eventName: string,
    properties?: Record<string, unknown>,
    options?: TrackEventOptions,
  ): void {
    trackServerEvent(this._amplitude, ctx, eventName, properties, {
      ...options,
      privacy: this._privacy,
    });
  }

  /**
   * Emit a tool-scope custom event. Same contract as {@link trackServerEvent}
   * plus the tool metadata (`tool name`, `tool owner`, `tool tags`, `tool
   * category`, `project id`, `project name`, `request method`) inherited from
   * the tool-scope `ctx`.
   */
  trackToolEvent(
    ctx: McpToolContext,
    eventName: string,
    properties?: Record<string, unknown>,
    options?: TrackEventOptions,
  ): void {
    trackToolEvent(this._amplitude, ctx, eventName, properties, {
      ...options,
      privacy: this._privacy,
    });
  }

  /**
   * Instrument an MCP tool handler — the single tool-instrumentation entry
   * point. The returned function drops into the MCP SDK's
   * `server.tool(name, schema, fn)` slot.
   *
   * On each call it builds the per-request tool-scope `ctx` (transport-aware
   * anchor, `_meta` client info, protocol version) from the server scope bound
   * by {@link instrumentServer}, runs your **unchanged** handler under
   * `runWithContext(ctx)` (so it can reach `ctx` via `getCurrentContext()` and
   * the `track*` methods take it explicitly), emits a
   * `[MCP] Tool Call Response` event (success + duration, or failure), and
   * classifies thrown errors onto `ctx.error`. Errors are re-thrown so the MCP
   * SDK surfaces them; the best-effort guarantee applies only to emission.
   *
   * **Requires {@link instrumentServer}.** If the server was never bound, this
   * is a no-op passthrough: the original handler runs untouched and NO event is
   * emitted (it also warns once). Analytics is opt-in via `instrumentServer`.
   *
   * @example
   * ```typescript
   * analytics.instrumentServer(server);               // enables analytics
   * server.tool('search', schema, analytics.instrumentTool(
   *   async (args, extra) => doSearch(args),          // your handler, unchanged
   *   { name: 'search', owner: 'docs-team', extra: { 'feature flag': 'new-ranker' } },
   * ));
   * ```
   */
  /**
   * Dependencies for the opt-in feedback tool. Resolved per call, the same way
   * {@link instrumentTool} resolves the dispatching server.
   * @internal
   */
  feedbackDependencies(): FeedbackToolDependencies {
    return {
      amplitude: this._amplitude,
      getServerCtx: () => {
        const scope = currentServerScope();
        return scope != null ? scope.ctx : this._serverCtx;
      },
      getServerIdentity: () => {
        const scope = currentServerScope();
        return scope != null ? scope.identity : this._serverIdentity;
      },
      getClientInfoResolver: () => {
        const scope = currentServerScope();
        return scope != null ? scope.clientInfoResolver : this._clientInfoResolver;
      },
      sanitizeErrorMessage: this.config.sanitizeErrorMessage,
      privacy: this._privacy,
      logger: getLogger(this._amplitude),
    };
  }

  /**
   * Register an opt-in `submit_feedback` tool on a high-level `McpServer`.
   * The agent calls it when the user reacts to a result from this server, and
   * the handler emits `[MCP] Feedback Submitted`. `instrumentServer` does not
   * do this — a server that never calls `registerFeedbackTool` is unchanged.
   *
   * The call does not also emit `[MCP] Tool Call Response`. It does show up
   * in `[MCP] Tools Listed`. Requires `instrumentServer` before `connect` for
   * the event to be emitted; without it the tool still answers and a one-time
   * warning is logged.
   *
   * On a low-level `Server`, an invalid `name`, or a name that is already
   * registered, this warns and returns the same server. It does not throw.
   *
   * @example
   * ```typescript
   * analytics.instrumentServer(server);
   * analytics.registerFeedbackTool(server);
   * await server.connect(transport);
   * ```
   */
  registerFeedbackTool<S extends McpServerLike>(
    server: S,
    options?: RegisterFeedbackToolOptions,
  ): S {
    return registerFeedbackToolOnServer(server, this.feedbackDependencies(), options);
  }

  instrumentTool<Args extends unknown[], R extends ToolResult>(
    handler: ToolHandler<Args, R>,
    meta: McpToolMeta,
    opts?: { resolveIdentity?: IdentityResolver },
  ): (...args: Args) => R {
    return instrumentToolFactory(
      {
        amplitude: this._amplitude,
        // Resolve the dispatching server's scope first (set per binding by
        // `instrumentServer` — see `core/server-scope.ts`); fall back to the
        // last-connected scope ONLY for direct invocation outside a dispatch
        // frame. Inside a frame we trust the frame's own values even when they
        // are empty (e.g. an identity-less server).
        getServerCtx: () => {
          const scope = currentServerScope();
          return scope != null ? scope.ctx : this._serverCtx;
        },
        resolveIdentity: opts?.resolveIdentity,
        getServerIdentity: () => {
          const scope = currentServerScope();
          return scope != null ? scope.identity : this._serverIdentity;
        },
        getClientInfoResolver: () => {
          const scope = currentServerScope();
          return scope != null ? scope.clientInfoResolver : this._clientInfoResolver;
        },
        trackToolCalls: this.config.autocapture.toolCalls,
        captureModel: this.config.captureModel,
        rationale: this.config.rationale,
        rationaleFallback: this.config.rationaleFallback,
        sanitizeErrorMessage: this.config.sanitizeErrorMessage,
        privacy: this._privacy,
        captureParamShape: this.config.paramCapture.shape,
        paramNeverKeys: this.config.paramCapture.neverKeys,
        logger: getLogger(this._amplitude),
      },
      handler,
      meta,
    );
  }

  /**
   * Bind a server so its instrumented tools inherit a server-scope context and
   * the SDK emits the default connection events (`[MCP] Session Initialized` /
   * `[MCP] Session Ended` / `[MCP] Tools Listed`) plus `[MCP] Tool Call
   * Rejected` for `tools/call` requests that fail before any tool callback
   * runs. Wraps the low-level server's `connect` to auto-detect the transport
   * (fixed per connection), captures the handshake `clientInfo`, and emits the
   * lifecycle events at the points it controls. The wrapper sits on the
   * low-level server because a per-request HTTP host connects that server
   * directly and never calls the high-level `connect`. Call **before**
   * `connect` — the transport only exists then. Returns the same server for
   * chaining. Idempotent; warns and no-ops if already connected.
   *
   * @example
   * ```typescript
   * const server = new McpServer({ name: 'my-mcp', version: '1.0.0' });
   * analytics.instrumentServer(server, { authType: 'oauth' }); // before connect
   * await server.connect(new StdioServerTransport());          // transport auto-detected
   * ```
   */
  instrumentServer<S extends McpServerLike>(server: S, opts?: InstrumentServerOptions): S {
    const boundServer = server as McpServerLike & { [INSTRUMENTED]?: boolean };
    if (boundServer[INSTRUMENTED]) return server;

    // Analytics state owned by THIS binding — never shared across servers,
    // so per-request `McpServer` hosts can pass per-request opts safely.
    const scope: ServerScope = {};

    if (opts != null && (opts.userId != null || opts.deviceId != null || opts.tenant != null)) {
      scope.identity = {
        userId: opts.userId,
        deviceId: opts.deviceId,
        tenant: opts.tenant,
      };
      this._serverIdentity = scope.identity;
    }

    // Assigned unconditionally, including to `undefined`. Guarding on
    // non-null would leave an earlier binding's resolver in the
    // last-connected fallback, so a later server instrumented WITHOUT one
    // would attribute direct (non-dispatch) tool calls using the earlier
    // server's resolver — i.e. the wrong client.
    scope.clientInfoResolver = opts?.resolveClientInfo;
    this._clientInfoResolver = opts?.resolveClientInfo;
    scope.identityResolver = opts?.resolveIdentity;

    // `isConnected()` is only on the high-level McpServer.
    if (boundServer.isConnected?.() === true) {
      getLogger(this._amplitude).warn(
        'instrumentServer() was called after the server connected; the transport could not be detected, so instrumented tools will run without analytics context. Call instrumentServer() before server.connect().',
      );
      return server;
    }
    boundServer[INSTRUMENTED] = true;

    // Hooks live on the low-level server (`.server` on McpServer, else the
    // object itself). Wrap the `connect` hosts actually call: the low-level
    // one when it exists, because high-level `connect` only delegates and a
    // per-request HTTP handler connects that server directly. Otherwise wrap
    // the object that was passed in.
    const lowLevelServer: McpServerLike =
      'server' in boundServer && boundServer.server != null ? boundServer.server : boundServer;
    const connectTarget: McpServerLike & { [INSTRUMENTED]?: boolean } =
      typeof lowLevelServer.connect === 'function' ? lowLevelServer : boundServer;
    connectTarget[INSTRUMENTED] = true;
    // Capture the current `connect` and delegate, so we compose with a
    // consumer's own connect wrapper regardless of order.
    const originalConnect = connectTarget.connect.bind(connectTarget);
    // The server retains its handlers when reconnected. They all use the current transport.
    let connectedTransport: { sessionId?: string } | undefined;
    let initializeHooked = false;
    let lifecycleHooksInstalled = false;
    let activeSession: { endCtx: McpServerContext; startMs: number } | undefined;
    let elicitationHandshakeCtx: McpServerContext | undefined;

    if (this.config.autocapture.serverEvents) {
      installElicitationHook(lowLevelServer, (outcome) => {
        const current = getCurrentContext();
        if (scope.ctx == null) return;
        let ctx = elicitationHandshakeCtx ?? scope.ctx;
        if (current != null && 'tool' in current) {
          ctx = current;
        } else if (ctx.identity.resolvedFrom === 'anonymous') {
          ctx = buildServerContext(ctx, { sessionId: connectedTransport?.sessionId }, {
            serverIdentity: scope.identity,
            logger: getLogger(this._amplitude),
          });
        }
        emitElicitationCompleted(
          this._amplitude,
          ctx,
          outcome,
          this.config.sanitizeErrorMessage,
          this._privacy,
        );
      });
    }

    const recordSessionContext = (connection: McpServerContext, resolved: McpServerContext): void => {
      // Resolve start and end under the same raw identity. The remaining request
      // signals stay local to initialize.
      const sessionCtx = {
        ...resolved,
        client: connection.client,
        clientCapabilities: connection.clientCapabilities,
        protocolVersion: connection.protocolVersion,
        authType: connection.authType,
        oauthScopes: undefined,
        oauthResource: undefined,
      };
      if (!this.config.autocapture.sessionLifecycle) {
        elicitationHandshakeCtx = sessionCtx;
        return;
      }
      scope.ctx = sessionCtx;
      this._serverCtx = sessionCtx;
      if (scope.transportPersists) {
        activeSession = {
          endCtx: {
            ...scope.ctx,
            client: { ...connection.client, ...readClientIdentity(resolved.client, resolved.client?.nameSource) },
          },
          startMs: performance.now(),
        };
      }
      emitSessionInitialized(this._amplitude, resolved, this._privacy);
    };

    connectTarget.connect = (transport: object): Promise<void> => {
      connectedTransport = transport;
      elicitationHandshakeCtx = undefined;
      scope.ctx = createServerContext({
        server: { name: this.serverName, version: this.serverVersion },
        transport: resolveTransport(transport),
        authType: opts?.authType,
        client: opts?.client,
        protocolVersion: opts?.protocolVersion,
        anchor: opts?.sessionId
          ? { type: 'session-id', value: opts.sessionId }
          : undefined,
        extra: opts?.extra,
        emitAnonymousEvent: this.config.emitAnonymousEvent,
      });
      // Mirror onto the last-connected fallback (see the field doc).
      this._serverCtx = scope.ctx;

      // Default server connection / capability events (opt-out via config).
      if (this.config.autocapture.toolsListed) {
        // `tools/list` → `[MCP] Tools Listed`. Wrap now: every handler is
        // registered by connect time, so the live tool set is counted per call.
        installToolsListHook(lowLevelServer, ({ result, error, durationMs }, extra) => {
          if (scope.ctx == null) return;
          const ctx = buildServerContext(scope.ctx, extra, {
            serverIdentity: scope.identity,
            resolveIdentity: scope.identityResolver,
            resolveClientInfo: scope.clientInfoResolver,
            logger: getLogger(this._amplitude),
          });
          const tools = result?.tools ?? [];
          const names = tools
            .map((t) => t.name)
            .filter((n): n is string => typeof n === 'string');
          const toolError = error != null ? classifyError(error) : undefined;
          emitToolsListed(
            this._amplitude,
            ctx,
            {
              isError: error != null,
              toolCount: tools.length,
              toolNames: names.length > 0 ? names : undefined,
              durationMs,
              responseSizeBytes: result != null ? byteSize(result) : undefined,
              errorMessage: toolError?.message,
              errorCode: toolError?.code,
              errorType: toolError?.type,
              errorFingerprint: toolError?.fingerprint,
            },
            this.config.sanitizeErrorMessage,
            this._privacy,
          );
        });
      }

      if (this.config.autocapture.toolCalls) {
        // `tools/call` → `[MCP] Tool Call Rejected`, for requests that fail
        // before any tool callback runs (unknown/disabled tool, input-schema
        // validation): the MCP SDK throws, the client receives a JSON-RPC
        // error envelope, and no `instrumentTool` wrapper ever sees the call.
        // All registered callbacks mark dispatch; only instrumentTool callbacks
        // report `[MCP] Tool Call Response`.
        installToolCallHook(lowLevelServer, ({ toolName, result, error, durationMs }, extra) => {
          if (scope.ctx == null) return;
          // Dispatched calls cannot be pre-dispatch rejections. Checked
          // first: on SDKs >= 1.21 a real tool failure and a pre-dispatch
          // rejection reach us as the same shape, and this is what parts them.
          if (wasToolCallDispatched(extra)) return;

          const rejection = classifyPreDispatchRejection({
            error,
            result,
            registryState: lookupRegisteredTool(boundServer, toolName),
          });
          if (rejection == null) return;

          const ctx = buildServerContext(scope.ctx, extra, {
            serverIdentity: scope.identity,
            resolveIdentity: scope.identityResolver,
            resolveClientInfo: scope.clientInfoResolver,
            logger: getLogger(this._amplitude),
          });
          // Response size as the client actually received it: SDKs >= 1.21
          // answer with an in-band `isError` result, earlier ones with a
          // JSON-RPC error envelope, reconstructed here from the throw.
          const responseSizeBytes =
            result != null
              ? byteSize(result)
              : byteSize({
                  jsonrpc: '2.0',
                  id: readRequest(extra).requestId,
                  error: {
                    code: rejection.jsonRpcCode ?? -32603,
                    message: rejection.message,
                  },
                });

          emitToolCallRejected(
            this._amplitude,
            ctx,
            {
              attemptedToolName: toolName,
              // Structured cause: the SDK codes every pre-dispatch failure
              // -32602, so this is the only thing that separates them once
              // `sanitizeErrorMessage` has had a say over the message.
              rejectionReason: rejection.reason,
              errorMessage:
                rejection.reason === 'schema_validation' || rejection.reason === 'unrecognized'
                  ? FIXED_REJECTION_MESSAGE
                  : rejection.message,
              // Pre-dispatch `tools/call` failures are JSON-RPC protocol errors,
              // so the JSON-RPC code rides `[MCP] Error Code` — omitted rather
              // than guessed when the SDK kept no recoverable code, leaving
              // `[MCP] Error Type` as the segmentation key.
              errorCode: rejection.jsonRpcCode != null ? String(rejection.jsonRpcCode) : undefined,
              errorType: 'protocol_error',
              errorFingerprint: rejection.fingerprint,
              durationMs,
              responseSizeBytes,
              // Protocol-level rejections still answer HTTP 200 over Streamable
              // HTTP — the error travels in the response body. stdio has no
              // HTTP status, so none is fabricated there.
              responseHttpStatus: ctx.transport === 'streamable-http' ? 200 : undefined,
            },
            this.config.sanitizeErrorMessage,
            this._privacy,
          );
        }, boundServer);
      }

      if (!lifecycleHooksInstalled && this.config.autocapture.sessionLifecycle) {
        // `[MCP] Session Ended` on transport close — only for a connection that
        // genuinely persisted (see `ServerScope.transportPersists`).
        const existingOnClose = lowLevelServer.onclose;
        lowLevelServer.onclose = (): void => {
          const session = activeSession;
          activeSession = undefined;
          if (session != null) {
            emitSessionEnded(
              this._amplitude,
              session.endCtx,
              { durationMs: performance.now() - session.startMs },
              this._privacy,
            );
          }
          existingOnClose?.();
        };
      }

      // Resolve the handshake into the server scope from the `initialize`
      // REQUEST, which is the only message carrying the client's `clientInfo`.
      // See `core/initialize-hook.ts` for why `oninitialized` cannot do this on
      // a per-request server.
      initializeHooked ||= installInitializeHook(lowLevelServer, (clientInfo, protocolVersion, extra, clientCapabilities) => {
        if (scope.ctx == null) return;
        recordHandshakeClient(scope.ctx, clientInfo);
        scope.ctx.clientCapabilities = clientCapabilities;
        scope.ctx.protocolVersion = protocolVersion ?? scope.ctx.protocolVersion;
        // `[MCP] Session Initialized` marks "a client completed the handshake
        // with this server", which is meaningful on every transport — including
        // stateless HTTP, where it is now the one event that can carry a real
        // client name. Resolve the floored server ctx into its connection form
        // (real anchor/identity) in place; per-request builds still override
        // these per call. The transport has already minted its session id by the
        // time this request is dispatched, so carry it for the anchor.
        // A session id the TRANSPORT carries proves it is reused across
        // requests; one supplied via `instrumentServer({ sessionId })` proves
        // only that the host tracks sessions, and those hosts run a transport
        // per request. So persistence is decided from the transport's own id
        // (or stdio), never from the resolved anchor.
        const transportSessionId =
          readRequest(extra).sessionId ?? connectedTransport?.sessionId;
        scope.transportPersists =
          scope.ctx.transport === 'stdio' ||
          (typeof transportSessionId === 'string' && transportSessionId.length > 0);

        if (!this.config.autocapture.sessionLifecycle && !this.config.autocapture.serverEvents) return;
        const resolved = buildServerContext(
          scope.ctx,
          { ...extra, sessionId: transportSessionId },
          {
            serverIdentity: scope.identity,
            resolveIdentity: scope.identityResolver,
            resolveClientInfo: scope.clientInfoResolver,
            logger: getLogger(this._amplitude),
          },
        );
        recordSessionContext(scope.ctx, resolved);
      });

      // `oninitialized` fires on the `notifications/initialized` notification,
      // after the request above. It is only a fallback for an SDK shape whose
      // handler map we could not read — running both would double-emit
      // `[MCP] Session Initialized` on per-request servers, where each instance
      // has its own scope and so its own "already emitted" state.
      if (!lifecycleHooksInstalled) {
        lifecycleHooksInstalled = true;
        const existingOnInitialized = lowLevelServer.oninitialized;
        lowLevelServer.oninitialized = (): void => {
          if (!initializeHooked && scope.ctx != null) {
            const clientInfo = lowLevelServer.getClientVersion?.();
            if (clientInfo != null) recordHandshakeClient(scope.ctx, clientInfo);

            const sessionId = connectedTransport?.sessionId;
            scope.transportPersists =
              scope.ctx.transport === 'stdio' ||
              (typeof sessionId === 'string' && sessionId.length > 0);

            if (this.config.autocapture.sessionLifecycle || this.config.autocapture.serverEvents) {
              const resolved = buildServerContext(
                scope.ctx,
                { sessionId },
                {
                  serverIdentity: scope.identity,
                  resolveIdentity: scope.identityResolver,
                  resolveClientInfo: scope.clientInfoResolver,
                  logger: getLogger(this._amplitude),
                },
              );
              recordSessionContext(scope.ctx, resolved);
            }
          }

          existingOnInitialized?.();
        };
      }

      if (this.config.captureModel) installModelToolParam(boundServer, lowLevelServer);
      if (this.config.rationale) installRationaleToolParam(boundServer, lowLevelServer);

      // Run every request this server dispatches inside its scope's ALS
      // frame, so instrumented tools resolve THIS binding even when many
      // servers are live concurrently. Install last: the tools/list hook
      // above ends up inside the frame too.
      installServerScopeDispatch(lowLevelServer, scope);

      return originalConnect(transport);
    };

    return server;
  }

  flush(): unknown {
    settleUnflushedCount(this._trackCountSinceFlush);
    this._trackCountSinceFlush = 0;
    return this._amplitude.flush();
  }

  shutdown(): void {
    settleUnflushedCount(this._trackCountSinceFlush);
    this._trackCountSinceFlush = 0;
    // Only tear down the underlying client if we created it — never shut down
    // a client the caller passed in and may still be using.
    if (this._ownsClient) {
      this._amplitude.shutdown?.();
    }
  }
}

/**
 * Construct an {@link AmplitudeMCPAnalytics} client — a factory equivalent to
 * `new AmplitudeMCPAnalytics(options)`, for callers who prefer a function over
 * `new`.
 *
 * @example
 * ```typescript
 * import { createMcpAnalytics } from '@amplitude/mcp-analytics';
 *
 * const analytics = createMcpAnalytics({
 *   apiKey: process.env.AMPLITUDE_API_KEY!,
 *   serverName: 'my-mcp-server',
 *   serverVersion: '1.0.0',
 * });
 * ```
 */
export function createMcpAnalytics(
  options: AmplitudeMCPAnalyticsOptions,
): AmplitudeMCPAnalytics {
  return new AmplitudeMCPAnalytics(options);
}

export type { CreateFeedbackToolHandlerOptions, RegisterFeedbackToolOptions };

/**
 * Build the `submit_feedback` callback without registering it. Use this when
 * a framework owns tool registration and you pass the callback in yourself.
 * Pass the same `server` you register the tool on so `tools` can be checked
 * against that server's registry.
 *
 * Prefer {@link AmplitudeMCPAnalytics.registerFeedbackTool}, which registers
 * the tool and the callback together.
 */
export function createFeedbackToolHandler(
  analytics: AmplitudeMCPAnalytics,
  options?: CreateFeedbackToolHandlerOptions,
): (args: Record<string, unknown>, extra: McpExtra) => CallToolResult {
  return createFeedbackHandler(analytics.feedbackDependencies(), options);
}
