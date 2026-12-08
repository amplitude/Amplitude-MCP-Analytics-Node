import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as amplitude from '@amplitude/analytics-node';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { createMcpAnalytics, FEEDBACK_TOOL_INSTRUCTIONS, type AmplitudeMCPAnalytics } from '../../src/index.js';
import type { AmplitudeClientLike, AmplitudeEvent } from '../../src/types.js';
import { defaultRequestLogPath, openRequestLog, type RequestLog } from './request-log.js';
import { startIngestionSink, type IngestionSink } from './sink.js';

export const PLAYGROUND_SERVER_NAME = 'amplitude-playground';
/** Fake key used only with the local sink. Never a real Amplitude project key. */
export const LOCAL_API_KEY = 'local-test-key';

const FLUSH_QUEUE_SIZE = 1;
const FLUSH_INTERVAL_MILLIS = 1000;
const MAX_TOOL_INPUT_ELEMENTS = 100;

export interface PlaygroundOptions {
  /**
   * Where the sink appends ingestion bodies. Ignored when delivery is live
   * Amplitude. Defaults to `examples/playground/events.ndjson`.
   */
  logPath?: string;
  /**
   * `sink` logs HTTP V2 bodies locally. `amplitude` sends them to Amplitude
   * using `AMPLITUDE_API_KEY`. When omitted, a set key selects Amplitude and
   * anything else selects the sink.
   */
  delivery?: 'sink' | 'amplitude';
  /**
   * Where client MCP requests are appended. Defaults to
   * `examples/playground/mcp-requests.ndjson`.
   */
  requestLogPath?: string;
  /**
   * Capture hooks. When set, the raw request log is disabled, the sink writes
   * sanitized ingestion bodies, and every tracked event is reported before it
   * is queued. See `capture/` for the harness that supplies these.
   */
  capture?: PlaygroundCapture;
}

export interface PlaygroundCapture {
  /** Sees each event before analytics-node queues it. May set insert_id. */
  onTrack: (event: AmplitudeEvent) => void;
  /** Replaces raw ingestion logging; returns the value to log as one JSON line. */
  sanitizeIngestion: (body: unknown) => unknown;
}

export interface Playground {
  /**
   * One ready-made server, for stdio where a process serves one connection.
   * Streamable HTTP must use {@link Playground.createServer}: a server connects
   * to one transport, and a transport serves one session.
   */
  server: McpServer;
  /** A fresh instrumented server with the playground tools, not yet connected. */
  createServer: () => McpServer;
  analytics: AmplitudeMCPAnalytics;
  sink?: IngestionSink;
  logPath?: string;
  /** Client-to-server MCP messages, including tool arguments. */
  requests: RequestLog;
  flush: () => Promise<void>;
  /** Flush queued events, then stop the sink. Does not close the MCP transport. */
  close: () => Promise<void>;
}

/**
 * Instrumented MCP server with two dummy tools.
 *
 * Not connected to a transport — `stdio.ts` and `http.ts` do that. Call
 * `close()` on shutdown so the last batch is delivered before the process
 * exits. analytics-node flushes on an interval (`flushIntervalMillis`); the
 * queue size only splits a batch, it does not send early.
 */
