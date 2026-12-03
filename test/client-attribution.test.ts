import { describe, expect, it } from 'vitest';
import { createServerContext, createToolContext } from '../src/context/index.js';
import type { McpClientInfo } from '../src/context/types.js';
import { buildServerContext } from '../src/core/build-context.js';
import { trackServerEvent, trackToolEvent } from '../src/tracking/index.js';
import type { AmplitudeEvent } from '../src/types.js';
import { rawAttributionKeys } from './client-attribution-assertions.js';
import fixtures from './fixtures/client-attribution.json';
import requestFixtures from './fixtures/request-attribution.json';

const attributionKeys = [
  ...rawAttributionKeys, '[MCP] Client Name Source',
  '[MCP] Client Family', '[MCP] Client Surface', '[MCP] Client Family Source',
];

describe('client attribution on custom events', () => {
  it.each(fixtures)('$case', ({ client, expected, protocolVersion }) => {
    const events: AmplitudeEvent[] = [];
    const amplitude = { track: (event: AmplitudeEvent) => events.push(event), flush: () => undefined };
    const ctx = createServerContext({
      server: { name: 'sdk-test' },
      transport: 'streamable-http',
      identity: { userId: 'test-user', resolvedFrom: 'explicit' },
      protocolVersion,
      // Fixture data includes intentionally malformed runtime inputs.
      client: Object.freeze(client) as McpClientInfo,
    });

    trackServerEvent(amplitude, ctx, 'server-custom');
    trackToolEvent(amplitude, createToolContext(ctx, { name: 'echo' }), 'tool-custom');

    expect(events).toHaveLength(2);
    for (const event of events) {
      const props = Object.entries(event.event_properties ?? {})
        .filter(([key]) => attributionKeys.includes(key));
      expect(Object.fromEntries(props)).toEqual(expected);
    }
  });
});

describe('synthetic legacy request signals on custom events (not modern transports)', () => {
  it.each(requestFixtures)('$case', ({ meta, headers, host, expected }) => {
    const events: AmplitudeEvent[] = [];
    const amplitude = { track: (event: AmplitudeEvent) => events.push(event), flush: () => undefined };
    const base = createServerContext({ server: { name: 'sdk-test' }, transport: 'streamable-http' });
    const ctx = buildServerContext(base, { _meta: meta, requestInfo: { headers } }, {
      serverIdentity: { userId: 'test-user' },
      resolveClientInfo: host == null ? undefined : () => host,
    });
    trackServerEvent(amplitude, ctx, 'server-custom');
    trackToolEvent(amplitude, createToolContext(ctx, { name: 'echo' }), 'tool-custom');

    expect(events).toHaveLength(2);
    for (const event of events) {
      const props = Object.entries(event.event_properties ?? {})
        .filter(([key]) => rawAttributionKeys.includes(key));
      expect(Object.fromEntries(props)).toEqual(expected);
    }
  });
});
