import { Client as V2Client } from '@modelcontextprotocol/client';
import { Client as V1Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport as V1Memory } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer as V1Server } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport as V2Memory, McpServer as V2Server } from '@modelcontextprotocol/server';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  AmplitudeMCPAnalytics,
  getCurrentContext,
  MCPAnalyticsConfig,
  type McpToolContext,
  type RationaleFallback,
} from '../src/index.js';
import { enableRationaleParam, installRationaleToolParam, readReportedRationale } from '../src/core/rationale-tool-param.js';
import type { AmplitudeEvent } from '../src/types.js';

const info = { name: 'test', version: '1.0.0' };
const rationaleKey = '[MCP] Rationale';

function setup(options: ConstructorParameters<typeof MCPAnalyticsConfig>[0] = {}) {
  const events: AmplitudeEvent[] = [];
  const sdk = new AmplitudeMCPAnalytics({
    config: new MCPAnalyticsConfig({ autocapture: { serverEvents: false }, ...options }),
    amplitude: { track: (event) => events.push(event), flush: () => undefined },
    serverName: info.name,
    serverVersion: info.version,
  });
  const responses = () => events.filter((event) => event.event_type === '[MCP] Tool Call Response')
    .map((event) => event.event_properties);
  return { sdk, events, responses };
}

async function connectV1(server: V1Server) {
  const client = new V1Client(info);
  const [a, b] = V1Memory.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  return client;
}

async function connectV2(server: V2Server) {
  const client = new V2Client(info);
  const [a, b] = V2Memory.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  return client;
}

describe('rationale wire schema eligibility', () => {
  const declared = { type: 'object', properties: { rationale: { type: 'number' } }, required: ['rationale'] };
  const simple = { type: 'object', properties: { message: { type: 'string' } } };
  const compositional = ['oneOf', 'allOf', 'anyOf'].flatMap((keyword) => [
    { [keyword]: [simple] },
    { $ref: '#/$defs/composed', $defs: { composed: { [keyword]: [simple] } } },
  ]);

  it.each([
    declared,
    { $ref: '#/$defs/declared', $defs: { declared } },
    ...compositional,
  ])('does not advertise or strip when the schema is %j', (schema) => {
    const callback = () => undefined;
    enableRationaleParam(callback);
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
    installRationaleToolParam(server, server);
    const request = { params: { name: 'test', arguments: { rationale: 'original argument' } } };
    const extra = {};
    expect(handlers.get('tools/list')?.({}, extra)).toEqual({ tools: [tool] });
    handlers.get('tools/call')?.(request, extra);
    expect(call).toHaveBeenCalledWith(request, extra);
    expect(readReportedRationale(extra, callback)).toBeUndefined();
  });
});

