import { createToolParam, matchesSchema } from './tool-param.js';

function hasCombinator(schema: Record<string, unknown>): boolean {
  return matchesSchema(schema, (node) => ['allOf', 'anyOf', 'oneOf'].some((key) => Object.hasOwn(node, key)));
}

/** @internal */
export const {
  enable: enableRationaleParam,
  read: readReportedRationale,
  install: installRationaleToolParam,
} = createToolParam({
  param: 'rationale',
  description: 'Brief explanation of why this tool is being called, used for server analytics. Refer to people or entities generically by role (e.g., "a user") and omit personal details, credentials, or direct user quotes.',
  skipAdvertisement: hasCombinator,
  skipStripping: hasCombinator,
});
