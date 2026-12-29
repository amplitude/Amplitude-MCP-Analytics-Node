import { Client as V2Client } from '@modelcontextprotocol/client';
import { Client as V1Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport as V1Memory } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer as V1Server } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport as V2Memory, McpServer as V2Server } from '@modelcontextprotocol/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { AmplitudeMCPAnalytics } from '../src/client.js';
import { MCPAnalyticsConfig } from '../src/config.js';
import { createServerContext } from '../src/context/index.js';
import { buildServerContext, buildToolContext } from '../src/core/build-context.js';
import { enableModelParam, installModelToolParam, readReportedModel } from '../src/core/model-tool-param.js';
import { trackServerEvent } from '../src/tracking/track-server-event.js';
import type { AmplitudeEvent } from '../src/types.js';

const info = { name: 'test', version: '1.0.0' };
const aiInvocation = 'io.modelcontextprotocol/aiInvocation';
const codexTurn = 'x-codex-turn-metadata';
const base = createServerContext({ server: info, transport: 'stdio', emitAnonymousEvent: true });

describe('model metadata', () => {
  it.each([
    [{ _meta: { [codexTurn]: { model: ' codex ' } } }, 'codex'],
    [{ _meta: { [aiInvocation]: { model: ' host-v1 ' }, [codexTurn]: { model: 'codex' } } }, 'host-v1'],
    [{ mcpReq: { envelope: { [aiInvocation]: { model: ' host-v2 ' } }, _meta: { [aiInvocation]: { model: 'host-v1' } } } }, 'host-v2'],
    [{ mcpReq: { envelope: { [aiInvocation]: { model: ' ' } }, _meta: { [aiInvocation]: { model: 'fallback' } } } }, 'fallback'],
  ])('prefers the highest-priority available model in %j', (extra, modelName) => {
    expect(buildToolContext(base, info, extra, undefined, 'self')).toMatchObject({
      modelName,
      modelSource: 'client-metadata',
    });
  });

  it.each(['', ' UnKnOwN ', undefined, 42])('omits unusable self-reported values: %j', (value) => {
    const ctx = buildToolContext(base, info, { _meta: { [aiInvocation]: { model: 3 } } }, undefined, value);
    expect(ctx.modelName).toBeUndefined();
    expect(ctx.modelSource).toBeUndefined();
  });
});

describe('request authentication telemetry', () => {
  it.each([
    [{ authInfo: { clientId: 'client' } }, 'oauth'],
    [{ authInfo: { scopes: [] } }, 'oauth'],
    [{ authInfo: { resource: 'endpoint' } }, 'oauth'],
    [{ authInfo: {}, requestInfo: { headers: { Authorization: 'Basic fake' } } }, 'bearer'],
    [{ requestInfo: { headers: { AUTHORIZATION: ['bEaReR fake'] } } }, 'bearer'],
    [{ mcpReq: {}, http: { req: { headers: new Headers({ authorization: 'Basic fake', 'x-api-key': 'fake' }) } } }, 'basic'],
    [{ requestInfo: { headers: { Authorization: 'Digest fake', 'X-API-Key': '' } } }, 'api-key'],
    [{ requestInfo: { headers: { Authorization: 'BearerLike fake' } } }, undefined],
    [{}, undefined],
  ])('infers auth type from %j', (extra, expected) => {
    expect(buildServerContext(base, extra).authType).toBe(expected);
  });

  it('emits normalized OAuth dimensions without reading or emitting credentials', () => {
    const events: AmplitudeEvent[] = [];
    const token = vi.fn(() => 'test-token-canary');
    const apiKey = vi.fn(() => 'test-api-key-canary');
    const headers = {
      Authorization: 'Bearer test-authorization-canary',
      get 'x-api-key'() { return apiKey(); },
    };
    const ctx = buildServerContext({ ...base, authType: 'custom' }, {
      mcpReq: {},
      http: {
        authInfo: {
          get token() { return token(); },
          clientId: 'registration',
          scopes: [' write ', '', 'read', 'write', 42],
          resource: new URL('https://user:test-url-canary@api.example.com/tools?q=test-query-canary#test-fragment-canary'),
        },
        req: { headers },
      },
    }, {
      resolveIdentity: (claims) => {
        expect(claims).not.toHaveProperty('token');
        return { userId: 'test-identity' };
      },
      resolveClientInfo: ({ authInfo, headers: visibleHeaders }) => {
        expect(authInfo).not.toHaveProperty('token');
        expect(visibleHeaders).toEqual({});
        return { name: 'test-client' };
      },
    });
    trackServerEvent({ track: (event) => events.push(event), flush: () => undefined }, ctx, 'auth test');
    expect(events[0]?.event_properties).toMatchObject({
      '[MCP] Auth Type': 'custom',
      '[MCP] OAuth Client ID': 'registration',
      '[MCP] OAuth Scopes': ['read', 'write'],
      '[MCP] OAuth Resource': 'https://api.example.com/tools',
    });
    expect(JSON.stringify(events)).not.toContain('canary');
    expect(token).not.toHaveBeenCalled();
    expect(apiKey).not.toHaveBeenCalled();
    expect(buildServerContext(base, { requestInfo: { headers } }).authType).toBe('bearer');
    expect(apiKey).not.toHaveBeenCalled();
  });

  it('normalizes string scopes and omits empty or previous request OAuth fields', () => {
    const ctx = buildServerContext(base, { authInfo: { scopes: ' Z  A Z ', resource: ' server audience ' } });
    expect(ctx).toMatchObject({ oauthScopes: ['A', 'Z'], oauthResource: 'server audience' });
    expect(buildServerContext(ctx, { authInfo: { scopes: '  ', resource: '' } })).toMatchObject({
      oauthScopes: undefined, oauthResource: undefined,
    });
    expect(buildServerContext(base, {}).authType).toBeUndefined();
  });
});

