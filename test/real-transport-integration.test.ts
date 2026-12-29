/**
 * End-to-end over a REAL `StreamableHTTPServerTransport` on a real `node:http`
 * server, driven by a real SDK `Client`.
 *
 * Everything else in this suite either hand-rolls a server or fakes the
 * transport by duck-typing `handleRequest`/`sessionId` — `resolveTransport`
 * classifies structurally, so a fake satisfies it. That leaves the inputs our
 * resolution logic depends on asserted rather than observed:
 *
 *   - whether the transport populates `extra.requestInfo.headers` at all
 *     (`[MCP] User Agent`, `MCP-Protocol-Version`)
 *   - whether it has minted its session id by the time the `initialize`
 *     request is dispatched, which is what `[MCP] Session Initialized`'s anchor
 *     depends on
 * These run the two deployment shapes for real instead. The stateless case is
 * the customer topology that produced the client-name bug.
 *
 * Not asserted here: that stateless mode *forces* a transport per request.
 * Newer SDKs throw on reuse and 1.14.0 does not, so pinning it would be
 * version-dependent — and our resolution does not depend on it either way,
 * since the initialize-request hook captures `clientInfo` whether or not the
 * instance is reused.
 */
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { AmplitudeMCPAnalytics, type InstrumentServerOptions } from '../src/client.js';
import { MCPAnalyticsConfig } from '../src/config.js';
import type { AmplitudeEvent } from '../src/types.js';
import { expectRawAttribution } from './client-attribution-assertions.js';

const only = (events: AmplitudeEvent[], type: string) =>
  events.filter((e) => e.event_type === type);
const propsOf = (e: AmplitudeEvent | undefined) => e?.event_properties ?? {};
const digest = (sessionId: string) => createHash('sha256').update(sessionId, 'utf8').digest('hex');

interface Harness {
  url: URL;
  events: AmplitudeEvent[];
  close: () => Promise<void>;
}

/**
 * Build one instrumented `McpServer` with a single tool. Called per request in
 * the stateless harness, once in the session-bearing one.
 */
function buildServer(
  events: AmplitudeEvent[],
  opts: InstrumentServerOptions = { userId: 'real-user-1', authType: 'oauth' },
): McpServer {
  const analytics = new AmplitudeMCPAnalytics({
    amplitude: { track: (e: AmplitudeEvent) => events.push(e), flush: () => undefined },
    serverName: 'real-transport-mcp',
    serverVersion: '1.0.0',
    config: new MCPAnalyticsConfig({}),
  });
  const server = new McpServer({ name: 'real-transport-mcp', version: '1.0.0' });
  server.registerTool(
    'ping',
    { description: 'ping' },
    // Declared with no parameters on purpose: `registerTool` types its
    // callback as `(args, extra)` on older SDKs and `(extra)` on newer ones,
    // and a zero-parameter function is assignable to both. `instrumentTool`
    // reads `extra` off the actual call arguments at runtime either way.
    analytics.instrumentTool(
      async () => ({ content: [{ type: 'text' as const, text: 'pong' }] }),
      { name: 'ping' },
      { resolveIdentity: opts.resolveIdentity },
    ),
  );
  analytics.instrumentServer(server, opts);
  return server;
}

async function listen(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ http: HttpServer; url: URL }> {
  const http = createServer(handler);
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const addr = http.address();
  if (addr == null || typeof addr === 'string') throw new Error('no port assigned');
  return { http, url: new URL(`http://127.0.0.1:${addr.port}/mcp`) };
}

/**
 * Stateless: `sessionIdGenerator: undefined`, and a fresh transport + server
 * per request — which the SDK requires, not merely permits.
 */
async function statelessHarness(opts?: InstrumentServerOptions): Promise<Harness> {
  const events: AmplitudeEvent[] = [];
  const { http, url } = await listen((req, res) => {
    // A stateless deployment has no per-connection stream to offer, so it
    // serves POST only and answers the optional GET/DELETE endpoints with 405.
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const server = buildServer(events, opts);
    server
      .connect(transport)
      .then(() => transport.handleRequest(req, res))
      .catch(() => {
        if (!res.headersSent) res.writeHead(500).end();
      });
  });
  return {
    url,
    events,
    close: () => new Promise<void>((resolve) => http.close(() => resolve())),
  };
}

