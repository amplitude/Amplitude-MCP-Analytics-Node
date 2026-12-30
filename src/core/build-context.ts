/**
 * Build a tool-scope `ctx` from a live MCP request (internal). Reads the SDK
 * `extra` and composes the pure {@link createToolContext}. In `core/` (not the
 * SDK-free public `context/`) because it's SDK-aware and not public.
 */
import { randomUUID } from 'node:crypto';
import { clientNameSource, clientString, readClientIdentity, selectClientIdentity } from '../context/client-attribution.js';
import { createServerContext, createToolContext } from '../context/factory.js';
import type {
  ClientInfoResolver,
  IdentityResolver,
  McpAnchor,
  McpClientInfo,
  McpCorrelation,
  McpServerContext,
  McpToolContext,
  McpTransport,
  McpToolMeta,
} from '../context/types.js';
import { resolveIdentityFromChain, type ServerIdentity } from './identity.js';
import { readRequest, type NormalizedRequest } from './mcp.js';
import type { Logger } from '../utils/logger.js';
import { isPlainObject, readClientCapabilities } from './client-capabilities.js';

/**
 * Namespaced `_meta` keys defined by protocol revision `2026-07-28`, which
 * removed the `initialize` handshake and moved per-request client identity and
 * protocol version into `_meta`. Unnamespaced spellings are still accepted as a
 * secondary source, for hosts that adopted them before the keys were
 * standardized. @internal
 */
const META_CLIENT_INFO = 'io.modelcontextprotocol/clientInfo';
const META_CLIENT_CAPABILITIES = 'io.modelcontextprotocol/clientCapabilities';
const META_AI_INVOCATION = 'io.modelcontextprotocol/aiInvocation';
const META_PROTOCOL_VERSION = 'io.modelcontextprotocol/protocolVersion';
const META_CONVERSATION_IDS = [
  'conversation_id',
  'conversationId',
  'thread_id',
  'threadId',
] as const;
const META_RUN_IDS = ['run_id', 'runId', 'job_id', 'jobId'] as const;
const META_TURN_IDS = ['turn_id', 'turnId', 'turn_number', 'turnNumber'] as const;
/** Codex sends the turn id only inside this nested `_meta` object. */
const META_CODEX_TURN_METADATA = 'x-codex-turn-metadata';
/**
 * ChatGPT Apps SDK keys. `openai/session` is an anonymized conversation id;
 * `openai/subject` is an anonymized user id. Unnamespaced conversation keys
 * win over the session key.
 */
const META_HOST_CONVERSATION_IDS = ['openai/session'] as const;
const META_HOST_SUBJECT_IDS = ['openai/subject'] as const;

/**
 * Classify the transport passed to `server.connect()` (server-scope). Probes for
 * `handleRequest` structurally — only `StreamableHTTPServerTransport` has it,
 * and it is not on the SDK `Transport` interface. Anything else is `stdio`.
 * @internal
 */
export function resolveTransport(transport: object): McpTransport {
  if ('handleRequest' in transport && typeof transport.handleRequest === 'function') {
    return 'streamable-http';
  }
  return 'stdio';
}

/**
 * Per-request client info, by descending precedence:
 *
 * 1. the host's {@link ClientInfoResolver} — the only source that can carry a
 *    client *name* on a transport that serves each request from a fresh server,
 *    so it wins;
 * 2. per-request `_meta` client info — `io.modelcontextprotocol/clientInfo`
 *    (see the note below);
 * 3. the `initialize` handshake, captured onto the server scope by
 *    `instrumentServer` — only reachable when one server instance serves the
 *    whole connection;
 * 4. the `User-Agent` header, which fills `userAgent` and never `name`.
 *
 * `oauthClientId` is separate: it comes off `authInfo`, so unlike the name it is
 * present on every authenticated request whatever the transport.
 *
 * A note on where client identity lives. Protocol revision `2026-07-28`
 * removes the `initialize` handshake and has clients identify themselves on
 * every request, under `io.modelcontextprotocol/clientInfo`.
 *
 * v1 leaves that key in `_meta` when a host sends it. v2 lifts the reserved
 * `io.modelcontextprotocol/*` keys out of `_meta` onto `ctx.mcpReq.envelope`,
 * so the envelope is checked first, then `_meta`, then the unnamespaced
 * `clientInfo` spelling some hosts used before the key was standardized.
 * Per-request client info is a SHOULD, so it can be absent on either line.
 * @internal
 */
