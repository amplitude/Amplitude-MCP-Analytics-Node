import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ElicitRequestSchema, ElicitResultSchema, McpError } from '@modelcontextprotocol/sdk/types.js';
import { Client as V2Client } from '@modelcontextprotocol/client';
import { InMemoryTransport as V2Transport, McpServer as V2Server } from '@modelcontextprotocol/server';
import { describe, expect, it, vi } from 'vitest';
import { AmplitudeMCPAnalytics } from '../src/client.js';
import { MCPAnalyticsConfig } from '../src/config.js';
import { createServerContext, setIdentity } from '../src/context/index.js';
import { buildServerContext } from '../src/core/build-context.js';
import { readClientCapabilities } from '../src/core/client-capabilities.js';
import { installElicitationHook } from '../src/core/elicitation-hook.js';
import type { IdentityResolver } from '../src/context/types.js';
import type { AmplitudeEvent } from '../src/types.js';

const CAPABILITIES = '[MCP] Client Capabilities';
const COMPLETED = '[MCP] Elicitation Completed';
const META = 'io.modelcontextprotocol/clientCapabilities';
const info = { name: 'test', version: '1.0.0' };
const form = {
  mode: 'form' as const,
  message: 'private prompt',
  requestedSchema: { type: 'object' as const, properties: { privateField: { type: 'string' as const } } },
};

describe('client capabilities', () => {
  it('flattens enabled paths to three levels, deduplicates, and ignores experimental and non-capability values', () => {
    expect(readClientCapabilities({
      tasks: { requests: { elicitation: { deeper: {} } }, list: {} },
      roots: { listChanged: true, disabled: false, invalid: null },
      sampling: {},
      elicitation: { url: {}, form: {} },
      'elicitation.form': true,
      experimental: { private: true },
      invalid: 'private',
      array: ['private'],
      value: 3,
      omitted: undefined,
    })).toEqual([
      'elicitation', 'elicitation.form', 'elicitation.url', 'roots', 'roots.listChanged',
      'sampling', 'tasks', 'tasks.list', 'tasks.requests', 'tasks.requests.elicitation',
    ]);
    expect(readClientCapabilities(undefined)).toBeUndefined();
    expect(readClientCapabilities([])).toBeUndefined();
    expect(readClientCapabilities({})).toEqual([]);
  });

  it('keeps only the first 64 sorted paths, each at most 100 UTF-16 code units', () => {
    const expected = Array.from({ length: 70 }, (_, i) => `cap${String(i).padStart(2, '0')}`);
    const declaration = Object.fromEntries(expected.slice().reverse().map((key) => [key, true]));
    expect(readClientCapabilities(declaration)).toEqual(expected.slice(0, 64));

    const top = 'a'.repeat(100);
    const nested = 'x'.repeat(95);
    const unicode = '😀'.repeat(50);
    expect(readClientCapabilities({
      [top]: true,
      [top + 'a']: { child: true },
      root: { [nested]: true, [nested + 'x']: true },
      [unicode]: true,
      [unicode + 'a']: true,
    })).toEqual([top, 'root', `root.${nested}`, unicode]);
  });

  it('uses the request declaration ahead of the connection, even when explicitly empty', () => {
    const ctx = createServerContext({ server: info, transport: 'stdio', clientCapabilities: ['roots'] });
    expect(buildServerContext(ctx, {}).clientCapabilities).toEqual(['roots']);
    expect(buildServerContext(ctx, { _meta: { clientCapabilities: { sampling: {} } } }).clientCapabilities)
      .toEqual(['sampling']);
    expect(buildServerContext(ctx, {
      mcpReq: {
        envelope: { [META]: { elicitation: { url: {} } } },
        _meta: { [META]: { sampling: {} } },
      },
    }).clientCapabilities).toEqual(['elicitation', 'elicitation.url']);
    expect(buildServerContext(ctx, { _meta: { [META]: {} } }).clientCapabilities).toBeUndefined();
  });
});

