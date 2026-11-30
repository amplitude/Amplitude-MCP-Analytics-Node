import { expect } from 'vitest';

export const rawAttributionKeys = [
  '[MCP] Client Name',
  '[MCP] Client Version',
  '[MCP] User Agent',
  '[MCP] Protocol Version',
];

export function expectRawAttribution(
  properties: Record<string, unknown> | undefined,
  name: string,
  version?: string,
  userAgent?: string,
  protocol?: unknown,
): void {
  expect(properties).toBeDefined();
  for (const [index, value] of [name, version, userAgent, protocol].entries()) {
    const key = rawAttributionKeys[index]!;
    if (value === undefined) expect(properties).not.toHaveProperty(key);
    else expect(properties).toHaveProperty(key, value);
  }
}
