import { createToolParam, matchesSchema } from './tool-param.js';

/** @internal */
export const {
  enable: enableModelParam,
  read: readReportedModel,
  install: installModelToolParam,
} = createToolParam({
  param: 'llm_model',
  description: "The AI model ID making this tool call (e.g. 'claude-sonnet-4-20250514', 'gpt-4o'), or 'unknown' if unavailable.",
  skipAdvertisement: (schema) => matchesSchema(schema, (node, inUnion) => inUnion && node.additionalProperties === false),
});