/** Session-bearing: one transport per session, reused by `Mcp-Session-Id`. */
async function sessionHarness(opts?: InstrumentServerOptions): Promise<Harness> {
  const events: AmplitudeEvent[] = [];
  const transports = new Map<string, StreamableHTTPServerTransport>();
  const { http, url } = await listen((req, res) => {
    const start = async (): Promise<void> => {
      const sessionId = req.headers['mcp-session-id'];
      let transport: StreamableHTTPServerTransport;
      if (typeof sessionId === 'string') {
        const existing = transports.get(sessionId);
        if (existing == null) {
          res.writeHead(404).end();
          return;
        }
        transport = existing;
      } else {
        const id = randomUUID();
        transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => id });
        await buildServer(events, opts).connect(transport);
        transports.set(id, transport);
      }
      await transport.handleRequest(req, res);
    };
    start().catch(() => {
      if (!res.headersSent) res.writeHead(500).end();
    });
  });
  return {
    url,
    events,
    close: async () => {
      await Promise.all([...transports.values()].map((transport) => transport.close()));
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}

async function connectClient(url: URL): Promise<Client> {
  const client = new Client({ name: 'real-client', version: '4.5.6' });
  await client.connect(new StreamableHTTPClientTransport(url));
  return client;
}

let cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanup.reverse()) await fn();
  cleanup = [];
});

describe('real Streamable HTTP transport — stateless', () => {
  it('resolves the real client name and reports no session, end to end', async () => {
    const h = await statelessHarness();
    cleanup.push(h.close);
    const client = await connectClient(h.url);
    await client.listTools();
    await client.callTool({ name: 'ping', arguments: {} });
    await client.close();
    await new Promise((r) => setTimeout(r, 50));

    // The handshake is a real POST served by a server instance that is then
    // discarded — the exact topology that used to report `unknown`.
    const inits = only(h.events, '[MCP] Session Initialized');
    expect(inits).toHaveLength(1);
    expect(propsOf(inits[0])['[MCP] Client Name']).toBe('real-client');
    expect(propsOf(inits[0])['[MCP] Client Version']).toBe('4.5.6');
    expect(propsOf(inits[0])['[MCP] Transport']).toBe('streamable-http');
    expect(propsOf(inits[0])['[MCP] Session ID']).toBe('no-session');

    // A transport that lives for one request reports no duration.
    expect(only(h.events, '[MCP] Session Ended')).toHaveLength(0);

    // Later requests are separate POSTs on fresh servers, so they cannot see
    // the handshake. This is the residual gap `resolveClientInfo` exists for.
    const calls = only(h.events, '[MCP] Tool Call Response');
    expect(calls).toHaveLength(1);
    expect(propsOf(calls[0])['[MCP] Tool Name']).toBe('ping');
    expect(propsOf(calls[0])['[MCP] Is Error']).toBe(false);
    expect(propsOf(calls[0])['[MCP] Session ID']).toBe('no-session');
    expect(only(h.events, '[MCP] Tools Listed')).toHaveLength(1);
  });

  it('populates User Agent and Protocol Version from real request headers', async () => {
    const h = await statelessHarness();
    cleanup.push(h.close);
    const client = await connectClient(h.url);
    await client.callTool({ name: 'ping', arguments: {} });
    await client.close();
    await new Promise((r) => setTimeout(r, 50));

    // Asserted against headers the transport actually set, not a hand-built
    // `extra.requestInfo`.
    const calls = only(h.events, '[MCP] Tool Call Response');
    expect(calls).toHaveLength(1);
    expect(propsOf(calls[0])['[MCP] User Agent']).not.toBe('unknown');
    expect(typeof propsOf(calls[0])['[MCP] User Agent']).toBe('string');
    expect(propsOf(calls[0])['[MCP] Protocol Version']).toEqual(expect.any(String));
  });

  it('emits the HTTP trace id with explicit identity on a real stateless tool call', async () => {
    const h = await statelessHarness();
    cleanup.push(h.close);
    const client = new Client({ name: 'real-client', version: '4.5.6' });
    const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';
    try {
      await client.connect(new StreamableHTTPClientTransport(h.url, {
        requestInit: { headers: { traceparent: `00-${traceId}-00f067aa0ba902b7-01` } },
      }));
      await client.callTool({ name: 'ping', arguments: {} });
    } finally {
      await client.close();
    }

    const calls = only(h.events, '[MCP] Tool Call Response');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      user_id: 'real-user-1',
      event_properties: {
        '[MCP] Anchor Type': 'trace',
        '[MCP] Session ID': 'no-session',
        '[MCP] Trace ID': traceId,
      },
    });
  });
});

