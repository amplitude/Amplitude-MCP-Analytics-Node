# Event reference

Every event `@amplitude/mcp-analytics` sends to Amplitude, with the exact
conditions under which it fires and every property it can carry. For setup and
API usage, see the [README](../README.md).

For installation, peer ranges, and v1/v2 support, see the
[README](../README.md#install) and [MCP SDK compatibility](../README.md#mcp-sdk-compatibility).

Events are delivered through the standard Amplitude Node client (`track()`), so
they land in your project like any other event. All default event names and all
SDK-derived properties carry the `[MCP] ` prefix (including the trailing space)
so they never collide with same-named events or properties sent by other
Amplitude SDKs on the same project.

## Events at a glance

| Event | Fires when | Transports | Toggle |
| -- | -- | -- | -- |
| [`[MCP] Session Initialized`](#mcp-session-initialized) | The `initialize` handshake completes | any transport that handshakes (see below) | `autocapture.serverEvents` |
| [`[MCP] Session Ended`](#mcp-session-ended) | A connection that outlived one request closes, after an initialized session | stdio, session-bearing Streamable HTTP | `autocapture.serverEvents` |
| [`[MCP] Tools Listed`](#mcp-tools-listed) | A `tools/list` request is served | all | `autocapture.serverEvents` |
| [`[MCP] Elicitation Completed`](#mcp-elicitation-completed) | An outgoing `elicitation/create` request settles | transports supporting server-to-client requests | `autocapture.serverEvents` |
| [`[MCP] Tool Call Response`](#mcp-tool-call-response) | An instrumented tool call settles | all | `autocapture.toolCalls` |
| [`[MCP] Tool Call Rejected`](#mcp-tool-call-rejected) | A `tools/call` request fails before any tool callback runs | all | `autocapture.toolCalls` |
| [`[MCP] Feedback Submitted`](#mcp-feedback-submitted) | The opt-in `submit_feedback` tool is called | all | `registerFeedbackTool` (not autocapture) |

Two different things get called "stateless", and they behave differently. Keep
them apart:

**Sessionless transport mode**, on protocol `2025-11-25` and earlier. The host
constructs `StreamableHTTPServerTransport` with `sessionIdGenerator: undefined`,
so no `Mcp-Session-Id` is minted or validated. The `initialize` handshake still
happens — statelessness here is only about the session id. Hosts serve each
request from a fresh transport, and so typically a fresh `McpServer`, in this
mode. Newer SDKs enforce that by throwing when a sessionless transport is
reused; `1.14.0`, the floor of the supported peer range, permits reuse. Nothing
in this SDK depends on which.

**Protocol revision `2026-07-28`**, which is stateless at the *protocol* level.
It removes the `initialize` / `notifications/initialized` handshake outright,
drops `Mcp-Session-Id`, and adds `server/discover`. Every request instead
carries its own protocol version and client identity in `_meta`
(`io.modelcontextprotocol/protocolVersion`,
`io.modelcontextprotocol/clientInfo`).

`2026-07-28` is the **current** protocol revision, and SDK support splits by
package line:

- **`@modelcontextprotocol/sdk` 1.x** (the monolithic v1 package, an optional
  peer) tops out at `2025-11-25` and does not implement the revision. On v1
  the per-request source below therefore reads as absent.
- **The v2 package set** (`@modelcontextprotocol/{core,server,client,…}` 2.0.0)
  **does** implement it: `server/discover`, the per-request `_meta` envelope,
  `subscriptions/listen`, `UnsupportedProtocolVersionError` and the rest. Its
  server reads client identity as `meta[CLIENT_INFO_META_KEY]`, the same key
  this SDK reads.

Note that `@modelcontextprotocol/core` 2.0.0 still exports
`LATEST_PROTOCOL_VERSION = '2025-11-25'`. That is the handshake-era constant
kept for backward compatibility with `2025-11-25`-and-earlier clients, not
v2's ceiling — on `2026-07-28` there is no handshake and each request declares
its own version in `_meta`.

One caveat on the `_meta` source: per-request `clientInfo` is a SHOULD, not a
MUST, so a conforming client may omit it. `resolveClientInfo` remains the way
to guarantee a client name.

What that means per event:

| | Sessionless transport mode | Protocol `2026-07-28` |
| -- | -- | -- |
| `[MCP] Session Initialized` | **Fires.** A handshake still happens, and this is the one default event that can carry a real `[MCP] Client Name` without a [`resolveClientInfo`](#client-identity) callback | **Never fires** — there is no handshake to observe |
| `[MCP] Session Ended` | Does not fire: the connection begins and ends inside one HTTP request, so `[MCP] Session Duration` would be sub-millisecond noise | Never fires |
| `[MCP] Session ID` | `no-session` | `no-session` |
| Client name source | The handshake, per-request `_meta`, or `resolveClientInfo` | Per-request `_meta` or `resolveClientInfo` only |

No protocol session is fabricated in either case. `[MCP] Tools Listed`,
`[MCP] Tool Call Response`, `[MCP] Tool Call Rejected`, and
`[MCP] Feedback Submitted` fire on every transport and every revision. The
feedback event fires only when the server opted in with `registerFeedbackTool`.

The autocaptured events require `instrumentServer(server)` to have been called
before `server.connect()`. `instrumentTool` without a bound server is a no-op
passthrough: the handler runs untouched and nothing is emitted (a one-time
warning is logged). `[MCP] Feedback Submitted` requires both:
`registerFeedbackTool` adds the tool, and `instrumentServer` is what lets the
call emit. Without `instrumentServer` the tool still answers and emits nothing.

### Emission guarantees

- **Best-effort, never throws.** A failure inside the SDK or the Amplitude
  client is swallowed and logged; it never breaks the handler, the `tools/list`
  response, or the connection. Handler exceptions are re-thrown to the MCP SDK
  *after* the failure event is emitted.
- **Aggregate-only floor, with one skip rule.** When no real identity is
  available the SDK emits under a synthetic, anchor-derived identity (see
  [Identity](#identity-on-every-event)). If an event would carry *neither* a
  resolvable identity *nor* a tenant — a fully anonymous request on stateless
  HTTP with no trace context — it is **dropped**, not emitted as noise.
- **`dryRun`** (`MCPAnalyticsConfig`) builds events normally but does not
  deliver them; `debug` logs each emission.

## Identity on every event

Alongside `event_properties`, every event carries the standard Amplitude
identity fields, resolved per request through a fixed fallback chain (first
match wins):

| Order | Source | Identity `resolvedFrom` |
| -- | -- | -- |
| 1 | `analytics.setIdentity({...})` called during the request | `explicit` |
| 2 | `resolveIdentity(authInfo)` callback (per-tool opt-in) returning a non-empty result | `authInfo` |
| 3 | Static identity from `instrumentServer(server, { userId, deviceId, tenant })` | `explicit` |
| 4 | Correlation anchor available (process / session id / trace) | `anchor` |
| 5 | Anonymous per-request floor | `anonymous` |

- **`user_id`** — the resolved user id. At level 4 it is the synthetic key
  `<anchor type>:<anchor value>` for process and trace anchors, or
  `session-id:<SHA-256 digest>` for session anchors. At level 5 it is
  `anonymous:<device id>`.
- **`device_id`** — the resolved device id. When you supply a `userId` without
  a `deviceId`, the SDK derives a stable device id from the anchor (a UUIDv5 of
  the anchor key, under this SDK's private namespace) so calls in the same
  session/process/trace correlate. At level 5 it is a random UUID per request.

  > The `process` anchor value is `<pid>-<random hex>`, not a bare pid. Pids are
  > small integers recycled per machine, so a bare pid made two unrelated
  > servers on different hosts resolve to the same `user_id` and `device_id`.
  > The random component is minted once per process and is stable for that
  > process's lifetime, which is the correlation scope this anchor promises.
  > Changed after v0.4.1, together with the derivation namespace: both are
  > breaking changes for anchor-derived identities, and neither affects an
  > identity you supplied explicitly.
- **`groups`** — set to `{ [tenant.groupType]: tenant.groupValue }` when a
  tenant was provided (via `setIdentity`, `resolveIdentity`, or
  `instrumentServer` options). The tenant is carried on Amplitude `groups`,
  **not** as an event property. Via `resolveIdentity` or the `instrumentServer`
  options a tenant only takes effect alongside a `userId`/`deviceId` from the
  same source; `setIdentity` and manually built contexts can set it on its own.

Amplitude silently drops ids shorter than 5 characters; the SDK warns when a
resolved id is that short.

**Skip rule.** An event whose identity resolved to the anonymous floor (level
5) *and* that has no tenant is dropped entirely. In practice this only affects
stateless Streamable HTTP requests with no identity configured and no
`traceparent` propagated.

### Correlation anchor

The anchor is the per-request correlation key the SDK derives from the
transport. It feeds `[MCP] Anchor Type`, `[MCP] Session ID`, and the synthetic
identity floor:

| Transport | Anchor (`[MCP] Anchor Type`) | Anchor value | `[MCP] Session ID` |
| -- | -- | -- | -- |
| stdio | `process` | Server process id | `no-session` |
| Streamable HTTP, session id present | `session-id` | The transport session id, or the host-supplied session id when the transport has none | SHA-256 of the UTF-8 session id, as 64 lowercase hex characters |
| Streamable HTTP, stateless, valid W3C `traceparent` | `trace` | The 32-hex trace id | `no-session` |
| Streamable HTTP, stateless, no trace context | `anonymous` | Random UUID per request | `no-session` |

A session id is never assumed or fabricated — its absence is what selects the
stateless branch.

The SDK reads the HTTP `traceparent` header first. If it is missing or invalid,
the SDK falls back to `_meta.traceparent` (or the request envelope if the
metadata value is absent). Tool-scope events carry the resulting lowercase
trace id as `[MCP] Trace ID`, even with an explicitly supplied `user_id` or
when a stronger episode anchor is available.

### Client-supplied episode correlation

Clients may supply episode identifiers on every request through `_meta`. The
preferred keys and emitted properties are:

| `_meta` key | Accepted aliases | Event property |
| -- | -- | -- |
| `conversation_id` | `conversationId`, `thread_id`, `threadId`, `openai/session` | `[MCP] Conversation ID` |
| `run_id` | `runId`, `job_id`, `jobId` | `[MCP] Run ID` |
| `turn_id` | `turnId`, `turn_number`, `turnNumber`, `x-codex-turn-metadata.turn_id` | `[MCP] Turn ID` |
| — | `openai/subject` | `[MCP] Subject ID` |

Identifiers must be non-empty strings. Finite numeric values are accepted and
normalized to strings, which is useful for turn numbers.

`openai/session` and `openai/subject` are the keys ChatGPT sends on tool calls:
an anonymized conversation id and an anonymized user id. An unnamespaced
conversation or thread id wins over `openai/session`. `[MCP] Subject ID` is
not copied to `user_id`, and a subject alone does not change the episode
anchor, because one user can have several conversations.

Codex sends its turn id at `_meta["x-codex-turn-metadata"].turn_id`. Any
top-level turn key wins over that nested value. Only `turn_id` is read from
the nested object, and a turn id does not change the episode anchor.

`[MCP] Episode Anchor Type` identifies the strongest boundary available for
the request, and `[MCP] Episode Anchor Confidence` reports its reliability:

| Priority | Anchor type | Confidence | Source |
| -- | -- | -- | -- |
| 1 | `conversation-id` | `high` | Client-supplied conversation/thread id |
| 2 | `run-id` | `high` | Client-supplied run/job id |
| 3 | `transport-session` | `high` | Streamable HTTP session id or stdio process lifetime |
| 4 | `trace` | `medium` | W3C `traceparent` |
| 5 | `inferred` | `low` | No durable client- or transport-supplied boundary |

These properties are emitted on tool-scope events, including `[MCP] Tool Call
Response` and custom events sent through `trackToolEvent`. They are separate
from the transport correlation anchor: client identifiers never overwrite
`[MCP] Session ID`, change `[MCP] Anchor Type`, or alter identity fallback.

### Client capabilities

`[MCP] Client Capabilities` is a sorted, deduplicated list of capability names.
An enabled object or `true` flag adds its dot-separated path (for example,
`elicitation.form` or `roots.listChanged`), up to three levels. The SDK skips
`experimental` and does not record capability values. Paths longer than 100
UTF-16 code units are skipped, and only the first 64 sorted paths are kept.
A per-request declaration
in the MCP envelope or `_meta` takes precedence over the connection's
`initialize` declaration. An explicitly empty declaration clears the inherited
list; empty or unavailable lists are omitted.

### Client identity

Legacy MCP sends the client's self-declared name and version on the
`initialize` request. Protocol `2026-07-28` can carry it on each request.

The SDK resolves `[MCP] Client Name` from these sources, highest precedence
first:

| Source | Available on | Notes |
| -- | -- | -- |
| `instrumentServer({ resolveClientInfo })` | every request | Host callback, given the request's `authInfo` and headers |
| Per-request identity (`io.modelcontextprotocol/clientInfo`) | every request, on protocol `2026-07-28` | The standard source on that revision, which has no handshake. v2 carries the reserved key on the request envelope; a host that still puts it in `_meta` is read from there. Absent on `@modelcontextprotocol/sdk` 1.x, which does not implement the revision. Only a SHOULD, so a client may omit it. The unnamespaced `clientInfo` is accepted as a secondary spelling |
| The `initialize` handshake | the whole connection, when one server instance serves it | Captured off the `initialize` request and cached on the server scope. Unreachable when each request gets a fresh server |
| `instrumentServer({ client })` | this binding | Fixed for the binding's lifetime |
| `User-Agent` header | Streamable HTTP | Supplies the raw User Agent and can identify the client family |

`[MCP] OAuth Client ID` is resolved separately, from `extra.authInfo.clientId`.
It is the one client identifier present on **every** authenticated request with
no host-side state, which makes it the fallback source dimension for stateless
servers and the join key for mapping ids to names.

It is deliberately kept **out** of `[MCP] Client Name`. A `client_id` names a
client *registration*, not a product: under dynamic client registration
(RFC 7591) the same client gets a different id per authorization server and
potentially one per install. Mixing opaque ids into the name would make it
unbounded and non-comparable across servers.

To get a real client name on a stateless server, supply it per request from
something that travels with the request. An authorization server already learns
`client_name` at registration, so a token claim is usually the cleanest path:

```ts
analytics.instrumentServer(server, {
  resolveClientInfo: ({ authInfo }) =>
    typeof authInfo?.client_name === 'string'
      ? { name: authInfo.client_name, nameSource: 'oauth' }
      : undefined,
});
```

Mapping `client_id` to a name in a server-side cache also works, but only where
the process outlives a request — a cold-per-invocation host cannot hold one, and
a cache shared across users must be keyed on the client id rather than the
server scope or the user, or concurrent clients overwrite each other.


A reported name and version come from the same source. If the winning name
has no version, the event omits the version. If no source has a name, an
available version can still be reported on its own. Missing names are emitted
as `unknown`. Matching trims whitespace and ignores case while preserving the
raw emitted values.

The SDK checks the raw Client Name first, then the User-Agent for recognized
products. A User-Agent can supply a surface for a family identified by name
when both signals identify the same family. Automatic events and custom
events built from manual contexts use the same rules.

| Family | Recognized Client Name | Recognized User-Agent | Surface evidence |
| --- | --- | --- | --- |
| `claude` | `Anthropic/ClaudeAI`, `Anthropic/Toolbox`, `local-agent-mode-<key>` | `Claude-User` | `desktop` from `local-agent-mode-<key>` |
| `claude-code` | `claude-code` | `claude-code/<version>` | `cli` from the `(sdk-cli)` User-Agent suffix |
| `chatgpt` | `openai-mcp` | `openai-mcp/<version>` | |
| `codex` | `codex-mcp-client` | `codex-mcp-client/<version>` | |
| `cursor` | `Cursor`, `cursor-vscode` | `Cursor/<version>` | `vscode` from `cursor-vscode` |
| `cline` | `Cline` | | |
| `gemini-cli` | `gemini-cli-mcp-client` | | |
| `opencode` | `opencode` | | |
| `roo-code` | `Roo Code` | | |
| `vscode` | `Visual Studio Code`, `Code - OSS` | | |
| `zed` | `Zed` | | |

The detector recognizes the `(via mcp-remote <version>)` suffix on client
names. When neither signal identifies a recognized family, the SDK emits
`Other` with family source `none`. Generic runtime User-Agents such as
`python-httpx`, `node`, and `undici` do not identify a product. The SDK
omits surface when it cannot determine where the client runs.

## Shared properties

Every event — the four default events *and* custom events emitted through
`trackServerEvent` / `trackToolEvent` — carries these SDK-derived properties:

| Property | Type | Present | Value |
| -- | -- | -- | -- |
| `[MCP] Session ID` | string | always | The lowercase hex SHA-256 digest of the UTF-8 session id when the anchor is a session id; the literal `no-session` otherwise |
| `[MCP] Client Name` | string | always | MCP client name — see [Client identity](#client-identity) for the sources and their precedence; `unknown` when unavailable |
| `[MCP] Client Version` | string | when known | MCP client version, same sources as the name |
| `[MCP] Client Name Source` | string | always | Origin of the raw name: `host`, `oauth` (explicitly tagged), `request-metadata`, `handshake`, or `none` |
| `[MCP] Client Family` | string | always | A recognized family from the table above, or `Other` |
| `[MCP] Client Surface` | string | when identified | `cli`, `desktop`, or `vscode` |
| `[MCP] Client Family Source` | string | always | `client-name`, `user-agent`, or `none` |
| `[MCP] OAuth Client ID` | string | when authenticated | OAuth `client_id` from `extra.authInfo.clientId`, or supplied by a `resolveClientInfo` callback for hosts whose auth does not populate `authInfo`. Never inherited from the connection, so it always describes the request it rides on. Identifies a client *registration*, not a product — see [Client identity](#client-identity) |
| `[MCP] OAuth Scopes` | string[] | when non-empty | Sorted, deduplicated non-blank scopes from the request's `authInfo.scopes` (array or space-delimited string) |
| `[MCP] OAuth Resource` | string | when non-empty | Request's `authInfo.resource`, trimmed; URLs omit username, password, query, and fragment |
| `[MCP] User Agent` | string | when available | Raw HTTP `User-Agent` or a value supplied by the host. Omitted when unavailable |
| `[MCP] Server Name` | string | always | `serverName` from the client options |
| `[MCP] Server Version` | string | when set | `serverVersion` from the client options (always set when instrumented through `instrumentServer`) |
| `[MCP] Server Type` | string | when set | Server classification; only present when set on a manually built context |
| `[MCP] Transport` | string | always | `stdio` or `streamable-http`, auto-detected from the transport passed to `connect()` |
| `[MCP] Anchor Type` | string | always | `session-id`, `trace`, `process`, or `anonymous` — see [Correlation anchor](#correlation-anchor) |
| `[MCP] Protocol Version` | string | when known | `MCP-Protocol-Version` HTTP header, then namespaced request metadata, then compatibility `_meta.protocolVersion`, then the negotiated version from a successful initialize on this connection. An explicit host version is used when no other source is available |
| `[MCP] Auth Type` | string | when configured or inferred | Explicit `instrumentServer({ authType })` wins. Otherwise, `authInfo` with a client ID, scopes, or resource implies `oauth`; `authInfo` without those fields implies `bearer`. Without `authInfo`, the SDK checks the Authorization scheme (`bearer` or `basic`), then whether the `x-api-key` header is present (`api-key`) |

Inferred auth type and OAuth properties are request-local. The SDK does not
collect raw tokens, Authorization credentials, or API key values for telemetry.

On top of these, any **`extra`** enrichment bags in scope ride along as
event properties: the server-scope bag (`extra` in `instrumentServer` options)
on every event, plus the tool-scope bag (`extra` in the tool metadata) on
tool-scope events. See [Property precedence](#property-precedence).

## `[MCP] Session Initialized`

Marks the start of a protocol session.

- **Fires when:** the MCP `initialize` request succeeds (the SDK wraps that
  request handler). It captures `clientInfo` from the request and the
  negotiated protocol version from the response.
- **Transports:** any transport that performs the handshake. Sessionless
  transport mode still does, so the event fires there — with
  `[MCP] Session ID: no-session`, since no protocol session exists to report,
  and it is the one default event that can carry a real `[MCP] Client Name`
  there without a [`resolveClientInfo`](#client-identity) callback. Protocol
  revision `2026-07-28` has no handshake, so it never fires there at all. See
  [Events at a glance](#events-at-a-glance).
- **Toggle:** `autocapture.serverEvents`.
- **Identity:** resolved at the handshake from the static `instrumentServer`
  identity, else the anchor (the legacy transport's session id, or the process
  on stdio). Per-request sources (`setIdentity`, `resolveIdentity`) don't apply
  — no tool call is in flight.

**Properties:** the [shared properties](#shared-properties) and the
server-scope `extra` bag only; this event has no event-specific properties.

## `[MCP] Session Ended`

Marks the end of a protocol session.

- **Fires when:** the transport closes (the SDK chains the server's `onclose`)
  — but only when `[MCP] Session Initialized` was emitted for that connection
  first **and** the transport itself outlived the request that opened it.
  Never-initialized connections never emit it, and neither does a transport
  built per request, where the connection lives and dies inside one request and
  `[MCP] Session Duration` would be noise.

  Persistence is read from the transport, not from the correlation anchor: a
  session id supplied via `instrumentServer({ sessionId })` gives a
  `session-id` anchor while the host still runs one transport per request, so
  keying off the anchor would report a live host-managed session as ended on
  every request.
- **Transports:** stdio, and Streamable HTTP where the transport mints and
  reuses a session id.
- **Toggle / identity:** as `[MCP] Session Initialized`; the event reuses the
  raw client name, version, and name source resolved at the handshake.
  The initialize request's HTTP User-Agent is scoped to the start event.

**Event-specific properties:**

| Property | Type | Present | Value |
| -- | -- | -- | -- |
| `[MCP] Session Duration` | number (ms, integer) | when known | Wall-clock time from the `initialize` handshake to transport close, rounded to the nearest millisecond |

## `[MCP] Tools Listed`

Reports each `tools/list` request the server serves, with the live tool set at
call time (tools added or removed after `connect()` are reflected).

- **Fires when:** the server's `tools/list` handler returns **or throws**. The
  handler's behavior is unchanged — its result or throw passes through
  untouched.
- **Transports:** all. On stateless HTTP the [skip rule](#emission-guarantees)
  applies per request.
- **Toggle:** `autocapture.serverEvents`.
- **Identity:** resolved per request through the full fallback chain (minus
  `setIdentity`, which needs a tool handler in flight).

**Event-specific properties:**

| Property | Type | Present | Value |
| -- | -- | -- | -- |
| `[MCP] Is Error` | boolean | always | `true` when the `tools/list` handler threw |
| `[MCP] Tool Count` | number | always | Number of tools returned. Always the **true total**, even when the names list is truncated; `0` on failure |
| `[MCP] Tool Names` | string[] | when ≥ 1 tool | The returned tool names, capped at **100** entries |
| `[MCP] Tool Names Truncated` | boolean | only when capped | `true` when more than 100 names were returned and the list was truncated; absent otherwise |
| `[MCP] Response Duration` | number (ms, integer) | always | Wall-clock duration of the `tools/list` handler |
| `[MCP] Response Size` | number (bytes) | on success, when serializable | Serialized byte size of the full `tools/list` result |
| `[MCP] Error Message` | string | on failure | Message of the classified error |
| `[MCP] Error Code` | string | on failure, when a specific code is known | Machine-readable error identifier — see [Error classification](#error-classification) |
| `[MCP] Error Type` | string | on failure | Error category — see [Error classification](#error-classification) |
| `[MCP] Error Fingerprint` | string | when the classified error has a non-empty fingerprint | Stable error grouping key — see [Error classification](#error-classification) |
| `[MCP] Error Message Normalized` | string | when the sanitized and content-redacted message is non-empty | Normalization of the redacted message — see [Error classification](#error-classification) |

## `[MCP] Elicitation Completed`

Emits once when an outgoing `elicitation/create` request succeeds or fails.
It measures the request round trip, not any validation performed by the caller
after the response. This covers the push request, not the stateless
`InputRequiredResult` / retry flow.

- **Toggle:** `autocapture.serverEvents`.
- **Context:** the active instrumented tool context, if any; otherwise the
  connection context. The usual [skip rule](#emission-guarantees) applies.
- **Privacy:** the prompt, requested schema, URL, and response content are
  never captured. Failures use a fixed error message rather than client error
  text, which can echo elicitation data.

| Property | Type | Present | Value |
| -- | -- | -- | -- |
| `[MCP] Elicitation Action` | string | when recognized on success | `accept`, `decline`, or `cancel` |
| `[MCP] Elicitation Mode` | string | when specified on the wire | `form` or `url` |
| `[MCP] Response Duration` | number (ms, integer) | always | Wall-clock duration of the request |
| `[MCP] Is Error` | boolean | always | `true` when the request fails; declining or canceling is not an error |
| `[MCP] Error Message`, `[MCP] Error Message Normalized` | string | on failure unless dropped by sanitization | Fixed error message and its normalized form |
| `[MCP] Error Code`, `[MCP] Error Type`, `[MCP] Error Fingerprint` | string | on failure, code only when a numeric or recognized transport code is known | Error classification and grouping |

## `[MCP] Tool Call Response`

The default tool-execution event — one per call of a handler wrapped with
`instrumentTool`.

- **Fires when:** the wrapped handler settles: returns (sync or async), throws,
  or rejects. On failure the event is emitted **before** the error is re-thrown
  to the MCP SDK.
- **A call counts as a failure when** the handler throws/rejects, **or** it
  returns an in-band error result (`CallToolResult` with `isError: true`).
- **Transports:** all. The stateless-HTTP skip rule applies per request.
- **Toggle:** `autocapture.toolCalls`. When off, the wrapper still builds and
  provides `ctx` (so `setIdentity` and custom events keep working) but emits no
  default event.
- **Identity:** resolved per request through the full fallback chain,
  including `setIdentity` calls made inside the handler and the
  `resolveIdentity` callback passed to `instrumentTool`.

**Event-specific properties** (on top of the shared set):

| Property | Type | Present | Value |
| -- | -- | -- | -- |
| `[MCP] Tool Name` | string | always | `name` from the tool metadata |
| `[MCP] Tool Owner` | string | when set | `owner` from the tool metadata |
| `[MCP] Tool Tags` | string[] | when set, non-empty | `tags` from the tool metadata |
| `[MCP] Tool Category` | string | when set, non-empty | `category` from the tool metadata |
| `[MCP] Model Name` | string | when available | Model ID from client metadata or the optional self-reported tool argument |
| `[MCP] Model Source` | string | when a model was captured | `client-metadata` or `self-reported` |
| `[MCP] Conversation ID` | string | when supplied in request `_meta` | Host conversation/thread identifier |
| `[MCP] Run ID` | string | when supplied in request `_meta` | Agent run or batch job identifier |
| `[MCP] Turn ID` | string | when supplied in request `_meta` | Turn identifier or normalized turn number |
| `[MCP] Subject ID` | string | when ChatGPT sends `openai/subject` | Anonymized ChatGPT user id. Not `user_id`, and not an episode boundary |
| `[MCP] Trace ID` | string | when valid W3C trace context is propagated | The 32-character lowercase hexadecimal trace id |
| `[MCP] Episode Anchor Type` | string | always | `conversation-id`, `run-id`, `transport-session`, `trace`, or `inferred` |
| `[MCP] Episode Anchor Confidence` | string | always | `high`, `medium`, or `low` |
| `[MCP] Is Error` | boolean | always | `true` on a thrown exception or an in-band `isError` result |
| `[MCP] Response Duration` | number (ms, integer) | always | Wall-clock handler duration, rounded |
| `[MCP] Request Size` | number (bytes) | schema-taking handlers, when serializable | Serialized byte size of the tool's arguments (the handler's first parameter). Absent for handlers registered without an input schema |
| `[MCP] Response Size` | number (bytes) | when the handler returned, when serializable | Serialized byte size of the returned `CallToolResult`. Absent when the handler threw |
| `[MCP] Param Keys` | string[] | schema-taking handlers, unless shape capture is disabled | Sorted top-level identifier-like parameter keys, capped at 32. Globally/tool-excluded keys and names that are not `[A-Za-z0-9_.:\\-/]{1,64}` are omitted |
| `[MCP] Param Count` | number | schema-taking handlers, unless shape capture is disabled | Top-level supplied key count after global/tool exclusions. Includes names omitted from `[MCP] Param Keys` |
| `[MCP] Param Shape` | string | schema-taking handlers, unless shape capture is disabled | Deterministic shallow shape: types, bucketed string lengths, and array/object counts. Capped at 1,024 characters including the visible `…` marker |
| `[MCP] Param Fingerprint` | string | schema-taking handlers, unless shape capture is disabled | First 12 hexadecimal characters of SHA-256 over the emitted shape |
| `[MCP] Param: <key>` | string, finite number, boolean, plain object, or array | when the tool declares a valid `paramCapture.derive` fact | Tool-authored derived metadata after redaction |
| `[MCP] Error Message` | string | on failure | Message of the classified error |
| `[MCP] Error Code` | string | on failure, when a specific code is known | Machine-readable error identifier — the host's `code` from `analytics.toolError()`, or a thrown error's own `err.code`. Absent for a bare thrown exception with no code |
| `[MCP] Error Type` | string | on failure | Error category — see [Error classification](#error-classification) |
| `[MCP] Error Fingerprint` | string | when `ctx.error.fingerprint` is non-empty | Stable error grouping key, even when the message is dropped — see [Error classification](#error-classification) |
| `[MCP] Error Message Normalized` | string | when the sanitized and content-redacted message is non-empty | Normalization of the redacted message — see [Error classification](#error-classification) |

The tool-scope `extra` bag (from the tool metadata) and the server-scope bag
both ride along as additional properties. The bag is read at emit time, so a
handler may enrich `ctx.tool.extra` mid-call and the values land on this event.

**Example** (success, legacy Streamable HTTP, OAuth-resolved identity):

```json
{
  "event_type": "[MCP] Tool Call Response",
  "user_id": "user-123",
  "device_id": "18ac030b-d5ba-5b6a-a79f-ad6b992b1ef4",
  "groups": { "org id": "456" },
  "event_properties": {
    "[MCP] Session ID": "c7aa09cd25da8b6ab686f96da282d29ce9a7a2a0d7c27e1e359eb2cac6fbfaaf",
    "[MCP] Client Name": "cursor",
    "[MCP] Client Name Source": "request-metadata",
    "[MCP] Client Family": "cursor",
    "[MCP] Client Family Source": "client-name",
    "[MCP] Client Version": "0.40",
    "[MCP] OAuth Client ID": "c7f1a0d2-9b3e-4a11-8f6c-2d5e7b9a0c13",
    "[MCP] User Agent": "node",
    "[MCP] Server Name": "my-mcp-server",
    "[MCP] Server Version": "1.0.0",
    "[MCP] Transport": "streamable-http",
    "[MCP] Anchor Type": "session-id",
    "[MCP] Protocol Version": "2025-11-25",
    "[MCP] Auth Type": "oauth",
    "[MCP] Tool Name": "search_docs",
    "[MCP] Tool Owner": "docs-team",
    "[MCP] Is Error": false,
    "[MCP] Response Duration": 184,
    "[MCP] Request Size": 64,
    "[MCP] Response Size": 2048,
    "[MCP] Param Keys": ["limit", "query"],
    "[MCP] Param Count": 2,
    "[MCP] Param Shape": "limit:num;query:str[1-32]",
    "[MCP] Param Fingerprint": "a93d18c6a9ed",
    "feature flag": "new-ranker"
  }
}
```

### Model attribution

The SDK uses the first non-blank `.model` string in the request's
`io.modelcontextprotocol/aiInvocation` envelope (MCP v2), the same key in
`_meta`, or `_meta['x-codex-turn-metadata']`. If none supplies a model,
instrumented tools can use the optional `llm_model` argument. Blank values
and `unknown` (case-insensitive) are ignored for self-reporting. Model attribution
is never reused on later requests, and self-reported values are unverified.

The SDK does not replace an existing application-defined `llm_model` parameter.
Its own `llm_model` argument is removed before validation and invocation, so it
does not contribute to `[MCP] Request Size` or parameter capture.
Set `captureModel: false` in `MCPAnalyticsConfig` before submitting to the
ChatGPT or Claude app directory. That removes the synthetic argument but does
not disable passive metadata.

### Parameter capture

Shape capture is on by default. It reads only the handler's parsed,
schema-validated argument object. Parameter values are represented only by
types, collection counts, and bucketed string lengths; nested content is never
walked. `[MCP] Param Keys` is capped at 32, while `[MCP] Param Count` is
uncapped, so `Param Count > Param Keys.length` indicates omitted keys. Shape
truncation happens only at a complete `key:type` boundary, and the 1,024
character limit includes the final `…`.

`MCPAnalyticsConfig({ paramCapture: { shape: false } })` disables shape
capture. `neverKeys` **replaces** the global exclusion list, which defaults to
`['rationale', 'context']` — include those names if you still want them
omitted. Pass `[]` to exclude nothing globally. `McpToolMeta.paramCapture.never`
adds per-tool exclusions and also drops matching derived fact names. A declared
`routeKey` contributes a `route=<value>` prefix only for a small schema enum:
an identifier-like string, a finite number, or a boolean. Do not point it at
high-cardinality id fields.

Servers can also opt in through `McpToolMeta.paramCapture.derive`. It emits up
to eight `[MCP] Param: <key>` facts. Property suffixes must be bounded
identifier-like names. Values are redacted recursively and each string is capped
at 256 characters after redaction, including the trailing `…` if truncated.
Unsupported values such as `NaN` and `Infinity` are omitted. A callback
that throws or returns the wrong shape emits no derived facts and cannot affect
the handler.

A mistyped opt-in field on `paramCapture` logs a warning and is ignored;
default shape capture still runs. Only a non-object `paramCapture` disables
capture for that tool. Capture does not run at all when `instrumentServer` has
not bound a server, preserving `instrumentTool`'s no-op passthrough.

## `[MCP] Tool Call Rejected`

Reports each `tools/call` request that fails **before any tool callback
runs**: the requested tool doesn't exist (or is disabled), or the arguments
fail input-schema validation. No handler executes, so these would otherwise be
invisible — `[MCP] Tool Call Response` only fires for dispatched calls.
Parameter capture does not run for this event: rejected arguments are
unvalidated and may contain arbitrary input.

How the MCP SDK reports such a failure to the client depends on its version, and
this event covers both. Through `@modelcontextprotocol/sdk` 1.20 the `tools/call`
handler threw and the client received a JSON-RPC error envelope; from 1.21 the
handler catches internally and returns an in-band `isError` result instead. The
event fires either way, so `[MCP] Tool Call Rejected` means the same thing across
the SDK range the package supports (`>=1.14.0`).

This is a separate event on purpose. `[MCP] Tool Call Response`'s dimensions
are execution-scoped (tool metadata, handler duration, request size); a
rejected request has none of them. And the attempted name is unvalidated
caller input — hallucinated, mistyped, or since-removed tool names — so it
rides on `[MCP] Attempted Tool Name` and never lands on the `[MCP] Tool Name`
reserved key that per-tool dashboards slice on.

- **Fires when:** the server's `tools/call` request handler fails — by throwing,
  or by returning an `isError` result on SDKs >= 1.21 — and no
  `instrumentTool`-wrapped callback ran for that request. The handler's own
  behavior passes through untouched. A call that reached a tool callback never
  emits this event — even when the protocol layer fails after dispatch (e.g.
  output-schema validation) — it is reported on `[MCP] Tool Call Response`
  instead, so one request never lands on both.
- **Not emitted for** a tool that is registered but not wrapped with
  `instrumentTool` and returns its own `isError` result. On SDKs >= 1.21 that is
  shaped identically to a rejection, so the SDK requires positive evidence
  before reporting one: the name is absent or disabled in the tool registry,
  the message carries the SDK's `MCP error <code>:` prefix, or a registered
  enabled tool failed with input-validation wording (v2 reports that wording
  without the prefix). An uninstrumented tool's own failure is left
  unreported rather than misfiled as `protocol_error`.
- **Not emitted for output-schema failures**, which happen *after* the callback
  returns. An instrumented tool is covered by the dispatch marker, but an
  uninstrumented one's callback runs unobserved, so output-validation wording is
  what keeps it out of this event — it already executed, and reporting it here
  would contradict the event's meaning.
- **Not covered:** failures the MCP server itself never sees — e.g. a
  transport- or host-level `4xx` for an invalid session id, written before the
  request reaches the protocol layer. Emit those from your host if you need
  them.
- **Transports:** all. On stateless HTTP the [skip rule](#emission-guarantees)
  applies per request.
- **Toggle:** `autocapture.toolCalls`.
- **Identity:** resolved per request through the full fallback chain (minus
  `setIdentity`, which needs a tool handler in flight).

**Event-specific properties:**

| Property | Type | Present | Value |
| -- | -- | -- | -- |
| `[MCP] Attempted Tool Name` | string | always | `params.name` as sent by the client — unvalidated input, capped at **200** characters |
| `[MCP] Rejection Reason` | string | always | Why the call was rejected: `unknown_tool`, `disabled_tool`, `schema_validation`, or `unrecognized` — see [Telling rejections apart](#telling-rejections-apart) |
| `[MCP] Is Error` | boolean | always | Always `true` — every rejection is a failure |
| `[MCP] Error Message` | string | unless dropped by [`sanitizeErrorMessage`](#redacting-mcp-error-message) | `Tool call rejected before the tool ran` for `schema_validation` and `unrecognized`, with no caller-supplied text; the MCP SDK's message for `unknown_tool` and `disabled_tool`. Both go through [sanitization and redaction](#redacting-mcp-error-message) |
| `[MCP] Error Code` | string | when recoverable | The JSON-RPC error code the client received (e.g. `-32602` invalid params, `-32601` method not found). SDKs >= 1.21 discard the numeric code and keep it only in the message text, so it is parsed back out from there; absent when neither source yields one |
| `[MCP] Error Type` | string | always | Always `protocol_error` — see [Error classification](#error-classification) |
| `[MCP] Error Fingerprint` | string | when rejection arrived as a thrown error | Existing classified fingerprint; absent for in-band rejections |
| `[MCP] Error Message Normalized` | string | when the sanitized and content-redacted message is non-empty | Normalization of the redacted rejection message; available for thrown and in-band rejections |
| `[MCP] Response Duration` | number (ms, integer) | always | Wall-clock duration of the `tools/call` handler |
| `[MCP] Response Size` | number (bytes) | when serializable | Serialized byte size of the response the client received — the `isError` result on SDKs >= 1.21, the JSON-RPC error envelope on earlier ones |
| `[MCP] Response HTTP Status` | number | Streamable HTTP only | `200` — protocol-level rejections answer HTTP 200 with the error in the JSON-RPC body. Absent over stdio, which has no HTTP status |

### Telling rejections apart

The MCP SDK raises `InvalidParams` for every pre-dispatch failure, so all three
causes arrive with the **same** `[MCP] Error Code` (`-32602`) and the same
`[MCP] Error Type` (`protocol_error`). Neither one distinguishes them, and
`[MCP] Error Message` may be fixed, rewritten, or dropped.

`[MCP] Rejection Reason` carries the cause structurally instead. It contains no
caller data, so it is unaffected by sanitization:

| Value | Meaning |
| -- | -- |
| `unknown_tool` | The requested name is not registered — hallucinated, mistyped, or since removed. Pair with `[MCP] Attempted Tool Name` to see which names clients expect |
| `disabled_tool` | Registered but turned off via `tool.disable()` |
| `schema_validation` | The name resolved, but the payload failed the tool's schema |
| `unrecognized` | A pre-dispatch failure that could not be attributed further |

The values are not all equally robust, and it is worth knowing which is which
before building on them:

- `unknown_tool` and `disabled_tool` are read from the server's own tool
  registry. They do not depend on message wording at all (wording is consulted
  only for a low-level `Server`, which has no registry).
- **`schema_validation` is matched from the SDK's error text.** The registry can
  prove the name resolved but not why the call failed, so this one value is
  derived from prose. It is the least durable of the four: the MCP SDK has
  reworded this message before (1.14's `Invalid arguments for tool x` became
  `Input validation error: ...` by 1.21), and a future reword would surface as
  `unrecognized` rather than `schema_validation`. Treat a sudden shift between
  those two buckets after an SDK upgrade as a wording change, not a behavior
  change.

A registered, live tool that fails pre-dispatch for some other reason is reported
as `unrecognized` rather than being labelled a schema problem it may not be.

## `[MCP] Feedback Submitted`

Opt-in. Emitted when the agent calls the `submit_feedback` tool registered by
`registerFeedbackTool`. It is the direct "did this help?" signal: the agent
reports what the user expressed, and the SDK does not read any other tool's
result to infer it.

`instrumentServer` does not register the tool. A server that never calls
`registerFeedbackTool` is unchanged.

- **Fires when:** the feedback tool's callback runs with a boolean `helpful`.
  A payload that fails the tool's schema never reaches the callback, so it is
  a [`[MCP] Tool Call Rejected`](#mcp-tool-call-rejected) instead, like any
  other tool.
- **Not paired with** `[MCP] Tool Call Response`. The feedback call is not an
  instrumented tool execution, and counting it there would mix a survey with
  tool usage.
- **Transports:** all. The stateless-HTTP skip rule applies per request. A
  fully anonymous, tenant-less call is dropped unless `emitAnonymousEvent` is
  on — the same rule as every other event.
- **Toggle:** there is no autocapture flag. Registering the tool is the opt-in.
  `autocapture.toolCalls: false` does not suppress this event.
- **Identity and correlation:** tool-scope. The event inherits identity,
  client, server, transport, and the episode ids (`[MCP] Conversation ID`,
  `[MCP] Run ID`, `[MCP] Turn ID`, anchor type and confidence) from the
  request. Those ids are how a later pipeline joins feedback to an episode.
  The event carries no conversation content.
- **Listed:** the tool is a real tool, so it is included in
  `[MCP] Tools Listed`.

The tool result returned to the agent is static text. It does not echo the
arguments. It tells the agent the feedback was recorded and not to ask again
in the conversation unless the user raises it.

**Event-specific properties** (on top of the shared tool-scope set):

| Property | Type | Present | Value |
| -- | -- | -- | -- |
| `[MCP] Tool Name` | string | always | The registered name, default `submit_feedback` |
| `[MCP] Feedback Helpful` | boolean | always | The `helpful` argument |
| `[MCP] Feedback Reason` | string | when the agent sent a known reason | One of `wrong_result`, `incomplete`, `too_slow`, `wrong_tool`, `missing_capability`, `other`. Any other value is dropped |
| `[MCP] Feedback Solicited` | boolean | when the agent sent a boolean | `true` when the agent asked, `false` when the user volunteered it. Omitted rather than guessed |
| `[MCP] Feedback Tool Names` | string[] | when at least one name matched the server's registry | Up to 8 names, deduplicated, in the order given. Names that are not registered on that server are dropped. Omitted entirely when the registry cannot be read |
| `[MCP] Feedback Has Comment` | boolean | always | `true` when comment capture is on and the user supplied a non-empty comment, including when redaction then drops the text |
| `[MCP] Feedback Comment` | string | when comment capture is on and the text survived redaction | Capped at 500 characters, passed through [`sanitizeErrorMessage`](#redacting-mcp-error-message) and the client's redaction configuration, then capped again at 500 characters. Absent when `captureComment` is left at its default `false` |

`comment` is off by default, and the field is then absent from the tool schema
so the agent is not asked for free text. Turn it on with
`registerFeedbackTool(server, { captureComment: true })`.

Both `[MCP] Feedback Comment` and `extra` values on this event run through the
client's [redaction configuration](../README.md#privacy-and-redaction), including
the `redactPii` setting and any custom patterns or function.

`unrecognized` is the deliberate catch-all whenever the cause cannot be
established: a low-level `Server` (which has no registry) whose message wording
is also unfamiliar, or a pre-dispatch failure mode a future SDK introduces. The
rejection is still recorded with its code and duration — only the attribution is
withheld. If you see `unrecognized` climbing after an SDK upgrade, that is the
signal to look at what upstream added.

## Error classification

`[MCP] Error Type` is a **closed, SDK-owned** set — the SDK assigns it; hosts
never pick it. It appears on `[MCP] Tool Call Response`, `[MCP] Tools Listed`,
and `[MCP] Tool Call Rejected`, and carries one of:

| Value | Meaning |
| -- | -- |
| `returned_error` | The tool returned an in-band error result (`isError: true`), including everything built with `analytics.toolError()` |
| `thrown_exception` | The handler threw a JavaScript `Error` not matching a more specific rule |
| `timeout` | The thrown error was an `AbortError` |
| `transport_error` | The thrown error carried a Node network error code (`ECONNREFUSED`, `ECONNRESET`, `ENOTFOUND`, `ETIMEDOUT`, `EPIPE`, `EAI_AGAIN`) |
| `rate_limited` | An otherwise-unclassified thrown error carried HTTP status 429 (timeout and transport classifications take precedence). Also sets `retrySuggested` on `ctx.error` |
| `protocol_error` | A `tools/call` failed before dispatch (unknown tool, input-schema validation) — always the type on `[MCP] Tool Call Rejected` |
| `unknown` | A non-`Error` value was thrown |

Thrown values are classified automatically. For in-band error results, the
default is `returned_error` with `[MCP] Error Message` taken from the result's
text content; to attach a machine-readable code and control the message, build
the result with `analytics.toolError(ctx, { code, message, ... })` — the
structured error is stored on `ctx.error` and the event reports your values.
Host-built errors are always `returned_error`; describe the specific failure
through the free-form **`code`** (emitted as `[MCP] Error Code`), not the type.

`[MCP] Error Message` and `[MCP] Error Type` are emitted on a failure (the
message unless [`sanitizeErrorMessage`](#redacting-mcp-error-message) drops it).
`[MCP] Error Code` is the finer-grained companion to the type and is emitted
**only when a specific identifier is known** — a host `code`, a Node/syscall
`err.code`, or a JSON-RPC code.
It is omitted for a bare thrown exception rather than echoing the type, so its
presence means "there is a specific known reason." The rest of the structured
error (`recoverable`, privacy-safe `stackHash`, …) stays on
`ctx.error`, where a custom event can pick it up.

`[MCP] Error Fingerprint` groups repeated failures on `[MCP] Tool Call Response`
and `[MCP] Tools Listed`. By default it is the first 12 hex characters of the
SHA-256 hash of `type:normalizedMessage`: UUIDs, numbers, and quoted strings
are normalized before hashing. Hosts can override it with
`analytics.toolError(ctx, { code, message, fingerprint, ... })`. Use a non-sensitive,
stable grouping value for overrides, not raw message text or personal data.
The fingerprint is computed before message sanitization and is still emitted
when `sanitizeErrorMessage` drops the message. It is a dimension, not free text,
so built-in and custom content redaction do not rewrite it.
`[MCP] Tool Call Rejected` also forwards the existing classified fingerprint
when a rejection arrived as a thrown error (SDKs <= 1.20 and surviving throw
paths on newer SDKs). This fingerprint retains the original classified type,
even though the event's `[MCP] Error Type` is `protocol_error`. In-band
rejections on SDKs >= 1.21 build protocol-rejection fields without a fingerprint;
the SDK does not invent one for those paths.

`[MCP] Error Message Normalized` is a readable grouping value on tool responses,
failed tool listings, and rejected tool calls. It is computed at emission time
from the **sanitized, redacted, and capped** message using the same normalization as fingerprints:
UUIDs become `<uuid>`, numbers become `<n>`, and quoted strings become
`"<str>"` or `'<str>'`. For example, `Record 550e8400-e29b-41d4-a716-446655440000 retry 42`
becomes `Record <uuid> retry <n>`. Empty or dropped messages omit this property.
Built-in and custom content redaction run on the sanitized message before
the 500-character cap and normalization, so context-dependent redaction rules
see the original message structure.
Normalization itself is not a privacy guarantee. The normalized message is not
stored on `ctx.error`, so the original structured error and fingerprint remain
unchanged. Because sanitization and content redaction happen before normalization, this text may
differ from the normalized raw message used to compute the fingerprint.

### Redacting `[MCP] Error Message`

For `schema_validation` and `unrecognized` tool-call rejections,
`[MCP] Error Message` is set to `Tool call rejected before the tool ran`, with no
caller-supplied text. `unknown_tool` and `disabled_tool` rejections keep the MCP
SDK's message. Tool responses and tool listings also keep their own error
messages. These original messages can contain end-user data — for example,
`No subscriber found for "jane@example.com"`.

`sanitizeErrorMessage` rewrites or drops the message before either property is emitted.
On every event that carries `[MCP] Error Message`, the SDK caps it at 500 characters
after sanitization and built-in PII redaction. `[MCP] Error Message Normalized`
is derived from the capped message.
Return a replacement string, or `null` to omit it entirely:

```ts
import { MCPAnalyticsConfig } from '@amplitude/mcp-analytics';

new MCPAnalyticsConfig({
  // Redact, keeping the shape of the message for debugging:
  sanitizeErrorMessage: (message) =>
    message.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '<email>'),
});

new MCPAnalyticsConfig({
  // Or drop the property outright:
  sanitizeErrorMessage: () => null,
});
```

It applies to every event that carries the property — `[MCP] Tools Listed`,
`[MCP] Tool Call Response`, `[MCP] Tool Call Rejected`, and
`[MCP] Elicitation Completed` — so no code path can
bypass it. The same function redacts `[MCP] Feedback Comment` when comment
capture is on. `[MCP] Error Code`, `[MCP] Error Type`, and any available
`[MCP] Error Fingerprint` are untouched, which keeps
failures segmentable with no message text in the event stream. `[MCP] Feedback
Has Comment` stays set when the comment text is dropped, so the existence of a
comment is still visible.

The sanitizer runs first and sees the original message, except that elicitation
failures supply a fixed message instead of forwarding client text. Built-in PII redaction
(`redactPii`, on by default) then runs on whatever string it returns, so an
email left in the rewritten message is still replaced. Custom patterns and the
custom redaction function run next. Only then is the normalized property derived
from the redacted message; it is never independently redacted from raw normalized text.
Returning `null` omits both properties before redaction; an empty string after
sanitization or redaction omits the normalized property. With no sanitizer configured,
content redaction still runs before normalization. See
[Privacy and redaction](../README.md#privacy-and-redaction) for the patterns,
custom rules, and which fields are exempt.

Two deliberate behaviors: the sanitizer never sees a successful call, and it
**fails closed**. A sanitizer that throws (or returns anything other than a
string) omits both message properties rather than falling back to the raw message — the
value it exists to suppress is never emitted because the function was buggy. The
rest of the event is unaffected, and the tool response never breaks.
`customRedactionFn` also fails closed, but replaces the value with
`[content redacted]` instead of omitting the property.

The message reaching the client is never modified; this affects telemetry only.
To control the client-facing text as well, build the result with
`analytics.toolError(ctx, { code, message })`.

## Custom events

`trackServerEvent(ctx, name, properties?, options?)` and
`trackToolEvent(ctx, name, properties?, options?)` emit your own events with
the same treatment as the defaults:

- They inherit the full [shared property set](#shared-properties) (plus, for
  `trackToolEvent`, the tool-scope reserved properties) and the `extra` bags.
- The [skip rule](#emission-guarantees) and best-effort guarantee apply.
- Event names are yours verbatim — the SDK does not prefix them. Avoid the
  `[MCP] ` prefix, which is reserved for SDK-emitted names and properties.
- Pass `{ dropExtraProps: true }` to omit the `extra` bags from one event.

### Property precedence

Properties merge in a fixed order — **later sources overwrite earlier ones**:

```
reserved (SDK-derived)  <  extra (context bag)  <  properties (per call)
```

- A per-call `properties` value wins over everything, including a same-named
  reserved property.
- An `extra` value wins over a reserved property but loses to `properties`.
- On the **default events**, the SDK's own outcome values (`[MCP] Is Error`,
  `[MCP] Response Duration`, sizes, error fields, `[MCP] Session Duration`,
  `[MCP] Tool Count`, …) are passed as per-call properties, so a colliding
  `extra` key cannot overwrite them.

All reserved names carry the `[MCP] ` prefix — keep it out of your own keys
and collisions never arise.

Free-form strings in `extra` and per-call `properties` are redacted before
delivery. Reserved dimension fields — user id, device id, group, session id,
server and tool names, error type, and the other `[MCP] ` properties except
`[MCP] Rationale`, `[MCP] Error Message`, and `[MCP] Error Message Normalized` — are not.
These free-text properties and opt-in `[MCP] Param:` values are redacted. The SDK
does not escape those strings. Apply output encoding
where the data is rendered. See
[Privacy and redaction](../README.md#privacy-and-redaction).

## Measurement conventions

- **Durations** (`[MCP] Response Duration`, `[MCP] Session Duration`) are
  wall-clock milliseconds, rounded to the nearest integer.
- **Sizes** (`[MCP] Request Size`, `[MCP] Response Size`) are the UTF-8 byte
  length of the value's JSON serialization — the payload semantics, not the
  bytes on the wire. Omitted when the value isn't JSON-serializable.

## Property index

Every property the SDK can emit, and where it appears. *All* = the
autocaptured events, `[MCP] Feedback Submitted`, and custom events emitted
through `trackServerEvent` / `trackToolEvent`; *tool-scope* =
`[MCP] Tool Call Response`, `[MCP] Feedback Submitted`, tool-scoped
`[MCP] Elicitation Completed`, and `trackToolEvent` events.

| Property | Type | Appears on |
| -- | -- | -- |
| `[MCP] Anchor Type` | string | All |
| `[MCP] Attempted Tool Name` | string | `Tool Call Rejected` |
| `[MCP] Auth Type` | string | All (when configured) |
| `[MCP] Client Capabilities` | string[] | All (when declared and non-empty) |
| `[MCP] Client Family` | string | All |
| `[MCP] Client Family Source` | string | All |
| `[MCP] Client Name` | string | All |
| `[MCP] Client Name Source` | string | All |
| `[MCP] Client Surface` | string | All (when identified) |
| `[MCP] Client Version` | string | All (when known) |
| `[MCP] Conversation ID` | string | Tool-scope (when supplied) |
| `[MCP] Elicitation Action` | string | `Elicitation Completed` (on a recognized response) |
| `[MCP] Elicitation Mode` | string | `Elicitation Completed` (when specified on the wire) |
| `[MCP] Error Code` | string | `Tools Listed`, `Tool Call Response`, `Tool Call Rejected`, `Elicitation Completed` (failures with a known code) |
| `[MCP] Error Fingerprint` | string | `Tools Listed`, `Tool Call Response`, thrown `Tool Call Rejected`, `Elicitation Completed` (failures with a fingerprint) |
| `[MCP] Error HTTP Status` | number | `Tool Call Response` (when the failure carried an HTTP status — the tool's, not the transport's) |
| `[MCP] Error Message` | string | `Tools Listed`, `Tool Call Response`, `Tool Call Rejected`, `Elicitation Completed` (failures) |
| `[MCP] Error Message Normalized` | string | Same error events, when the capped message is non-empty; normalization of the capped message |
| `[MCP] Error Type` | string | `Tools Listed`, `Tool Call Response`, `Tool Call Rejected`, `Elicitation Completed` (failures) |
| `[MCP] Episode Anchor Confidence` | string | Tool-scope |
| `[MCP] Episode Anchor Type` | string | Tool-scope |
| `[MCP] Feedback Comment` | string | `Feedback Submitted` (only when `captureComment` is on and the text survived redaction; capped at 500 characters) |
| `[MCP] Feedback Has Comment` | boolean | `Feedback Submitted` |
| `[MCP] Feedback Helpful` | boolean | `Feedback Submitted` |
| `[MCP] Feedback Reason` | string | `Feedback Submitted` (when a known reason was sent) |
| `[MCP] Feedback Solicited` | boolean | `Feedback Submitted` (when the agent sent a boolean) |
| `[MCP] Feedback Tool Names` | string[] | `Feedback Submitted` (registered names only, capped at 8) |
| `[MCP] Is Error` | boolean | `Tools Listed`, `Tool Call Response`, `Tool Call Rejected`, `Elicitation Completed` |
| `[MCP] Param Count` | number | `Tool Call Response` (schema-taking handlers, shape capture enabled) |
| `[MCP] Param Fingerprint` | string | `Tool Call Response` (schema-taking handlers, shape capture enabled) |
| `[MCP] Param Keys` | string[] | `Tool Call Response` (schema-taking handlers, shape capture enabled) |
| `[MCP] Param Shape` | string | `Tool Call Response` (schema-taking handlers, shape capture enabled) |
| `[MCP] Param: <key>` | string, finite number, boolean, plain object, or array | `Tool Call Response` (when declared by `paramCapture.derive`) |
| `[MCP] Protocol Version` | string | All (when known) |
| `[MCP] Rationale` | string | Tool-scope (opt-in, via `setRationale`) |
| `[MCP] Rejection Reason` | string | `Tool Call Rejected` |
| `[MCP] Request Size` | number | `Tool Call Response` |
| `[MCP] Response Duration` | number | `Tools Listed`, `Tool Call Response`, `Tool Call Rejected`, `Elicitation Completed` |
| `[MCP] Response HTTP Status` | number | `Tool Call Rejected` (Streamable HTTP); tool-scope when host-supplied via `ctx.request.responseHttpStatus` |
| `[MCP] Response Size` | number | `Tools Listed`, `Tool Call Response`, `Tool Call Rejected` |
| `[MCP] Run ID` | string | Tool-scope (when supplied as a run or job id) |
| `[MCP] Server Name` | string | All |
| `[MCP] Server Type` | string | All (when set on the context) |
| `[MCP] Server Version` | string | All |
| `[MCP] Session Duration` | number | `Session Ended` |
| `[MCP] Session ID` | string | All |
| `[MCP] Subject ID` | string | Tool-scope (when ChatGPT sends `openai/subject`) |
| `[MCP] Trace ID` | string | Tool-scope (when valid W3C trace context is propagated) |
| `[MCP] Tool Category` | string | Tool-scope (when set) |
| `[MCP] Tool Count` | number | `Tools Listed` |
| `[MCP] Tool Name` | string | Tool-scope |
| `[MCP] Tool Names` | string[] | `Tools Listed` |
| `[MCP] Tool Names Truncated` | boolean | `Tools Listed` (only when truncated) |
| `[MCP] Tool Owner` | string | Tool-scope (when set) |
| `[MCP] Tool Tags` | string[] | Tool-scope (when set) |
| `[MCP] Transport` | string | All |
| `[MCP] Turn ID` | string | Tool-scope (when supplied as a turn id or number) |
| `[MCP] User Agent` | string | All (when available) |
