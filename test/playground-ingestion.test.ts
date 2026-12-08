/**
 * The playground posts a real HTTP V2 batch at a local sink.
 *
 * Unit tests stop at an in-memory `track`. This drives the official MCP client
 * through `startPlaygroundHttp` and reads the body `@amplitude/analytics-node`
 * actually sent.
 */
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { logStdioMessages, openRequestLog, type McpRequestRecord } from '../examples/playground/request-log.js';
import { LOCAL_API_KEY } from '../examples/playground/server.js';
import { startPlaygroundHttp, type RunningPlaygroundHttp } from '../examples/playground/http.js';

const { serverConstructed } = vi.hoisted(() => ({ serverConstructed: vi.fn() }));
vi.mock(import('@modelcontextprotocol/sdk/server/mcp.js'), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    McpServer: class extends actual.McpServer {
      constructor(...args: ConstructorParameters<typeof actual.McpServer>) {
        super(...args);
        serverConstructed(...args);
      }
    },
  };
});

interface IngestionBatch {
  api_key?: string;
  events?: Array<{
    event_type?: string;
    user_id?: string;
    groups?: Record<string, unknown>;
    event_properties?: Record<string, unknown>;
  }>;
}

describe('playground ingestion sink', () => {
  let running: RunningPlaygroundHttp | undefined;
  let client: Client | undefined;

  afterEach(async () => {
    await client?.close();
    client = undefined;
    await running?.close();
    running = undefined;
  });

  it('posts a tool-call event inside an HTTP V2 events array', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mcp-playground-'));
    const logPath = join(dir, 'events.ndjson');
    const requestLogPath = join(dir, 'mcp-requests.ndjson');
    // Force the sink even when AMPLITUDE_API_KEY is set in the environment.
    running = await startPlaygroundHttp({ port: 0, logPath, requestLogPath, delivery: 'sink' });

    client = new Client({ name: 'playground-test', version: '1.0.0' });
    serverConstructed.mockClear();
    await client.connect(new StreamableHTTPClientTransport(running.url));
    expect(serverConstructed).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'amplitude-playground' }),
      expect.objectContaining({ maxToolInputElements: 100 }),
    );
    const result = await client.callTool({
      name: 'echo',
      arguments: { message: 'hello', rationale: 'checking the sink' },
    });
    const whoami = await client.callTool({ name: 'whoami' });
    await running.flush();

    expect(result).toMatchObject({
      content: [{ type: 'text', text: 'hello' }],
    });
    expect(whoami).toMatchObject({
      content: [{ type: 'text', text: 'playground-user' }],
    });

    const batches = (await readFile(logPath, 'utf8'))
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as IngestionBatch);
    const batch = batches.find((entry) =>
      entry.events?.some((event) => event.event_type === '[MCP] Tool Call Response'),
    );
    expect(batch?.api_key).toBe(LOCAL_API_KEY);
    const toolCalls = batches
      .flatMap((entry) => entry.events ?? [])
      .filter((event) => event.event_type === '[MCP] Tool Call Response');
    const whoamiEvent = toolCalls.find((event) => event.event_properties?.['[MCP] Tool Name'] === 'whoami');
    const echoEvent = toolCalls.find((event) => event.event_properties?.['[MCP] Tool Name'] === 'echo');
    expect(whoamiEvent?.user_id).toBe('playground-user');
    const orgId = process.env.PLAYGROUND_ORG_ID ?? '0';
    expect(echoEvent?.groups).toEqual({ 'org id': orgId });
    expect(whoamiEvent?.groups).toEqual({ 'org id': orgId });
    expect(batch?.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          event_type: '[MCP] Tool Call Response',
          event_properties: expect.objectContaining({
            '[MCP] Tool Name': 'echo',
            '[MCP] Rationale': 'checking the sink',
          }),
        }),
      ]),
    );

    const requests = await readNdjson<McpRequestRecord>(requestLogPath);
    const echoCall = requests.find(
      (record) =>
        record.message != null &&
        typeof record.message === 'object' &&
        'method' in record.message &&
        record.message.method === 'tools/call' &&
        'params' in record.message &&
        record.message.params != null &&
        typeof record.message.params === 'object' &&
        'name' in record.message.params &&
        record.message.params.name === 'echo',
    );
    expect(echoCall).toMatchObject({
      transport: 'streamable-http',
      httpMethod: 'POST',
      message: {
        method: 'tools/call',
        params: {
          name: 'echo',
          arguments: { message: 'hello', rationale: 'checking the sink' },
        },
      },
    });
  });

  it('serves a new session after the previous one is deleted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mcp-playground-sessions-'));
    const logPath = join(dir, 'events.ndjson');
    running = await startPlaygroundHttp({
      port: 0,
      logPath,
      requestLogPath: join(dir, 'mcp-requests.ndjson'),
      delivery: 'sink',
    });

    // Codex-style: a short probe session that is closed, then a reconnect.
    const probe = new Client({ name: 'playground-test', version: '1.0.0' });
    const probeTransport = new StreamableHTTPClientTransport(running.url);
    await probe.connect(probeTransport);
    const staleSessionId = probeTransport.sessionId;
    await probe.listTools();
    await probeTransport.terminateSession();
    await probe.close();
    expect(staleSessionId).toBeDefined();

    client = new Client({ name: 'playground-test', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(running.url);
    await client.connect(transport);
    expect(transport.sessionId).toBeDefined();
    expect(transport.sessionId).not.toBe(staleSessionId);
    const result = await client.callTool({ name: 'echo', arguments: { message: 'again' } });
    expect(result).toMatchObject({ content: [{ type: 'text', text: 'again' }] });

    // The deleted session is gone: a request on it is 404 so clients re-initialize.
    const stale = await fetch(running.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-session-id': staleSessionId ?? '',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' }),
    });
    expect(stale.status).toBe(404);

    // An initialize is accepted even while it carries the stale session id.
    const reinit = await fetch(running.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-session-id': staleSessionId ?? '',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 0,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'playground-test', version: '1.0.0' },
        },
      }),
    });
    expect(reinit.status).toBe(200);
    expect(reinit.headers.get('mcp-session-id')).not.toBe(staleSessionId);
    await reinit.text();

    await running.flush();
    const events = (await readNdjson<IngestionBatch>(logPath)).flatMap((entry) => entry.events ?? []);
    const sessionIds = new Set(
      events
        .filter((event) => event.event_type === '[MCP] Session Initialized')
        .map((event) => event.event_properties?.['[MCP] Session ID']),
    );
    expect(sessionIds.size).toBeGreaterThanOrEqual(2);
    expect(events.some((event) => event.event_type === '[MCP] Tool Call Response')).toBe(true);
  });

  it('logs stdio JSON-RPC lines, including a line split across chunks', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mcp-playground-stdio-'));
    const log = await openRequestLog(join(dir, 'mcp-requests.ndjson'));
    const input = new PassThrough();
    const output = logStdioMessages(input, log);
    const forwarded: Buffer[] = [];
    output.on('data', (chunk: Buffer) => {
      forwarded.push(chunk);
    });
    const done = new Promise<void>((resolve) => {
      output.on('end', () => resolve());
    });

    const message = {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'echo', arguments: { message: 'hi' } },
    };
    const line = `${JSON.stringify(message)}\n`;
    input.write(line.slice(0, 12));
    input.end(line.slice(12));
    await done;

    expect(Buffer.concat(forwarded).toString('utf8')).toBe(line);
    const records = await readNdjson<McpRequestRecord>(log.logPath);
    expect(records).toEqual([
      expect.objectContaining({
        transport: 'stdio',
        message,
      }),
    ]);
    await log.close();
  });
});

async function readNdjson<T>(path: string): Promise<T[]> {
  const raw = await readFile(path, 'utf8');
  return raw
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as T);
}
