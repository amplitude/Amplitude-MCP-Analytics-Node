# @amplitude/mcp-analytics
[![npm version](https://img.shields.io/npm/v/@amplitude/mcp-analytics?style=flat&logo=npm&color=blue)](https://www.npmjs.com/package/@amplitude/mcp-analytics)

Amplitude MCP Analytics SDK — Model Context Protocol server usage tracking for Amplitude Analytics.

> **Status:** Preview. Server and tool instrumentation, the default event set,
> identity resolution, and custom events are available now. Transport and
> correlation handling (stdio and Streamable HTTP, across protocol revisions) is
> handled for you under the hood.

## Install

There are two ways to set up: let a coding agent do it, or follow this README manually.

**Option 1 — agent-assisted** Install the
[`instrument-mcp-server` skill](https://github.com/amplitude/builder-skills/tree/main/engineering-skills/skills/instrument-mcp-server)
(part of the [builder-skills](https://github.com/amplitude/builder-skills)
`engineering-skills` plugin) and ask your agent to instrument your MCP server —
it walks through this README for you, plus the recommended rationale and UTM
steps.

**Option 2 — manual**

```bash
pnpm add @amplitude/mcp-analytics @amplitude/analytics-node @modelcontextprotocol/sdk zod
```

`@amplitude/analytics-node` and `zod` are required peers. The MCP package is
optional: install the one your server already uses, not both.

- `@modelcontextprotocol/sdk` `>=1.14.0` — a v1 server (`server.tool`).
  `1.21.0` and later report a failed `tools/call` differently; the default
  events mean the same thing across that range.
- `@modelcontextprotocol/server` `>=2.0.0` — a v2 server (`registerTool`,
  `createMcpHandler`).

```bash
pnpm add @amplitude/mcp-analytics @amplitude/analytics-node @modelcontextprotocol/server zod
```

`zod` accepts `^3.25.0` or `^4.0.0`. On v1 the feedback tool builds its input
schema with zod. On v2 it uses the server package's JSON Schema helper.

### MCP SDK compatibility

`instrumentServer` and `instrumentTool` also accept v2 servers from
`@modelcontextprotocol/server`. Request context is read from v1 `extra` or v2
`ctx` without changing your handler signatures, including v2's per-request
client identity, protocol version, HTTP headers, and auth information.

## Quick start

```ts
import { createMcpAnalytics } from '@amplitude/mcp-analytics';

const analytics = createMcpAnalytics({
  apiKey: process.env.AMPLITUDE_API_KEY!,
  serverName: 'my-mcp-server',
  serverVersion: '1.0.0',
});

// Bind the server (enables analytics + emits connection events), then wrap your
// tool handlers. Order matters: instrumentServer() must run before connect().
analytics.instrumentServer(server, { authType: 'oauth' });

server.tool(
  'search_docs',
  schema,
  analytics.instrumentTool(
    async (args, extra) => doSearch(args), // your handler, unchanged
    { name: 'search_docs' },
  ),
);

await server.connect(transport);
```

### TypeScript SDK v2

`createMcpHandler` builds a fresh server for each request and connects it
after the factory returns. Call `instrumentServer` inside the factory, before
that connection.

```ts
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { createMcpAnalytics } from '@amplitude/mcp-analytics';

const analytics = createMcpAnalytics({
  apiKey: process.env.AMPLITUDE_API_KEY!,
  serverName: 'my-mcp-server',
  serverVersion: '1.0.0',
});

const handler = createMcpHandler(() => {
  const server = new McpServer({ name: 'my-mcp-server', version: '1.0.0' });
  analytics.instrumentServer(server);

  server.registerTool(
    'search_docs',
    { description: 'Search the docs' },
    analytics.instrumentTool(async (args) => doSearch(args), { name: 'search_docs' }),
  );

  return server;
});
```

`instrumentTool` still wraps your existing callback. v2 passes the request
context as the callback's last argument, the same place v1 passes `extra`.

To reuse an Amplitude client you already own, pass it instead of `apiKey`:

```ts
createMcpAnalytics({ amplitude, serverName: '...', serverVersion: '...' });
```

## Instrumenting your server

Two steps, both wrap things you already have — no handler signatures change.

**`instrumentServer(server, options?)`** binds the SDK to your MCP server. It
auto-detects the transport, captures the client/server handshake, and emits the
default connection events. Call it **before** `server.connect()` — that's when
the transport becomes available. It's idempotent and returns the same server.

**`instrumentTool(handler, meta)`** wraps a tool handler. The returned function
has the exact same shape as the one you pass in (`(args, extra)` with a schema,
`(extra)` without), so it drops straight into `server.tool(...)`. On each call it
emits `[MCP] Tool Call Response` with timing, error, and size details.

```ts
analytics.instrumentServer(server);
server.tool('search', schema, analytics.instrumentTool(
  async (args, extra) => doSearch(args),
  { name: 'search', owner: 'docs-team', extra: { 'feature flag': 'new-ranker' } },
));
```

> **`instrumentTool` requires `instrumentServer`.** If the server was never
> bound, the wrapper is a **no-op passthrough**: your handler runs untouched,
> nothing is emitted, and a one-time warning is logged. Instrumenting a tool can
> never change its behavior.

## Default events

Once a server is bound and its tools wrapped, the SDK emits these automatically:

| Event | When | Notable properties |
| -- | -- | -- |
| `[MCP] Session Initialized` | The `initialize` handshake (every transport) | client/server identity, `[MCP] Transport`, `[MCP] Auth Type` |
| `[MCP] Session Ended` | Close of a connection that outlived one request (stdio + legacy Streamable HTTP) | `[MCP] Session Duration` |
| `[MCP] Tools Listed` | A `tools/list` request | `[MCP] Tool Count`, `[MCP] Tool Names` (capped), `[MCP] Response Duration`, `[MCP] Response Size`; on failure, error properties including `[MCP] Error Message Normalized` |
| `[MCP] Elicitation Completed` | A server-to-client `elicitation/create` request settles | Action (`accept`, `decline`, `cancel`), mode (`form`, `url`), duration, and error status; never the prompt, requested schema, or response content |
| `[MCP] Tool Call Response` | Every instrumented tool call | `[MCP] Is Error`, `[MCP] Error Message`/`[MCP] Error Message Normalized`/`[MCP] Error Code`/`[MCP] Error Type`/`[MCP] Error Fingerprint`/`[MCP] Error HTTP Status`, `[MCP] Response Duration`, `[MCP] Request Size`, `[MCP] Response Size`, client-supplied conversation/run/turn correlation, content-free `[MCP] Param *` shape metadata, `[MCP] Rationale` (opt-in, see below) |
| `[MCP] Tool Call Rejected` | A `tools/call` request that fails before any tool callback runs (unknown/disabled tool, input-schema validation) | `[MCP] Attempted Tool Name` (unvalidated input — kept off `[MCP] Tool Name`), `[MCP] Rejection Reason` (`unknown_tool`/`disabled_tool`/`schema_validation`/`unrecognized`), `[MCP] Error Message`, `[MCP] Error Message Normalized`, `[MCP] Response Duration`, `[MCP] Response Size`, `[MCP] Response HTTP Status` |
| `[MCP] Feedback Submitted` | A call to the opt-in `submit_feedback` tool (see below) | `[MCP] Feedback Helpful`, `[MCP] Feedback Reason`, `[MCP] Feedback Solicited`, `[MCP] Feedback Tool Names`, `[MCP] Feedback Has Comment`. Not gated by `autocapture` |

All event names and properties are prefixed `[MCP] ` so they never collide with
same-named events/properties from other Amplitude SDKs on the same project.
When a client declares capabilities, `[MCP] Client Capabilities` lists their
names and sub-capabilities (for example, `elicitation.form`). Per-request
declarations override those from the `initialize` handshake.

This table is a summary. The full reference — every property and when it's
present, identity resolution, transport nuances, and the error taxonomy —
lives in [`docs/events.md`](./docs/events.md), which is also the normative
event contract if you are implementing it in another language (see
[`docs/porting.md`](./docs/porting.md)).

A protocol *session* only exists on stdio and on Streamable HTTP where the
transport mints a session id. Two distinct cases look "stateless" and behave
differently:

- **Sessionless transport mode** (`sessionIdGenerator: undefined`, protocol
  `2025-11-25` and earlier) still performs the `initialize` handshake, so
  `[MCP] Session Initialized` fires with `[MCP] Session ID: no-session`.
  `[MCP] Session Ended` does not, since the connection lives and dies inside
  one request and would report no meaningful duration.
- **Protocol revision `2026-07-28`** removes the handshake entirely, so neither
  session event fires. Client identity moves to per-request `_meta`, which this
  SDK already reads. The revision is implemented by the **v2** SDK package set
  (`@modelcontextprotocol/{core,server,client}` 2.0.0), not by
  `@modelcontextprotocol/sdk` 1.x, which tops out at `2025-11-25`.

Nothing is fabricated in either case. Every event also carries the shared
context properties (identity, client/server, transport, trace correlation).

A session ID is not an authentication credential. Hosts should authenticate
each request and bind the session to the authenticated caller.

### Client-supplied episode correlation

Clients can identify a conversation, run, and turn on each request through
`_meta`. The preferred keys are `conversation_id`, `run_id` (or `job_id`), and
`turn_id` (or `turn_number`):

```ts
{
  _meta: {
    conversation_id: 'conversation-123',
    run_id: 'run-456',
    turn_id: 'turn-7',
  },
}
```

The SDK emits `[MCP] Conversation ID`, `[MCP] Run ID`, and `[MCP] Turn ID`.
`job_id` is normalized to the run property. Numeric turn values are normalized
to strings. Camel-case (`conversationId`, `threadId`, `runId`, `jobId`,
`turnId`, `turnNumber`) is also accepted.

Codex sends the turn id at `_meta["x-codex-turn-metadata"].turn_id`. A
top-level turn key wins over that nested value. Only `turn_id` is read from
the nested object.

ChatGPT already sends two of these on tool calls. `_meta["openai/session"]` is
read as `[MCP] Conversation ID` when no unnamespaced conversation or thread id
is present. `_meta["openai/subject"]` is emitted as `[MCP] Subject ID`. That
subject is an anonymized ChatGPT user id, so it stays off `user_id` and does
not group separate conversations into one episode.

Each tool-scope event also reports `[MCP] Episode Anchor Type` and
`[MCP] Episode Anchor Confidence`. The strongest available source wins:
conversation, run/job, transport session, W3C trace, then inferred. These
properties do not replace `[MCP] Session ID`; legacy session semantics remain
unchanged.

When valid W3C trace context is propagated, tool-scope events include
`[MCP] Trace ID`, even when an explicit `user_id` is available. The SDK uses
the HTTP `traceparent` header first and falls back to `_meta.traceparent` if
the header is missing or invalid.

### Client attribution

Events report how the SDK obtained the raw client name and which signal
identified the client family. Recognized names and branded User-Agents can
identify a family on both stateful and stateless transports. Events without a
recognized family use `Other`. The SDK adds a surface when the signal
identifies one.

The protocol version comes from request metadata when available, then from
the successful handshake on that connection. Events omit `[MCP] User Agent`
when no value is available, including typical stdio events. If a chart filters
for `[MCP] User Agent = unknown`, include missing values to cover new events.

#### Client name on stateless servers

Through protocol `2025-11-25` the client's `clientInfo` rides only on the
`initialize` request, so on a sessionless or serverless host — where each
request gets a fresh `McpServer` — nothing on a `tools/call` identifies the
client. (Revision `2026-07-28` fixes this at the protocol level by putting
client identity in every request's `_meta`, which this SDK reads — but that
revision is implemented by the v2 SDK packages, not by
`@modelcontextprotocol/sdk` 1.x, and even there it is only a SHOULD.) Two
things help today:

- `[MCP] OAuth Client ID` is emitted from `authInfo.clientId` on every
  authenticated request with no host-side state. It names a client
  *registration* rather than a product, so it is kept out of
  `[MCP] Client Name`.
- `resolveClientInfo` supplies the name per request, typically from a token
  claim (an authorization server already knows `client_name` from dynamic
  client registration):

```ts
analytics.instrumentServer(server, {
  resolveClientInfo: ({ authInfo }) =>
    typeof authInfo?.client_name === 'string'
      ? { name: authInfo.client_name, nameSource: 'oauth' }
      : undefined,
});
```

See [`docs/events.md`](./docs/events.md#client-identity) for the full
precedence order.

### Model attribution and OAuth telemetry

For each tool call, the SDK looks for a model in the MCP
`io.modelcontextprotocol/aiInvocation` envelope, then in the same key in
`_meta`, then in `_meta['x-codex-turn-metadata']`. It reports a model found in
any of those as `[MCP] Model Name` with `[MCP] Model Source` set to
`client-metadata`.

By default, instrumented tools also advertise the optional `llm_model`
argument. If metadata doesn't supply a model, a non-blank value other than
`unknown` is reported as `self-reported`. Self-reported model IDs are
unverified. The SDK removes the analytics argument before tool validation,
handler invocation, parameter capture, and request-size calculation.

**Submitting to the ChatGPT or Claude app directory?** Disable the extra
tool argument before submitting by passing
`config: new MCPAnalyticsConfig({ captureModel: false })` to
`AmplitudeMCPAnalytics`. This leaves passive model metadata enabled.

On authenticated requests, `[MCP] OAuth Client ID`, `[MCP] OAuth Scopes`, and
`[MCP] OAuth Resource` report available request metadata, not credentials.
Scopes are deduplicated and sorted; resource URLs omit credentials, query
strings, and fragments. `[MCP] Auth Type` is inferred per request as
`oauth`, `bearer`, `basic`, or `api-key` unless explicitly set through
`instrumentServer`. None of the request metadata is inherited from the connection.

## Identity

`user_id` must match whatever you already send to Amplitude for the same user.
The SDK never guesses it from auth — you provide it, via whichever path fits:

```ts
// 1. Bound with the server. Scoped to that binding — hosts that build one
//    McpServer per request can pass per-request values safely; concurrent
//    bindings never overwrite each other.
analytics.instrumentServer(server, {
  userId: 'user-123',
  tenant: { groupType: 'org id', groupValue: '456' },
});

// 2. Per request, inside a handler (wins over everything else).
analytics.instrumentTool(async (args, extra) => {
  analytics.setIdentity({ userId: myAuth.getLoginId(extra) });
  return doWork(args);
}, { name: 'search' });

// 3. Opt-in, resolved per request (you map the claims).
const resolveIdentity = (authInfo: Record<string, unknown> | undefined) => ({
  userId: authInfo?.sub as string,
});

// Configure the resolver for server-scope events.
analytics.instrumentServer(server, { resolveIdentity });

// Configure it separately for each instrumented tool.
analytics.instrumentTool(handler, { name: 'search' }, {
  resolveIdentity,
});
```

`instrumentServer({ resolveIdentity })` applies to server-scope events such as
`[MCP] Tools Listed` and `[MCP] Tool Call Rejected`. Instrumented tools do not
inherit this resolver: pass `resolveIdentity` to `instrumentTool` as well to
resolve identity for tool responses and tool-scope custom events. You can reuse
the same callback, as shown above, or supply a different resolver for a tool.

Both options use the same resolver contract: the callback receives the
request's MCP `authInfo`, the common source for verified OAuth claims. Your
resolver may also consult trusted application-owned or request-local context
(for example, an async-local authenticated principal). The SDK does not treat
arbitrary request headers as trusted identity.

Resolution order (first match wins): `setIdentity()` → `resolveIdentity()` →
`instrumentServer` options → correlation anchor → an anonymous floor. When no
explicit identity is supplied but a correlation anchor exists (a stdio process,
a legacy session id, or a propagated W3C trace context), the SDK emits accurate
aggregate-only data under a synthetic `device_id` derived from that anchor —
never a polluting placeholder, never a fabricated user.

If there is no anchor either — the fully stateless case with no identity and no
tenant — each request would mint a brand-new random `device_id` with no
cross-call stitching, so those events are **dropped by default** rather than
inflating your user counts (see [`docs/events.md`](./docs/events.md)). Opt in to
emit them as anonymous, aggregate-only data with `emitAnonymousEvent: true`:

```ts
import { MCPAnalyticsConfig } from '@amplitude/mcp-analytics';

new MCPAnalyticsConfig({ emitAnonymousEvent: true });
```

## Rationale

By default, the SDK advertises an optional `rationale` string on eligible
instrumented tools. This lets callers briefly explain why they're calling the
tool, without changing your handler or its input schema. The SDK removes its
own argument before validation and records it as `[MCP] Rationale` on the
tool-call event and on tool-scope custom events. Tools that already declare
`rationale` or whose top-level schema uses `oneOf`, `allOf`, or `anyOf` are
left alone.

To opt out of the injected argument (for example, for server directory review),
set `rationale: false`:

```ts
new MCPAnalyticsConfig({ rationale: false });
```

You can still call `analytics.setRationale()` with a value from your own tool
argument, `_meta`, a header, or another source. Call it inside an instrumented
handler; it overrides any value from the injected argument, and the last
non-empty string wins:

```ts
analytics.instrumentTool(async (args, extra) => {
  if (typeof args.rationale === 'string') {
    analytics.setRationale(args.rationale);
  }
  return doWork(args);
}, { name: 'search' });
```

To supply a server-side default, pass a synchronous `rationaleFallback`
callback. It receives the tool context after the handler finishes and runs
only when the automatic tool-call event is enabled and neither the caller
nor your handler set a rationale. This option works independently of
`rationale: false`.

```ts
new MCPAnalyticsConfig({
  rationaleFallback: (ctx) => ctx.tool.name === 'search' ? 'Look up matching records' : undefined,
});
```

The fallback is used only for the automatic tool-call event and does not
change custom events emitted during the handler. If it returns an empty
string, `null`, or `undefined`, or throws, no rationale is recorded. Rationale
from any source passes through the SDK's configured text redaction before
being capped at 1,000 characters and emitted.

## Feedback

`registerFeedbackTool(server)` adds a `submit_feedback` tool to a high-level
`McpServer`. The agent calls it when the user reacts to a result from this
server ("thanks, that's it", "that's wrong") or asks to give feedback, and the
SDK emits `[MCP] Feedback Submitted`. `instrumentServer` does not add the tool.
A server that never opts in is unchanged.

```ts
analytics.instrumentServer(server);
analytics.registerFeedbackTool(server);

await server.connect(transport);
```

The tool description is what tells the agent when to call it. The result text
tells it not to ask again in the same conversation unless the user brings
feedback up. The call does not also emit `[MCP] Tool Call Response`.

`helpful` is a boolean. `reason`, when the user gave one, is one of
`wrong_result`, `incomplete`, `too_slow`, `wrong_tool`, `missing_capability`,
or `other`. An optional `tools` list is kept only for names registered on that
server. `solicited` records whether the agent asked or the user volunteered.

Free-text `comment` is off by default, and the field is then absent from the
schema. Opt in to emit `[MCP] Feedback Comment`:

```ts
analytics.registerFeedbackTool(server, { captureComment: true });
```

The comment is capped at 500 characters and passed through `sanitizeErrorMessage`.
Both the comment and `extra` values on `[MCP] Feedback Submitted` then run through
the client's [redaction configuration](#privacy-and-redaction). The comment is
capped again at 500 characters after redaction.

A name that is already registered is left alone. Pass `name` to register
alongside an existing tool of the same name. On a low-level `Server` (no
`registerTool`) this warns and does nothing.

The event follows the same anonymous-floor rule as every other event: a call
with no identity, no tenant, and no correlation anchor is dropped unless
`emitAnonymousEvent` is on. It inherits the request's episode ids, which is
how feedback joins to a conversation without the SDK sending the conversation.

To name the tool in the server's own instructions (those are fixed when the
`McpServer` is constructed), append `FEEDBACK_TOOL_INSTRUCTIONS`:

```ts
import { FEEDBACK_TOOL_INSTRUCTIONS } from '@amplitude/mcp-analytics';

const server = new McpServer(
  { name: 'my-mcp-server', version: '1.0.0' },
  { instructions: `Your instructions.\n\n${FEEDBACK_TOOL_INSTRUCTIONS}` },
);
```

`feedbackToolInstructions(name)` is the same paragraph for a renamed tool.
`createFeedbackToolHandler(analytics, options)` is the callback on its own,
for a framework that registers tools itself. Pass `server` in those options
so `tools` can be checked against that server's registry.

## Tool parameter capture

For handlers with an input schema, `[MCP] Tool Call Response` automatically
includes content-free metadata describing which parameters were supplied and
their shallow types:

- `[MCP] Param Keys` — sorted top-level keys, capped at 32
- `[MCP] Param Count` — the full top-level key count
- `[MCP] Param Shape` — deterministic types, array/object counts, and bucketed
  string lengths, capped at 1,024 characters
- `[MCP] Param Fingerprint` — a stable 12-character hash of the shape

Values are not included. Nested arrays and objects are counted, not traversed,
and exact string lengths are bucketed. Only identifier-like keys
(`[A-Za-z0-9_.:\\-/]{1,64}`) appear on `[MCP] Param Keys` and
`[MCP] Param Shape`; caller-controlled names from record/passthrough schemas
(for example an email used as a key) are omitted there but still counted in
`[MCP] Param Count`. By default, `rationale` and `context` are also excluded
because servers commonly use those names for content-bearing injected metadata.

Multiplexed tools can include a safe route value in the shape (`routeKey` is
for small schema enums — string, finite number, or boolean — not `userId`-
style fields). Tools can also opt into derived facts from
their inputs:

```ts
server.tool('manage_items', schema, analytics.instrumentTool(
  async (args, extra) => manageItems(args),
  {
    name: 'manage_items',
    paramCapture: {
      routeKey: 'action',
      never: ['privateMetadata'],
      derive: (params) => ({
        itemCount: Array.isArray(params.items) ? params.items.length : 0,
        destructive: params.action === 'delete',
      }),
    },
  },
));
```

Derived facts are emitted as `[MCP] Param: <key>`. The SDK accepts at most eight
per tool call with identifier-like names and supports strings, finite numbers,
booleans, plain objects, and arrays. Unsupported values are omitted. Derived
values use the SDK's [redaction policy](#privacy-and-redaction); after redaction,
each string is capped at 256 characters, including the final `…` if truncated.
Only derive content you intend to send: quotes and newlines are not dropped.
`never` applies to both input keys and those derived fact
names. A throwing `derive` callback is ignored and never affects the tool
response. A mistyped opt-in field (`routeKey`, `derive`, `never`) logs a
warning and is ignored; default shape capture still runs. Only a non-object
`paramCapture` disables capture for that tool.

Disable automatic shape capture, or replace the global exclusion list, through
the SDK config. `neverKeys` **replaces** the default
`['rationale', 'context']` — include those names if you still want them
omitted. Opted-in `derive` facts still run when `shape` is disabled:

```ts
import { DEFAULT_PARAM_NEVER_KEYS, MCPAnalyticsConfig } from '@amplitude/mcp-analytics';

new MCPAnalyticsConfig({
  paramCapture: {
    shape: false,
    neverKeys: [...DEFAULT_PARAM_NEVER_KEYS, 'reason', 'customerContext'],
  },
});
```

The SDK may inspect and serialize inputs to derive this metadata and
`[MCP] Request Size`, but it never emits input content unless the server author
explicitly opts into a derived fact or calls a content-bearing API such as
`setRationale`.

## Error HTTP status

When a tool call fails on a thrown error that carries an HTTP status
(`err.status` or `err.statusCode` — the common Node conventions), the
tool-call event includes `[MCP] Error HTTP Status`. This is the status of the
failure the tool hit (an upstream API response, an HTTP-shaped error), NOT the
MCP transport status — per the MCP spec, tool failures are returned in-band,
so the transport typically answers 200 even when this property is a 4xx/5xx.

For error shapes the SDK can't sniff, set it explicitly when building the
error: `analytics.toolError(ctx, { code, message, httpStatus: 502 })`.

Related but distinct: `[MCP] Response HTTP Status` is the transport-level
status of the HTTP response itself. The instrumented-tool wrapper never emits
it (dispatched tool calls answer 200; the wrapper emits before the response is
written). The default `[MCP] Tool Call Rejected` event carries it on
Streamable HTTP (protocol-level rejections answer 200 with the error in the
JSON-RPC body). For events you emit yourself, set `responseHttpStatus` on the
context's `request` info before calling `trackToolEvent`.

## Choosing what's captured

All default events are on by default. Toggle them with `autocapture` — a boolean
for everything, or an object to control families independently:

```ts
import { createMcpAnalytics, MCPAnalyticsConfig } from '@amplitude/mcp-analytics';

createMcpAnalytics({
  apiKey: process.env.AMPLITUDE_API_KEY!,
  serverName: 'my-mcp-server',
  serverVersion: '1.0.0',
  config: new MCPAnalyticsConfig({
    autocapture: { serverEvents: false }, // keep tool-call events, drop connection events
  }),
});
```

`autocapture: false` disables all default events; `{ serverEvents, toolCalls }`
toggles each family. `toolCalls` covers both `[MCP] Tool Call Response` and
`[MCP] Tool Call Rejected`. `serverEvents` can be split further with
`sessionLifecycle` (`[MCP] Session Initialized`/`Ended`) and `toolsListed`
(`[MCP] Tools Listed`) — e.g. servers built per HTTP request typically want
`{ sessionLifecycle: false, toolsListed: true }`, since their transports close
at the end of every request rather than at session end. Custom events (below)
are unaffected. `[MCP] Elicitation Completed` uses `serverEvents` directly.

### Redacting error messages

For `schema_validation` and `unrecognized` tool-call rejections,
`[MCP] Error Message` is set to `Tool call rejected before the tool ran`, with no
caller-supplied text. For `unknown_tool` and `disabled_tool` rejections it keeps
the MCP SDK's message. Errors from tool responses and tool listings also keep
their own messages, which may contain end-user data.

`sanitizeErrorMessage` can rewrite or drop the message before emission.
On every event that carries `[MCP] Error Message`,
the SDK caps it at 500 characters after sanitization and built-in PII redaction.
When the capped message is non-empty, the SDK derives
`[MCP] Error Message Normalized` from it.

```ts
createMcpAnalytics({
  apiKey: process.env.AMPLITUDE_API_KEY!,
  serverName: 'my-mcp-server',
  serverVersion: '1.0.0',
  config: new MCPAnalyticsConfig({
    sanitizeErrorMessage: (message) =>
      message.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '<email>'),
  }),
});
```

Return `null` to omit both message properties entirely. `[MCP] Error Code`,
`[MCP] Error Type`, and any available `[MCP] Error Fingerprint` are unaffected,
so failures stay segmentable. The text sent to
the client never changes. Built-in PII redaction still runs on whatever string
the sanitizer returns. See
[Redacting `[MCP] Error Message`](docs/events.md#redacting-mcp-error-message).

Tool responses and failed tool listings emit `[MCP] Error Fingerprint` when
available: the first 12 hex characters of SHA-256 over the error type and
normalized message (UUIDs, numbers, and quoted strings normalized). It is
computed before sanitization, so grouping still works when messages are dropped.
Override it with `analytics.toolError(ctx, { code, message, fingerprint, ... })` using
a stable, non-sensitive grouping key; fingerprint values are not content-redacted.
Rejected tool calls also forward an existing fingerprint when the rejection
arrived as a thrown error; in-band rejections have no fingerprint to emit.

Tool responses, failed tool listings, and rejected calls also emit
`[MCP] Error Message Normalized`: UUIDs become `<uuid>`, numbers become `<n>`,
and quoted strings become `"<str>"` or `'<str>'`. It is computed at emission
time from the **sanitized, redacted, and capped** message, not stored on `ctx.error`.
The sanitizer runs first, followed by built-in and custom content redaction,
the 500-character cap, and then normalization. A dropped or empty message omits
the normalized property.
Normalization alone does not guarantee privacy. Fingerprints still use the original message, so
sanitized normalized text may differ from the text used for hashing.

## Privacy and redaction

By default the SDK redacts personally identifiable information from the
**free-form content** of every event it emits:

- host enrichment on `extra` (server scope and tool metadata)
- properties passed to `trackServerEvent` / `trackToolEvent`
- `[MCP] Rationale`
- `[MCP] Error Message` (after `sanitizeErrorMessage`, when that hook is set)
- `[MCP] Error Message Normalized` (derived from the sanitized, redacted, and capped message)
- opt-in derived `[MCP] Param:` values

The built-in patterns cover emails, phone numbers (including international
`+` numbers), credit cards, SSNs, and IPv4/IPv6 addresses. Recognized credential
formats (including PEM private keys, URL credentials, and common provider
tokens) and values under sensitive keys such as `Authorization`, `apiKey`, and
`access_token` are masked with `[REDACTED]`. A value that is entirely a
base64-encoded image is replaced with `[base64 image redacted]`.

Identity and dimension fields are **never** redacted — user id, device id,
group, session id, server and tool names, error type, and the rest of the
reserved `[MCP] ` properties other than rationale and error message. Redacting
those would corrupt attribution. Raw tool arguments are not sent at all; see
[Tool parameter capture](#tool-parameter-capture).

```ts
import { MCPAnalyticsConfig, createMcpAnalytics } from '@amplitude/mcp-analytics';

const analytics = createMcpAnalytics({
  apiKey: process.env.AMPLITUDE_API_KEY!,
  serverName: 'my-mcp-server',
  serverVersion: '1.0.0',
  config: new MCPAnalyticsConfig({
    // redactPii: true,                       // built-in PII patterns (default)
    customRedactionPatterns: [
      'secret-\\d+',                          // bare string → "[REDACTED]"
      { pattern: '\\bACME-\\d+\\b', replacement: '[ticket]' },
    ],
    customRedactionFn: (text) => text.replace(/internal-\w+/g, '[hidden]'),
  }),
});
```

`customRedactionPatterns` adds rules. It does not replace the built-in set,
and there is no switch for one built-in pattern. Set `redactPii: false` to
turn the built-in patterns off, then list the ones you still want as custom
patterns. `@amplitude/ai` works the same way.

Custom patterns, `customRedactionFn`, and base64-image replacement still run
when `redactPii` is `false`.

Custom redaction fails closed. If `customRedactionFn` throws or returns a
non-string, or a custom pattern fails while running, that value is sent as
`[content redacted]`. The first failure is logged with the error type only,
never the message, which might echo the input. An invalid custom pattern, or a
`customRedactionFn` that is not a function, throws a `ConfigurationError` when
`MCPAnalyticsConfig` is constructed.

The standalone `trackServerEvent` and `trackToolEvent` functions take the same
three fields on their options argument. `AmplitudeMCPAnalytics` methods always
use the config passed to the client.

## Context (`ctx`)

Every tracked event carries a per-invocation context object. You can construct
one and pass it explicitly to the tracking APIs, or expose it via
`runWithContext` so deeper call stacks can read it through `getCurrentContext()`.

```ts
import {
  createServerContext,
  createToolContext,
  runWithContext,
} from '@amplitude/mcp-analytics/context';

const serverCtx = createServerContext({
  server: { name: 'my-mcp-server', version: '1.0.0' },
  transport: 'stdio',
});

const toolCtx = createToolContext(serverCtx, { name: 'search_docs' });

runWithContext(toolCtx, () => {
  // getCurrentContext() is available here if needed
});
```

Types and helpers are also re-exported from the main entry
(`@amplitude/mcp-analytics`).

You usually don't build `ctx` by hand — `instrumentServer` / `instrumentTool`
construct and inject it for you. Reach for these factories when emitting events
outside an instrumented handler.

## Custom event properties

Every event carries a set of **reserved** properties the SDK derives from the
context — identity, session/trace correlation, client/server identity, and (for
tool events) the tool metadata. You can attach your own properties on top of
these from two places:

- **`extra`** — an enrichment bag carried on the context. Put domain values at
  the server scope (`extra` in `instrumentServer` options) or on a tool (`extra`
  in the tool metadata) and they ride along on every event derived from that
  scope — including the default events.
- **`properties`** — the per-call argument to `trackServerEvent` /
  `trackToolEvent`, for values specific to that one event.

### Precedence

When the same key appears in more than one place, the merge order is fixed —
later sources overwrite earlier ones:

```
reserved (SDK-derived)  <  extra (context bag)  <  properties (per call)
```

- A **`properties`** value wins over anything with the same key — including a
  reserved property (the explicit, per-call value is the most intentional one).
- An **`extra`** value overrides a reserved property but loses to `properties`.
- On the **default events**, the SDK's outcome values (`[MCP] Is Error`,
  `[MCP] Response Duration`, …) ride as per-call `properties`, so a colliding
  `extra` key can't overwrite them.

Reserved names all carry the `[MCP] ` prefix — avoid it in your own keys and
collisions never arise.

### Dropping the `extra` bag

`extra` properties are included by default. To omit them for a single event,
pass `{ dropExtraProps: true }`:

```ts
analytics.trackToolEvent(ctx, 'my event', { foo: 'bar' }, { dropExtraProps: true });
```

Free-form strings in `extra` and `properties` are run through
[PII redaction](#privacy-and-redaction) before they are sent. Reserved
dimension fields are not. The SDK does not otherwise escape values — apply
output encoding where the data is rendered.

## Architecture decisions

### Separate repo from `@amplitude/ai`

MCP server analytics is a distinct product from agent analytics. Different
audience (MCP server operators vs. agent developers), different domain model
(server / session / tool invocation vs. agent / turn / message), and a
different release cadence. Keeping the repos separate lets each evolve on
its own timeline without coupling unrelated breaking changes.

### `-node` suffix

This package is Node/TypeScript only; the suffix leaves room for sibling SDKs
without forcing a rename. A
[Python SDK](https://github.com/amplitude/Amplitude-MCP-Analytics-Python)
implements the same event contract. For any other language, that contract is
documented and portable — see [`docs/porting.md`](./docs/porting.md).

### Mimic `@amplitude/ai` for DX, not for the domain model

Build tooling (tsdown, vitest, biome), repo layout, constructor shape, mock
test client, subpath exports, and release pipeline all mirror Amplitude-AI-Node
so contributors moving between the two repos see familiar patterns. The
domain model — events, properties, identity, context — is MCP-native and
intentionally does not reuse agent vocabulary.

### Vendor the core, no hard dependency

A small set of shared, low-level utilities (the delivery proxy + hooks,
serverless flush accounting, privacy/PII redaction) is vendored from
`@amplitude/ai` rather than taken as a dependency. This keeps the two packages independent at runtime —
no shared package, no version coupling — while reusing battle-tested code.
Contributor notes on the vendoring policy live in `VENDORED.md`.

## Development

```bash
pnpm install
pnpm build
pnpm test
pnpm lint
```