function resolveRequestClientInfo(
  request: NormalizedRequest,
  serverCtx: McpServerContext,
  resolveClientInfo: ClientInfoResolver | undefined,
  logger: Logger | undefined,
): McpClientInfo {
  const authInfo = request.authInfo;
  let fromHost: McpClientInfo | undefined;
  if (resolveClientInfo != null) {
    try {
      fromHost =
        resolveClientInfo({
          authInfo,
          headers: request.headers,
        }) ?? undefined;
    } catch (err) {
      logger?.warn(
        `resolveClientInfo callback threw: ${err instanceof Error ? err.message : String(err)} — falling back to the SDK's own client resolution.`,
      );
    }
  }

  const connectionClient = serverCtx.client;
  const identity = selectClientIdentity(
    readClientIdentity(fromHost, fromHost?.nameSource === 'oauth' ? 'oauth' : 'host'),
    readClientIdentity(request.envelope?.[META_CLIENT_INFO], 'request-metadata'),
    readClientIdentity(request.meta?.[META_CLIENT_INFO], 'request-metadata'),
    readClientIdentity(request.meta?.clientInfo, 'request-metadata'),
    readClientIdentity(connectionClient, clientNameSource(connectionClient)),
  );
  return {
    ...identity,
    userAgent:
      clientString(fromHost?.userAgent) ?? clientString(request.header('user-agent')) ??
      clientString(connectionClient?.userAgent),
    // No handshake fallback: `oauthClientId` is per-request by nature, and the
    // handshake slot is connection-scoped, so falling back to it would carry a
    // previous request's client id onto an unauthenticated one.
    oauthClientId: clientString(fromHost?.oauthClientId) ?? clientString(authInfo?.clientId),
  };
}

/**
 * Negotiated protocol version for one request: the `MCP-Protocol-Version` header
 * (legacy + stateless HTTP), else the namespaced version (v2 envelope, else
 * `_meta`), else the unnamespaced `_meta.protocolVersion`. @internal
 */
function resolveProtocolVersion(request: NormalizedRequest): string | undefined {
  return clientString(request.header('mcp-protocol-version'))
    ?? clientString(request.envelope?.[META_PROTOCOL_VERSION])
    ?? clientString(request.meta?.[META_PROTOCOL_VERSION])
    ?? clientString(request.meta?.protocolVersion);
}

function resolveClientCapabilities(
  request: NormalizedRequest,
  inherited: string[] | undefined,
): string[] | undefined {
  const capabilities = readClientCapabilities(request.envelope?.[META_CLIENT_CAPABILITIES])
    ?? readClientCapabilities(request.meta?.[META_CLIENT_CAPABILITIES])
    ?? readClientCapabilities(request.envelope?.clientCapabilities)
    ?? readClientCapabilities(request.meta?.clientCapabilities)
    ?? inherited;
  return capabilities?.length ? capabilities : undefined;
}

/** Read a non-empty string or finite numeric identifier from `_meta`. */
function readMetaIdentifier(
  meta: Record<string, unknown> | undefined,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = meta?.[key];
    if (typeof value === 'string' && value.trim().length > 0) return value;
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return undefined;
}

/**
 * Codex turn id, read only from `x-codex-turn-metadata.turn_id`. The rest of
 * that object is ignored. Never throws.
 */
function readCodexTurnId(meta: Record<string, unknown> | undefined): string | undefined {
  try {
    const nested = meta?.[META_CODEX_TURN_METADATA];
    if (!isPlainObject(nested)) return undefined;
    return readMetaIdentifier(nested, ['turn_id']);
  } catch {
    return undefined;
  }
}

/**
 * Resolve client-supplied episode identifiers without changing the transport
 * anchor used for legacy session semantics and identity fallback.
 */
function resolveCorrelation(
  request: NormalizedRequest,
  anchor: McpAnchor,
  traceId: string | undefined,
): McpCorrelation {
  const meta = request.meta;
  const conversationId =
    readMetaIdentifier(meta, META_CONVERSATION_IDS) ??
    readMetaIdentifier(meta, META_HOST_CONVERSATION_IDS);
  const runId = readMetaIdentifier(meta, META_RUN_IDS);
  const turnId = readMetaIdentifier(meta, META_TURN_IDS) ?? readCodexTurnId(meta);
  const subjectId = readMetaIdentifier(meta, META_HOST_SUBJECT_IDS);
  const ids: Pick<McpCorrelation, 'conversationId' | 'runId' | 'turnId' | 'subjectId' | 'traceId'> = {
    ...(conversationId != null ? { conversationId } : {}),
    ...(runId != null ? { runId } : {}),
    ...(turnId != null ? { turnId } : {}),
    ...(subjectId != null ? { subjectId } : {}),
    ...(traceId != null ? { traceId } : {}),
  };

  if (conversationId != null) {
    return {
      ...ids,
      episodeAnchorType: 'conversation-id',
      episodeAnchorConfidence: 'high',
    };
  }
  if (runId != null) {
    return {
      ...ids,
      episodeAnchorType: 'run-id',
      episodeAnchorConfidence: 'high',
    };
  }
  if (anchor.type === 'session-id' || anchor.type === 'process') {
    return {
      ...ids,
      episodeAnchorType: 'transport-session',
      episodeAnchorConfidence: 'high',
    };
  }
  if (anchor.type === 'trace') {
    return {
      ...ids,
      episodeAnchorType: 'trace',
      episodeAnchorConfidence: 'medium',
    };
  }
  return {
    ...ids,
    episodeAnchorType: 'inferred',
    episodeAnchorConfidence: 'low',
  };
}