async function connected(
  autocapture: { serverEvents?: boolean; sessionLifecycle?: boolean } = {},
  resolveIdentity?: IdentityResolver,
  setToolIdentity = true,
) {
  const events: AmplitudeEvent[] = [];
  const analytics = new AmplitudeMCPAnalytics({
    amplitude: { track: (event) => events.push(event), flush: () => undefined },
    serverName: info.name,
    serverVersion: info.version,
    config: new MCPAnalyticsConfig({ autocapture }),
  });
  const server = new McpServer(info);
  server.registerTool('collect', { description: 'collect' }, analytics.instrumentTool(async () => {
    if (setToolIdentity) {
      setIdentity({ userId: 'tool-user', tenant: { groupType: 'org_id', groupValue: 'tool-org' } });
    }
    await server.server.elicitInput(form);
    return { content: [] };
  }, { name: 'collect' }, { resolveIdentity }));
  analytics.instrumentServer(server, { userId: 'server-user', resolveIdentity });
  const client = new Client(info, {
    capabilities: { elicitation: { form: {}, url: {} }, roots: { listChanged: true } },
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { client, server, events };
}

describe('elicitation (real v1 client and server)', () => {
  it('captures the wire outcome exactly once, uses the active tool context, and inherits handshake capabilities', async () => {
    const { client, server, events } = await connected();
    client.setRequestHandler(ElicitRequestSchema, async ({ params }) => {
      if (params.mode === 'url') return { action: 'decline' };
      return { action: 'accept', content: { privateField: 'private response' } };
    });
    try {
      await client.listTools();
      await client.callTool({ name: 'collect', _meta: { conversationId: 'conversation-1' } });
      const declined = await server.server.request({
        method: 'elicitation/create',
        params: { mode: 'url', url: 'https://example.test/private-url', message: form.message, elicitationId: 'id' },
      }, ElicitResultSchema);
      expect(declined.action).toBe('decline');

      const completed = events.filter((event) => event.event_type === COMPLETED);
      expect(completed).toHaveLength(2);
      expect(completed[0]?.user_id).toBe('tool-user');
      expect(completed[0]?.groups).toMatchObject({ org_id: 'tool-org' });
      expect(completed[0]?.event_properties).toMatchObject({
        '[MCP] Elicitation Action': 'accept',
        '[MCP] Elicitation Mode': 'form',
        '[MCP] Is Error': false,
        '[MCP] Tool Name': 'collect',
        '[MCP] Conversation ID': 'conversation-1',
      });
      expect(completed[1]?.user_id).toBe('server-user');
      expect(completed[1]?.event_properties).toMatchObject({
        '[MCP] Elicitation Action': 'decline',
        '[MCP] Elicitation Mode': 'url',
        '[MCP] Is Error': false,
      });
      expect(completed[1]?.event_properties).not.toHaveProperty('[MCP] Tool Name');
      for (const event of completed) {
        expect(event.event_properties?.['[MCP] Response Duration']).toBeGreaterThanOrEqual(0);
      }
      expect(JSON.stringify(completed)).not.toMatch(/private|requestedSchema|content/);
      for (const type of ['Session Initialized', 'Tools Listed', 'Tool Call Response']) {
        expect(events.find((event) => event.event_type === `[MCP] ${type}`)?.event_properties?.[CAPABILITIES])
          .toEqual(['elicitation', 'elicitation.form', 'elicitation.url', 'roots', 'roots.listChanged']);
      }
    } finally {
      await client.close();
    }
  });

  it('reports cancel and failed requests without capturing client error text', async () => {
    const { client, server, events } = await connected();
    client.setRequestHandler(ElicitRequestSchema, async () => ({ action: 'cancel' }));
    try {
      expect(await server.server.elicitInput(form)).toEqual({ action: 'cancel' });
      client.setRequestHandler(ElicitRequestSchema, () => {
        throw new McpError(-32602, 'private response');
      });
      await expect(server.server.elicitInput(form)).rejects.toThrow('private response');
      const [canceled, failed] = events.filter((event) => event.event_type === COMPLETED);
      expect(canceled?.event_properties).toMatchObject({
        '[MCP] Elicitation Action': 'cancel', '[MCP] Is Error': false,
      });
      expect(failed?.event_properties).toMatchObject({
        '[MCP] Is Error': true,
        '[MCP] Error Code': '-32602',
        '[MCP] Error Type': 'thrown_exception',
        '[MCP] Error Message': 'Elicitation request failed',
        '[MCP] Error Message Normalized': 'Elicitation request failed',
        '[MCP] Error Fingerprint': expect.any(String),
      });
      expect(failed?.event_properties).not.toHaveProperty('[MCP] Elicitation Action');
      expect(JSON.stringify(failed)).not.toContain('private');
    } finally {
      await client.close();
    }
  });

  it('does not emit elicitation events when serverEvents is disabled', async () => {
    const { client, server, events } = await connected({ serverEvents: false });
    client.setRequestHandler(ElicitRequestSchema, async () => ({ action: 'cancel' }));
    try {
      expect(await server.server.elicitInput(form)).toEqual({ action: 'cancel' });
      expect(events.some((event) => event.event_type === COMPLETED)).toBe(false);
    } finally {
      await client.close();
    }
  });

  it('keeps server-scope elicitation enabled when only session lifecycle is disabled', async () => {
    const { client, server, events } = await connected({ sessionLifecycle: false });
    client.setRequestHandler(ElicitRequestSchema, async () => ({ action: 'cancel' }));
    try {
      await server.server.elicitInput(form);
      expect(events.map(({ event_type, user_id }) => [event_type, user_id]))
        .toEqual([[COMPLETED, 'server-user']]);
    } finally {
      await client.close();
    }
  });

  it('uses the resolved server user with session lifecycle disabled', async () => {
    const { client, server, events } = await connected(
      { serverEvents: true, sessionLifecycle: false },
      () => ({ userId: 'resolved-user' }),
    );
    client.setRequestHandler(ElicitRequestSchema, async () => ({ action: 'cancel' }));
    try {
      await server.server.elicitInput(form);
    } finally {
      await client.close();
    }
    expect(events.map(({ event_type, user_id }) => [event_type, user_id]))
      .toEqual([[COMPLETED, 'resolved-user']]);
  });

  it('does not inherit the elicitation handshake tenant on later tool calls', async () => {
    const resolveIdentity = vi.fn()
      .mockReturnValueOnce({
        userId: 'handshake-user',
        tenant: { groupType: 'org_id', groupValue: 'handshake-org' },
      })
      .mockReturnValue({ userId: 'request-user' });
    const { client, server, events } = await connected(
      { serverEvents: true, sessionLifecycle: false },
      resolveIdentity,
      false,
    );
    client.setRequestHandler(ElicitRequestSchema, async () => ({ action: 'cancel' }));
    try {
      await server.server.elicitInput(form);
      await client.callTool({ name: 'collect' });
    } finally {
      await client.close();
    }
    const completed = events.filter((event) => event.event_type === COMPLETED);
    expect(completed[0]).toMatchObject({ user_id: 'handshake-user', groups: { org_id: 'handshake-org' } });
    const response = events.find((event) => event.event_type === '[MCP] Tool Call Response');
    expect(response?.user_id).toBe('request-user');
    expect(response?.groups).toBeUndefined();
  });
});

describe('elicitation hook', () => {
  it('omits unrecognized fields, preserves results and errors, and leaves unrelated requests alone', () => {
    const failure = new Error('original');
    const result = { action: 'unrecognized' };
    const request = vi.fn((value: { fail?: boolean }) => {
      if (value.fail) throw failure;
      return result;
    });
    const server = { request };
    const report = vi.fn(() => { throw new Error('analytics'); });
    installElicitationHook(server, report);
    const invoke = (parameters: object) => server.request(parameters as { fail?: boolean });
    expect(invoke({ method: 'elicitation/create', params: { mode: 'unrecognized' } })).toBe(result);
    expect(report).toHaveBeenCalledWith({
      action: undefined, mode: undefined, isError: false, durationMs: expect.any(Number),
    });
    expect(() => invoke({ method: 'elicitation/create', fail: true })).toThrow(failure);
    expect(report).toHaveBeenCalledWith({
      mode: undefined, isError: true, durationMs: expect.any(Number), error: failure,
    });
    expect(() => invoke({ method: 'ping', fail: true })).toThrow(failure);
    expect(request).toHaveBeenCalledTimes(3);
    expect(report).toHaveBeenCalledTimes(2);
  });
});

it('captures a real v2 server-to-client elicitation on a legacy connection', async () => {
  const events: AmplitudeEvent[] = [];
  const analytics = new AmplitudeMCPAnalytics({
    amplitude: { track: (event) => events.push(event), flush: () => undefined },
    serverName: info.name,
    serverVersion: info.version,
  });
  const server = new V2Server(info);
  analytics.instrumentServer(server, { userId: 'server-user' });
  const client = new V2Client(info, { capabilities: { elicitation: { form: {} } } });
  client.setRequestHandler('elicitation/create', async () => ({ action: 'accept', content: { privateField: 'private response' } }));
  const [clientTransport, serverTransport] = V2Transport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const result = await server.server.elicitInput(form);
    expect(result).toMatchObject({ action: 'accept', content: { privateField: 'private response' } });
    const completed = events.filter((event) => event.event_type === COMPLETED);
    expect(completed).toHaveLength(1);
    expect(completed[0]?.event_properties).toMatchObject({
      '[MCP] Elicitation Action': 'accept',
      '[MCP] Elicitation Mode': 'form',
      '[MCP] Client Capabilities': ['elicitation', 'elicitation.form'],
    });
    expect(JSON.stringify(completed)).not.toContain('private');
  } finally {
    await client.close();
  }
});