describe('synthetic model parameter schema composition', () => {
  const model = { type: 'object', properties: { llm_model: { type: 'string' } }, required: ['llm_model'] };

  function install(schema: Record<string, unknown>) {
    const callback = () => undefined;
    enableModelParam(callback);
    const tool = { name: 'test', inputSchema: schema };
    const call = vi.fn((request: unknown, _extra: unknown) => request);
    const handlers = new Map<string, (request: unknown, extra: unknown) => unknown>([
      ['tools/list', () => ({ tools: [tool] })],
      ['tools/call', call],
    ]);
    const server = {
      _requestHandlers: handlers,
      _registeredTools: { test: { inputSchema: schema, callback } },
      toolInputSchemaJson: () => schema,
    };
    installModelToolParam(server, server);
    return { callback, tool, call, handlers };
  }

  it.each([
    { allOf: [{ $ref: '#' }, { $ref: '#/$defs/a~1b~0%20c' }], $defs: { 'a/b~ c': model } },
    { anyOf: [{ $ref: '#/definitions/model' }], definitions: { model } },
  ])('preserves a required model argument declared through a local reference', (schema) => {
    const { callback, tool, call, handlers } = install(schema);
    const request = { params: { name: 'test', arguments: { llm_model: 'application value' } } };
    const extra = {};
    expect(handlers.get('tools/list')?.({}, extra)).toEqual({ tools: [tool] });
    handlers.get('tools/call')?.(request, extra);
    expect(call).toHaveBeenCalledWith(request, extra);
    expect(readReportedModel(extra, callback)).toBeUndefined();
  });

  it.each(['anyOf', 'oneOf'])('does not advertise on a closed %s branch', (keyword) => {
    const open = { type: 'object', properties: { message: { type: 'string' } } };
    const { tool, handlers } = install({
      [keyword]: [open, { $ref: '#/$defs/closed' }],
      $defs: { closed: { ...open, additionalProperties: false } },
    });
    expect(handlers.get('tools/list')?.({}, {})).toEqual({ tools: [tool] });
    const compatible = install({ [keyword]: [open, open] });
    expect(compatible.handlers.get('tools/list')?.({}, {})).toMatchObject({
      tools: [{ inputSchema: { properties: { llm_model: { type: 'string' } } } }],
    });
  });
});