/**
 * Parse the trace id from a valid four-field W3C `traceparent`. @internal
 */
function parseTraceId(traceparent: unknown): string | undefined {
  if (typeof traceparent !== 'string') return undefined;
  const fields = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/
    .exec(traceparent.trim().toLowerCase());
  if (fields == null) return undefined;
  const [, version, traceId, parentId] = fields;
  if (version === 'ff' || traceId === '0'.repeat(32) || parentId === '0'.repeat(16)) {
    return undefined;
  }
  return traceId;
}

function resolveTraceId(request: NormalizedRequest): string | undefined {
  return parseTraceId(request.header('traceparent')) ??
    parseTraceId(request.meta?.traceparent ?? request.envelope?.traceparent);
}

/**
 * Per-request correlation anchor, by transport:
 * - **stdio** → process lifetime.
 * - **streamable-http, legacy** (session id present) → the session id.
 * - **streamable-http, host-managed sessions** — a session-id anchor bound
 *   via `instrumentServer({ sessionId })` when the transport carries none.
 * - **streamable-http, stateless** (no session id anywhere) → W3C trace
 *   context if propagated, else an anonymous per-request floor
 *   (aggregate-only, no stitching).
 *
 * A session id is never assumed — its absence selects the stateless branch.
 * @internal
 */
let processAnchor: { pid: number; value: string } | undefined;

/**
 * The stdio anchor value for this process: the pid plus a per-process random
 * token, minted once and reused for the process lifetime.
 *
 * The pid **alone** is not a safe anchor value. It is a small integer recycled
 * per machine, so two unrelated servers on two different hosts that happened to
 * draw the same pid produced the same anchor key — and the anchor key is used
 * verbatim as `user_id` (`process:<pid>`) as well as hashed into `device_id`.
 * Distinct installations silently merged into one Amplitude user. The random
 * suffix makes the value globally unique while keeping the pid readable in
 * logs; process-lifetime correlation is unchanged.
 * @internal
 */
function processAnchorValue(): string {
  if (processAnchor?.pid !== process.pid) {
    processAnchor = { pid: process.pid, value: `${process.pid}-${randomUUID().replace(/-/g, '')}` };
  }

  return processAnchor.value;
}

function resolveAnchor(
  transport: McpTransport,
  sessionId: string | undefined,
  traceId: string | undefined,
  boundAnchor?: McpAnchor,
): McpAnchor {
  if (transport === 'stdio') {
    return { type: 'process', value: processAnchorValue() };
  }

  // Streamable HTTP — legacy if a session id was minted, else stateless.
  if (sessionId != null) {
    return { type: 'session-id', value: sessionId };
  }

  // Host-managed session bound on the server scope (per-request servers
  // whose session ids live in the host's own store, not on the transport).
  if (boundAnchor?.type === 'session-id' && boundAnchor.value.length > 0) {
    return boundAnchor;
  }

  // Stateless: prefer propagated trace context, else an anonymous floor.
  if (traceId != null) {
    return { type: 'trace', value: traceId };
  }

  // Anonymous per-request floor.
  return { type: 'anonymous', value: randomUUID() };
}

/** Options for identity resolution in {@link buildServerContext} / {@link buildToolContext}. */
export interface BuildContextOpts {
  resolveIdentity?: IdentityResolver;
  /** Host callback for per-request client info — see {@link ClientInfoResolver}. */
  resolveClientInfo?: ClientInfoResolver;
  serverIdentity?: ServerIdentity;
  logger?: Logger;
}

/**
 * Extend the server-scope `serverCtx` with one request's resolved fields
 * (anchor, identity, protocol version, client info), without adding any tool
 * scope. Used by the per-request server events (e.g. `tools/list`). A request
 * that carries HTTP evidence reports `streamable-http`; every other request
 * keeps the transport captured at `connect()`.
 * @internal
 */