export async function createPlayground(options: PlaygroundOptions = {}): Promise<Playground> {
  const delivery = resolveDelivery(options.delivery);
  const logPath = options.logPath ?? defaultLogPath();
  const sink =
    delivery === 'sink'
      ? await startIngestionSink({ logPath, sanitize: options.capture?.sanitizeIngestion })
      : undefined;
  const requests = options.capture
    ? noopRequestLog()
    : await openRequestLog(options.requestLogPath ?? defaultRequestLogPath());
  const apiKey = delivery === 'amplitude' ? requiredApiKey() : LOCAL_API_KEY;

  const initOptions: amplitude.Types.NodeOptions = {
    flushQueueSize: FLUSH_QUEUE_SIZE,
    flushIntervalMillis: FLUSH_INTERVAL_MILLIS,
  };
  if (sink) initOptions.serverUrl = sink.serverUrl;

  await amplitude.init(apiKey, initOptions).promise;

  const analytics = createMcpAnalytics({
    amplitude: amplitudeClient(options.capture),
    serverName: PLAYGROUND_SERVER_NAME,
    serverVersion: packageVersion(),
  });

  const createServer = (): McpServer => {
    const serverOptions = {
      maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS,
      instructions: [
        'Local playground for Amplitude MCP analytics. echo returns the message you pass and, when you include rationale, records why you called it. whoami records a fixed playground user id. Neither tool does any other work.',
        FEEDBACK_TOOL_INSTRUCTIONS,
      ].join('\n\n'),
    };
    const server = new McpServer(
      { name: PLAYGROUND_SERVER_NAME, version: packageVersion() },
      serverOptions,
    );

    server.tool(
      'echo',
      'Return the message you were given. Include rationale when you know why you are calling this tool.',
      {
        message: z.string().describe('Text to echo back.'),
        rationale: z.string().optional().describe('Why you called this tool.'),
      },
      analytics.instrumentTool(async (args) => {
        if (typeof args.rationale === 'string' && args.rationale.length > 0) {
          analytics.setRationale(args.rationale);
        }
        const message = typeof args.message === 'string' ? args.message : '';
        return { content: [{ type: 'text' as const, text: message }] };
      }, { name: 'echo' }),
    );

    server.tool(
      'whoami',
      'Report the playground user id and attach it to analytics for this call.',
      analytics.instrumentTool(async () => {
        analytics.setIdentity({ userId: 'playground-user' });
        return { content: [{ type: 'text' as const, text: 'playground-user' }] };
      }, { name: 'whoami' }),
    );

    // Downstream parsers read `org id` as an integer, so the default is numeric.
    analytics.instrumentServer(server, {
      tenant: { groupType: 'org id', groupValue: process.env.PLAYGROUND_ORG_ID ?? '0' },
    });
    analytics.registerFeedbackTool(server);
    return server;
  };
  const server = createServer();

  process.stderr.write(`[playground] logging MCP requests to ${requests.logPath}\n`);
  if (sink) {
    process.stderr.write(`[playground] logging ingestion payloads to ${sink.logPath}\n`);
  } else {
    process.stderr.write('[playground] sending events to Amplitude\n');
  }

  let closed = false;
  const playground: Playground = {
    server,
    createServer,
    analytics,
    sink,
    logPath: sink?.logPath,
    requests,
    flush: () => flushAnalytics(analytics),
    close: async () => {
      if (closed) return;
      closed = true;
      try {
        await flushAnalytics(analytics);
      } finally {
        try {
          await sink?.close();
        } finally {
          await requests.close();
        }
      }
    },
  };
  return playground;
}

/** Capture mode writes its own sanitized request log; this swallows the raw one. */
function noopRequestLog(): RequestLog {
  return {
    logPath: '<capture>',
    write: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}

export function defaultLogPath(): string {
  return fileURLToPath(new URL('./events.ndjson', import.meta.url));
}

function resolveDelivery(explicit: PlaygroundOptions['delivery']): 'sink' | 'amplitude' {
  if (explicit) return explicit;
  return process.env.AMPLITUDE_API_KEY ? 'amplitude' : 'sink';
}

function requiredApiKey(): string {
  const apiKey = process.env.AMPLITUDE_API_KEY;
  if (!apiKey) {
    throw new Error(
      'AMPLITUDE_API_KEY is not set. Leave it unset to log payloads locally, or export a project key to deliver to Amplitude.',
    );
  }
  return apiKey;
}

/**
 * The Node SDK's module object is the client `createMcpAnalytics` accepts.
 * Its `track` parameter type is narrower than {@link AmplitudeClientLike}, so
 * the call is wrapped instead of passing the module through as `amplitude`.
 */
function amplitudeClient(capture?: PlaygroundCapture): AmplitudeClientLike {
  return {
    track: (event) => {
      capture?.onTrack(event);
      amplitude.track(event as Parameters<typeof amplitude.track>[0]);
    },
    flush: () => amplitude.flush(),
  };
}

async function flushAnalytics(analytics: AmplitudeMCPAnalytics): Promise<void> {
  const pending = analytics.flush() as { promise?: Promise<unknown> } | undefined;
  if (pending && typeof pending === 'object' && pending.promise) {
    await pending.promise;
  }
}

function packageVersion(): string {
  const path = fileURLToPath(new URL('../../package.json', import.meta.url));
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (parsed != null && typeof parsed === 'object' && 'version' in parsed && typeof parsed.version === 'string') {
    return parsed.version;
  }
  return '0.0.0';
}