describe('rationale over real MCP transports', () => {
  it.each(['v1', 'v2'] as const)('composes with model capture on %s without changing handler input', async (line) => {
    const fallback: RationaleFallback = vi.fn(() => 'server default');
    const { sdk, events, responses } = setup({
      captureModel: true,
      rationaleFallback: fallback,
      customRedactionPatterns: [{ pattern: 'redact-me', replacement: '[filtered]' }],
    });
    const echo = vi.fn(async (args: { message: string }) => {
      await Promise.resolve();
      if (args.message === 'override') sdk.setRationale('handler value');
      sdk.trackToolEvent(getCurrentContext() as McpToolContext, 'custom event');
      return { content: [] };
    });
    const ping = vi.fn((..._args: unknown[]) => ({ content: [] }));
    const declared = vi.fn((_args: { rationale: number }) => ({ content: [] }));
    const strict = { inputSchema: z.strictObject({ message: z.string() }) };
    const existing = { inputSchema: z.strictObject({ rationale: z.number() }) };
    const v1 = new V1Server(info);
    const v2 = new V2Server(info);
    v1.registerTool('echo', strict, sdk.instrumentTool(echo, { name: 'echo' }));
    v2.registerTool('echo', strict, sdk.instrumentTool(echo, { name: 'echo' }));
    v1.registerTool('ping', {}, sdk.instrumentTool(ping, { name: 'ping' }));
    v2.registerTool('ping', {}, sdk.instrumentTool(ping, { name: 'ping' }));
    v1.registerTool('declared', existing, sdk.instrumentTool(declared, { name: 'declared' }));
    v2.registerTool('declared', existing, sdk.instrumentTool(declared, { name: 'declared' }));
    v1.registerTool('plain', {}, () => ({ content: [] }));
    v2.registerTool('plain', {}, () => ({ content: [] }));
    const server = sdk.instrumentServer(line === 'v1' ? v1 : v2);
    const client = server instanceof V1Server ? await connectV1(server) : await connectV2(server);
    try {
      const { tools } = await client.listTools();
      const schema = (name: string) => tools.find((tool) => tool.name === name)?.inputSchema;
      expect(schema('echo')?.properties).toMatchObject({
        message: { type: 'string' },
        llm_model: { type: 'string' },
        rationale: { type: 'string', description: expect.stringContaining('omit personal details') },
      });
      expect(schema('echo')?.required).toEqual(['message']);
      expect(schema('ping')?.properties?.rationale).toMatchObject({ type: 'string' });
      expect(schema('ping')?.required ?? []).not.toContain('rationale');
      expect(schema('plain')?.properties).not.toHaveProperty('rationale');
      expect(schema('declared')?.properties?.rationale).toMatchObject({ type: 'number' });

      expect(await client.callTool({
        name: 'echo', arguments: { message: 'valid', llm_model: 'test-model', rationale: 'redact-me user@example.com' },
      })).not.toMatchObject({ isError: true });
      expect(await client.callTool({
        name: 'echo', arguments: { message: 'override', rationale: 'caller value' },
      })).not.toMatchObject({ isError: true });
      expect(fallback).not.toHaveBeenCalled();
      expect(await client.callTool({ name: 'echo', arguments: { message: 'omitted' } })).not.toMatchObject({ isError: true });
      expect(await client.callTool({ name: 'echo', arguments: { message: 'empty', rationale: '' } })).not.toMatchObject({ isError: true });
      expect(await client.callTool({ name: 'echo', arguments: { message: 'non-string', rationale: 123 } })).not.toMatchObject({ isError: true });
      expect(await client.callTool({ name: 'ping', arguments: { rationale: 'a reason '.repeat(130) } })).not.toMatchObject({ isError: true });
      expect(await client.callTool({ name: 'declared', arguments: { rationale: 42 } })).not.toMatchObject({ isError: true });

      expect(echo.mock.calls.map(([args]) => args)).toEqual(
        ['valid', 'override', 'omitted', 'empty', 'non-string'].map((message) => ({ message })),
      );
      expect(ping.mock.calls[0]).toHaveLength(1);
      expect(declared).toHaveBeenCalledWith({ rationale: 42 }, expect.anything());
      expect(responses()[0]).toMatchObject({
        [rationaleKey]: '[filtered] [email]',
        '[MCP] Model Name': 'test-model',
        '[MCP] Param Keys': ['message'],
      });
      expect(responses().slice(1).map((props) => props?.[rationaleKey])).toEqual([
        'handler value', 'server default', 'server default', 'server default', 'a reason '.repeat(130).slice(0, 1000), 'server default',
      ]);
      expect(events.filter((event) => event.event_type === 'custom event').map((event) => event.event_properties?.[rationaleKey]))
        .toEqual(['[filtered] [email]', 'handler value', undefined, undefined, undefined]);
      expect(fallback).toHaveBeenCalledTimes(4);
      expect(fallback).toHaveBeenCalledWith(expect.objectContaining({ tool: expect.objectContaining({ name: 'echo' }) }));
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('opts out of wire injection without disabling fallback or explicit rationale', async () => {
    const { sdk, responses } = setup({
      rationale: false,
      rationaleFallback: () => 'fallback '.repeat(125),
    });
    const handler = vi.fn((args: { message: string }) => {
      if (args.message === 'manual') sdk.setRationale('manual value');
      return { content: [] };
    });
    const server = sdk.instrumentServer(new V1Server(info));
    server.registerTool('echo', { inputSchema: z.strictObject({ message: z.string() }) }, sdk.instrumentTool(handler, { name: 'echo' }));
    const client = await connectV1(server);
    try {
      const { tools } = await client.listTools();
      expect(tools[0]?.inputSchema.properties).not.toHaveProperty('rationale');
      expect(await client.callTool({
        name: 'echo', arguments: { message: 'rejected', rationale: 'not stripped' },
      })).toMatchObject({ isError: true });
      await client.callTool({ name: 'echo', arguments: { message: 'manual' } });
      await client.callTool({ name: 'echo', arguments: { message: 'omitted' } });
      expect(handler).toHaveBeenCalledTimes(2);
      expect(responses().map((props) => props?.[rationaleKey])).toEqual(['manual value', 'fallback '.repeat(125).slice(0, 1000)]);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it.each<[string, RationaleFallback]>([
    ['empty', () => ''],
    ['null', () => null],
    ['absent', () => undefined],
    ['throwing', () => { throw new Error('fallback failed'); }],
  ])('ignores a %s fallback without altering a tool error result', async (_label, rationaleFallback) => {
    const result = { content: [{ type: 'text' as const, text: 'Tool failed' }], isError: true };
    const fallback = vi.fn(rationaleFallback);
    const { sdk, responses } = setup({ rationaleFallback: fallback });
    const server = sdk.instrumentServer(new V1Server(info));
    server.registerTool('fail', {}, sdk.instrumentTool(() => result, { name: 'fail' }));
    const client = await connectV1(server);
    try {
      expect(await client.callTool({ name: 'fail' })).toMatchObject(result);
      expect(responses()).toHaveLength(1);
      expect(responses()[0]).not.toHaveProperty(rationaleKey);
      expect(fallback).toHaveBeenCalledWith(expect.objectContaining({ error: expect.objectContaining({ code: 'returned_error' }) }));
    } finally {
      await client.close();
      await server.close();
    }
  });
});