export function buildServerContext(
  serverCtx: McpServerContext,
  extra: unknown,
  opts?: BuildContextOpts,
): McpServerContext {
  return buildServerContextFromRequest(serverCtx, readRequest(extra), opts);
}

function resolveOAuthScopes(value: unknown): string[] | undefined {
  let raw: unknown[] = [];
  if (typeof value === 'string') raw = value.split(/\s+/);
  else if (Array.isArray(value)) raw = value;
  const scopes = [...new Set(raw.flatMap((item) => {
    const scope = clientString(item)?.trim();
    return scope == null ? [] : [scope];
  }))].sort();
  return scopes.length > 0 ? scopes : undefined;
}

function resolveOAuthResource(value: unknown): string | undefined {
  const resource = value instanceof URL ? value.href : clientString(value)?.trim();
  if (resource == null) return undefined;
  try {
    const url = new URL(resource);
    url.username = '';
    url.password = '';
    return url.href.split(/[?#]/, 1)[0];
  } catch {
    return resource;
  }
}

function resolveAuthType(request: NormalizedRequest): string | undefined {
  const auth = request.authInfo;
  if (auth != null) {
    return auth.clientId != null || auth.scopes != null || auth.resource != null ? 'oauth' : 'bearer';
  }
  const scheme = request.authorizationScheme();
  if (scheme != null) return scheme;
  if (request.hasHeader('x-api-key')) return 'api-key';
  return undefined;
}

function buildServerContextFromRequest(
  serverCtx: McpServerContext,
  request: NormalizedRequest,
  opts?: BuildContextOpts,
): McpServerContext {
  // A request that carries HTTP evidence is streamable HTTP even when the
  // object passed to connect() had no `handleRequest` — v2's per-request
  // transport is that shape, and classifying it as stdio would mint a process
  // user. The connect-time classification is unchanged for everything else.
  const transport: McpTransport = request.isHttp ? 'streamable-http' : serverCtx.transport;
  const traceId = resolveTraceId(request);
  const resolvedAnchor = resolveAnchor(transport, request.sessionId, traceId, serverCtx.anchor);

  const resolved = resolveIdentityFromChain({
    resolveIdentity: opts?.resolveIdentity,
    authInfo: request.authInfo,
    serverIdentity: opts?.serverIdentity,
    anchor: resolvedAnchor,
    logger: opts?.logger,
  });

  return createServerContext({
    ...serverCtx,
    authType: serverCtx.authType ?? resolveAuthType(request),
    oauthScopes: resolveOAuthScopes(request.authInfo?.scopes),
    oauthResource: resolveOAuthResource(request.authInfo?.resource),
    transport,
    anchor: resolvedAnchor,
    protocolVersion: resolveProtocolVersion(request) ?? clientString(serverCtx.protocolVersion),
    clientCapabilities: resolveClientCapabilities(request, serverCtx.clientCapabilities),
    correlation: resolveCorrelation(request, resolvedAnchor, traceId),
    identity: resolved.identity,
    tenant: resolved.tenant ?? serverCtx.tenant,
    client: resolveRequestClientInfo(
      request,
      serverCtx,
      opts?.resolveClientInfo,
      opts?.logger,
    ),
  });
}

/**
 * Extend the server-scope `serverCtx` with this request's fields. Transport
 * follows {@link buildServerContext}; the other per-request fields are resolved
 * per request. Identity is resolved via the fallback chain.
 * @internal
 */
export function buildToolContext(
  serverCtx: McpServerContext,
  meta: McpToolMeta,
  extra: unknown,
  opts?: BuildContextOpts,
  selfReportedModel?: unknown,
): McpToolContext {
  const request = readRequest(extra);
  const ctx = createToolContext(
    buildServerContextFromRequest(serverCtx, request, opts),
    meta,
    { request: { method: 'tools/call' } },
  );
  const passive = readModel(request.envelope?.[META_AI_INVOCATION])
    ?? readModel(request.meta?.[META_AI_INVOCATION])
    ?? readModel(request.meta?.[META_CODEX_TURN_METADATA]);
  if (passive != null) {
    ctx.modelName = passive;
    ctx.modelSource = 'client-metadata';
  } else {
    const name = clientString(selfReportedModel)?.trim();
    if (name != null && name.toLowerCase() !== 'unknown') {
      ctx.modelName = name;
      ctx.modelSource = 'self-reported';
    }
  }
  return ctx;
}

function readModel(value: unknown): string | undefined {
  if (value != null && typeof value === 'object' && 'model' in value) {
    return clientString(value.model)?.trim();
  }
  return undefined;
}