describe('real Streamable HTTP transport — session-bearing', () => {
  it('keeps handshake identity isolated across concurrent sessions', async () => {
    const h = await sessionHarness();
    cleanup.push(h.close);
    const clients = [
      { name: 'codex-mcp-client', version: '0.167.0', userAgent: 'codex-mcp-client/0.167.0' },
      { name: 'Cursor', version: '1.0.0', userAgent: 'Cursor/1.0.0' },
    ];
    await Promise.all(clients.map(async ({ name, version, userAgent }) => {
      const client = new Client({ name, version });
      const transport = new StreamableHTTPClientTransport(h.url, {
        requestInit: { headers: { 'user-agent': userAgent } },
      });
      try {
        await client.connect(transport);
        await client.callTool({ name: 'ping', arguments: {} });
        expect(transport.sessionId).toBeDefined();
        const sessionDigest = digest(transport.sessionId!);
        const sessionProps = only(h.events, '[MCP] Session Initialized')
          .map(propsOf).find((props) => props['[MCP] Session ID'] === sessionDigest);
        const calls = only(h.events, '[MCP] Tool Call Response')
          .map(propsOf).filter((props) => props['[MCP] Session ID'] === sessionDigest);
        const protocol = sessionProps?.['[MCP] Protocol Version'];
        expect(protocol).toEqual(expect.stringMatching(/^2025-/));
        expect(calls).toHaveLength(1);
        expectRawAttribution(calls[0], name, version, userAgent, protocol);
      } finally {
        await client.close();
      }
    }));
    expect(only(h.events, '[MCP] Tool Call Response')).toHaveLength(2);
  });

  it('anchors on the transport session id and reports a session duration', async () => {
    const h = await sessionHarness();
    cleanup.push(h.close);
    const client = await connectClient(h.url);
    await client.callTool({ name: 'ping', arguments: {} });

    const inits = only(h.events, '[MCP] Session Initialized');
    expect(inits).toHaveLength(1);
    expect(propsOf(inits[0])['[MCP] Anchor Type']).toBe('session-id');
    expect(propsOf(inits[0])['[MCP] Client Name']).toBe('real-client');

    // The id must be the transport's own, present already at the handshake —
    // the timing `[MCP] Session Initialized` relies on.
    const sessionId = propsOf(inits[0])['[MCP] Session ID'];
    expect(typeof sessionId).toBe('string');
    expect(sessionId).not.toBe('no-session');

    // One instance serves the connection, so the name carries forward and the
    // whole conversation shares one session id.
    const calls = only(h.events, '[MCP] Tool Call Response');
    expect(calls).toHaveLength(1);
    expect(propsOf(calls[0])['[MCP] Session ID']).toBe(sessionId);
    expect(propsOf(calls[0])['[MCP] Client Name']).toBe('real-client');

    await client.close();
    await h.close();
    cleanup = [];
    await new Promise((r) => setTimeout(r, 50));

    const ended = only(h.events, '[MCP] Session Ended');
    expect(ended).toHaveLength(1);
    expect(propsOf(ended[0])['[MCP] Session ID']).toBe(sessionId);
    expect(propsOf(ended[0])).toHaveProperty('[MCP] Session Duration');
  });

  it.each([
    { name: 'no host identity', resolveIdentity: undefined },
    { name: 'resolveIdentity', resolveIdentity: () => ({ userId: 'resolved-user' }) },
  ])('emits only session digests with $name', async ({ resolveIdentity }) => {
    const h = await sessionHarness({ resolveIdentity });
    cleanup.push(h.close);
    const sessions = [];
    for (let i = 0; i < 2; i++) {
      const client = new Client({ name: 'real-client', version: '4.5.6' });
      const transport = new StreamableHTTPClientTransport(h.url);
      await client.connect(transport);
      cleanup.push(() => client.close());
      await client.listTools();
      await client.callTool({ name: 'ping', arguments: {} });
      expect(transport.sessionId).toBeDefined();
      const rawId = transport.sessionId!;
      sessions.push({ rawId, sessionDigest: digest(rawId) });
      await client.close();
    }
    await h.close();
    cleanup = [];

    expect(sessions[0]?.sessionDigest).not.toBe(sessions[1]?.sessionDigest);
    for (const { rawId, sessionDigest } of sessions) {
      const userId = resolveIdentity ? 'resolved-user' : `session-id:${sessionDigest}`;
      const sessionEvents = h.events.filter((event) => propsOf(event)['[MCP] Session ID'] === sessionDigest);
      expect(sessionEvents.map((event) => event.event_type).sort()).toEqual([
        '[MCP] Session Ended', '[MCP] Session Initialized', '[MCP] Tool Call Response', '[MCP] Tools Listed',
      ]);
      expect(sessionEvents.map((event) => event.user_id)).toEqual(Array(4).fill(userId));
      for (const event of h.events) {
        expect(JSON.stringify(event), event.event_type).not.toContain(rawId);
      }
    }
  });
});