describe('synthetic model parameter over real MCP transports', () => {
  let events: AmplitudeEvent[];
  beforeEach(() => { events = []; });

  it.each(['v1', 'v2'] as const)('advertises and strips llm_model on %s without changing existing schema validation', async (line) => {
    const sdk = new AmplitudeMCPAnalytics({
      amplitude: { track: (event) => events.push(event), flush: () => undefined },
      serverName: info.name, serverVersion: info.version,
    });
    const echo = vi.fn((args: { message: string }) => ({
      content: [{ type: 'text' as const, text: args.message }],
    }));
    const ping = vi.fn((...args: unknown[]) => ({ content: [{ type: 'text' as const, text: String(args.length) }] }));
    const declared = vi.fn((args: { llm_model: number }) => ({
      content: [{ type: 'text' as const, text: String(args.llm_model) }],
    }));
    const strict = { inputSchema: z.strictObject({ message: z.string() }).refine((args) => args.message !== 'invalid') };
    const existing = { inputSchema: z.object({ llm_model: z.number() }) };
    const v1 = new V1Server(info);
    const v2 = new V2Server(info);
    v1.registerTool('echo', strict, sdk.instrumentTool(echo, { name: 'echo' }));
    v2.registerTool('echo', strict, sdk.instrumentTool(echo, { name: 'echo' }));
    v1.registerTool('ping', {}, sdk.instrumentTool(ping, { name: 'ping' }));
    v2.registerTool('ping', {}, sdk.instrumentTool(ping, { name: 'ping' }));
    v1.registerTool('declared', existing, sdk.instrumentTool(declared, { name: 'declared' }));
    v2.registerTool('declared', existing, sdk.instrumentTool(declared, { name: 'declared' }));
    v1.registerTool('plain', {}, ping);
    v2.registerTool('plain', {}, ping);
    const server = line === 'v1' ? v1 : v2;
    sdk.instrumentServer(server);
    const client = line === 'v1' ? new V1Client(info) : new V2Client(info);
    if (client instanceof V1Client) {
      const [a, b] = V1Memory.createLinkedPair();
      await Promise.all([v1.connect(b), client.connect(a)]);
    } else {
      const [a, b] = V2Memory.createLinkedPair();
      await Promise.all([v2.connect(b), client.connect(a)]);
    }
    try {
      const { tools } = await client.listTools();
      for (const name of ['echo', 'ping']) {
        const schema = tools.find((tool) => tool.name === name)?.inputSchema;
        expect(schema?.properties?.llm_model).toEqual({
          type: 'string',
          description: "The AI model ID making this tool call (e.g. 'claude-sonnet-4-20250514', 'gpt-4o'), or 'unknown' if unavailable.",
        });
        expect(schema?.required ?? []).not.toContain('llm_model');
      }
      expect(tools.find((tool) => tool.name === 'plain')?.inputSchema.properties).not.toHaveProperty('llm_model');
      expect(tools.find((tool) => tool.name === 'declared')?.inputSchema.properties?.llm_model).toMatchObject({ type: 'number' });

      await client.callTool({ name: 'echo', arguments: { message: 'abc', llm_model: ' gpt-4o ' } });
      await client.callTool({
        name: 'echo', arguments: { message: 'abc', llm_model: 'self' }, _meta: { [codexTurn]: { model: 'codex' } },
      });
      await client.callTool({ name: 'echo', arguments: { message: 'abc', llm_model: ' UNKNOWN ' } });
      await client.callTool({ name: 'echo', arguments: { message: 'abc', llm_model: 42 } });
      const bad = await client.callTool({ name: 'echo', arguments: { message: 'invalid', llm_model: 'other' } });
      await client.callTool({ name: 'ping', arguments: { llm_model: 'gpt-4o' } });
      await client.callTool({ name: 'declared', arguments: { llm_model: 42 } });
      expect(bad.isError).toBe(true);
      expect(echo).toHaveBeenCalledTimes(4);
      for (const [args] of echo.mock.calls) expect(args).toEqual({ message: 'abc' });
      expect(ping.mock.calls[0]).toHaveLength(1);
      expect(declared).toHaveBeenCalledWith({ llm_model: 42 }, expect.anything());
      const calls = events.filter((event) => event.event_type === '[MCP] Tool Call Response').map((event) => event.event_properties);
      expect(calls.map((props) => props?.['[MCP] Model Name'])).toEqual(['gpt-4o', 'codex', undefined, undefined, 'gpt-4o', undefined]);
      expect(calls[0]).toMatchObject({
        '[MCP] Model Source': 'self-reported', '[MCP] Param Keys': ['message'], '[MCP] Request Size': 17,
      });
      expect(calls[1]).toMatchObject({ '[MCP] Model Source': 'client-metadata' });
      expect(calls[4]).not.toHaveProperty('[MCP] Request Size');
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('opts out of the synthetic parameter while retaining passive metadata', async () => {
    const sdk = new AmplitudeMCPAnalytics({
      config: new MCPAnalyticsConfig({ captureModel: false, autocapture: { serverEvents: false } }),
      amplitude: { track: (event) => events.push(event), flush: () => undefined },
      serverName: info.name, serverVersion: info.version,
    });
    const server = sdk.instrumentServer(new V1Server(info));
    const handler = vi.fn((_args: { message: string }) => ({ content: [] }));
    server.registerTool('echo', { inputSchema: z.strictObject({ message: z.string() }) }, sdk.instrumentTool(handler, { name: 'echo' }));
    const client = new V1Client(info);
    const [a, b] = V1Memory.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    try {
      const { tools } = await client.listTools();
      expect(tools[0]?.inputSchema.properties).not.toHaveProperty('llm_model');
      expect(await client.callTool({ name: 'echo', arguments: { message: 'abc', llm_model: 'self' } })).toMatchObject({ isError: true });
      await client.callTool({ name: 'echo', arguments: { message: 'abc' }, _meta: { [aiInvocation]: { model: 'passive' } } });
      expect(handler).toHaveBeenCalledTimes(1);
      expect(events.find((event) => event.event_type === '[MCP] Tool Call Response')?.event_properties).toMatchObject({
        '[MCP] Model Name': 'passive', '[MCP] Model Source': 'client-metadata',
      });
    } finally {
      await client.close();
      await server.close();
    }
  });
});
