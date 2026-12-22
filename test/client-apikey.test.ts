import { createRequire } from 'node:module';
import { dirname, sep } from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';
import { AmplitudeMCPAnalytics } from '../src/client.js';

const require = createRequire(import.meta.url);

afterAll(() => {
  const packageRoot = dirname(require.resolve('@amplitude/analytics-node/package.json'));
  for (const path of Object.keys(require.cache)) {
    if (path.startsWith(packageRoot + sep)) {
      delete require.cache[path];
    }
  }
});

it('keeps the host analytics client separate from the apiKey client', async () => {
  const amplitude = require('@amplitude/analytics-node') as typeof import('@amplitude/analytics-node');
  const hostKey = 'host-project-key';
  await amplitude.init(hostKey, { optOut: true }).promise;

  const teardown = vi.fn(async () => {});
  await amplitude.add({
    name: 'host-enrichment',
    type: 'enrichment',
    async setup() {},
    async execute(event) {
      return event;
    },
    teardown,
  }).promise;

  new AmplitudeMCPAnalytics({
    apiKey: 'mcp-project-key',
    serverName: 'test-server',
    serverVersion: '1.0.0',
  });

  expect(teardown).not.toHaveBeenCalled();

  const captureConfig = vi.fn();
  await amplitude.add({
    name: 'host-config-probe',
    type: 'enrichment',
    async setup(config) {
      captureConfig(config.apiKey, config.optOut);
    },
    async execute(event) {
      return event;
    },
  }).promise;

  expect(captureConfig).toHaveBeenCalledWith(hostKey, true);
});