it('emits only the digest of a host-supplied session id over sessionless HTTP', async () => {
  const rawId = 'host-managed-session-correlation-id';
  const h = await statelessHarness({ sessionId: rawId });
  cleanup.push(h.close);
  const client = await connectClient(h.url);
  cleanup.push(() => client.close());
  await client.listTools();
  await client.callTool({ name: 'ping', arguments: {} });
  await client.close();
  await h.close();
  cleanup = [];

  expect(h.events.map((event) => event.event_type).sort()).toEqual([
    '[MCP] Session Initialized', '[MCP] Tool Call Response', '[MCP] Tools Listed',
  ]);
  const sessionDigest = digest(rawId);
  for (const event of h.events) {
    expect(propsOf(event)['[MCP] Session ID']).toBe(sessionDigest);
    expect(event.user_id).toBe(`session-id:${sessionDigest}`);
    expect(JSON.stringify(event), event.event_type).not.toContain(rawId);
  }
});

it.each([
  { name: 'stateful', open: sessionHarness, persists: true },
  { name: 'fresh server per request', open: statelessHarness, persists: false },
])('tracks the negotiated version with a $name HTTP server', async ({ open, persists }) => {
  const h = await open();
  cleanup.push(h.close);
  const headers = new Headers({
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
    'user-agent': 'claude-code/2.1.311 (sdk-cli)',
  });
  const post = (message: Record<string, unknown>) => fetch(h.url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', ...message }),
  });

  const initialize = await post({
    id: 1, method: 'initialize',
    params: {
      protocolVersion: '1900-01-01',
      capabilities: {},
      clientInfo: { name: 'cursor-vscode', version: '1.0.0' },
    },
  });
  expect(initialize.ok).toBe(true);
  const sessionId = initialize.headers.get('mcp-session-id');
  if (sessionId != null) headers.set('mcp-session-id', sessionId);
  const body = await initialize.text();
  const reply = JSON.parse(body.split('\n').find((line) => line.startsWith('data: '))?.slice(6) ?? body);
  const negotiated = reply.result.protocolVersion;
  expect(negotiated).not.toBe('1900-01-01');
  expect(propsOf(only(h.events, '[MCP] Session Initialized')[0])).toMatchObject({
    '[MCP] Client Name Source': 'handshake',
    '[MCP] Client Family': 'cursor',
    '[MCP] Client Surface': 'vscode',
    '[MCP] Client Family Source': 'client-name',
    '[MCP] Protocol Version': negotiated,
  });
  expect((await post({ method: 'notifications/initialized' })).status).toBe(202);

  const call = await post({ id: 2, method: 'tools/call', params: { name: 'ping', arguments: {} } });
  expect(call.ok).toBe(true);
  await call.text();
  const props = propsOf(only(h.events, '[MCP] Tool Call Response')[0]);
  expectRawAttribution(
    propsOf(only(h.events, '[MCP] Session Initialized')[0]),
    'cursor-vscode', '1.0.0', 'claude-code/2.1.311 (sdk-cli)', negotiated,
  );
  if (persists) {
    expectRawAttribution(props, 'cursor-vscode', '1.0.0', 'claude-code/2.1.311 (sdk-cli)', negotiated);
    expect(props['[MCP] Protocol Version']).toBe(negotiated);
    expect(props['[MCP] Client Name Source']).toBe('handshake');
    expect(props['[MCP] Client Family']).toBe('cursor');
  } else {
    expectRawAttribution(props, 'unknown', undefined, 'claude-code/2.1.311 (sdk-cli)');
    expect(props).not.toHaveProperty('[MCP] Protocol Version');
    expect(props).toMatchObject({
      '[MCP] Client Name': 'unknown',
      '[MCP] Client Name Source': 'none',
      '[MCP] Client Family': 'claude-code',
      '[MCP] Client Surface': 'cli',
      '[MCP] Client Family Source': 'user-agent',
    });
  }

  await h.close();
  cleanup = [];
  if (persists) {
    const ended = propsOf(only(h.events, '[MCP] Session Ended')[0]);
    expect(ended['[MCP] Protocol Version']).toBe(negotiated);
    expect(ended).not.toHaveProperty('[MCP] User Agent');
  }
});

it('serves a legacy tool call with no initialize or HTTP session', async () => {
  const h = await statelessHarness();
  cleanup.push(h.close);
  const response = await fetch(h.url, {
    method: 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      'user-agent': 'undici',
    },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ping', arguments: {} },
    }),
  });
  expect(response.ok).toBe(true);
  expect(response.headers.has('mcp-session-id')).toBe(false);
  expect(await response.text()).toContain('pong');
  expect(only(h.events, '[MCP] Session Initialized')).toHaveLength(0);
  const calls = only(h.events, '[MCP] Tool Call Response');
  expect(calls).toHaveLength(1);
  expectRawAttribution(calls[0]?.event_properties, 'unknown', undefined, 'undici');
});
