import { createRequire } from 'node:module';
import { afterAll, describe, expect, it } from 'vitest';
import { AmplitudeMCPAnalytics } from '../src/client.js';
import { tryRequire } from '../src/utils/resolve-module.js';

const nodeRequire = createRequire(import.meta.url);

interface NodeConfigView {
  apiKey: string;
  optOut: boolean;
}

interface EnrichmentPlugin {
  name: string;
  type: 'enrichment';
  setup: (config: NodeConfigView) => Promise<void>;
  execute: (event: unknown) => Promise<unknown>;
  teardown?: () => Promise<void>;
}

interface AnalyticsNodeModule {
  init: (apiKey: string, options?: { optOut?: boolean }) => { promise: Promise<void> };
  add: (plugin: EnrichmentPlugin) => { promise: Promise<void> };
}

const amplitude = nodeRequire('@amplitude/analytics-node') as AnalyticsNodeModule;

afterAll(() => {
  for (const id of Object.keys(nodeRequire.cache)) {
    if (id.includes('@amplitude/analytics-node')) {
      delete nodeRequire.cache[id];
    }
  }
});

describe('AmplitudeMCPAnalytics apiKey client', () => {
  it('leaves an initialised default analytics-node instance unchanged', async (): Promise<void> => {
    const loaded = tryRequire('@amplitude/analytics-node') as { init?: unknown } | null;
    expect(loaded?.init).toBe(amplitude.init);

    const hostKey = 'host-project-key';
    let tornDown = false;
    await amplitude.init(hostKey, { optOut: true }).promise;
    await amplitude
      .add({
        name: 'host-plugin',
        type: 'enrichment',
        setup: async () => undefined,
        execute: async (event) => event,
        teardown: async () => {
          tornDown = true;
        },
      })
      .promise;

    new AmplitudeMCPAnalytics({
      apiKey: 'mcp-project-key',
      serverName: 'mcp-server',
      serverVersion: '1.0.0',
    });

    expect(tornDown).toBe(false);

    let seen: NodeConfigView | undefined;
    await amplitude
      .add({
        name: 'config-reader',
        type: 'enrichment',
        setup: async (config) => {
          seen = { apiKey: config.apiKey, optOut: config.optOut };
        },
        execute: async (event) => event,
      })
      .promise;

    expect(seen).toEqual({ apiKey: hostKey, optOut: true });
  });
});
