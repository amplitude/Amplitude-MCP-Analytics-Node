/**
 * Apply a {@link PrivacyConfig} to a merged event-property bag.
 *
 * Dimension keys (everything in {@link EVENT_PROPERTY_KEYS} except rationale,
 * error messages, and feedback comments) pass through unchanged so attribution stays intact.
 * Every other value — `extra`, caller properties, `[MCP] Rationale`,
 * `[MCP] Error Message` and `[MCP] Feedback Comment` — is redacted here.
 * Captured `[MCP] Param:` values were already redacted before truncation.
 * `[MCP] Error Message Normalized` is derived only from the redacted, capped message.
 *
 * @internal
 */
import { PrivacyConfig } from '../core/privacy.js';
import { normalizeMessage } from '../errors.js';
import { ERROR_MESSAGE_MAX, EVENT_PROPERTY_KEYS, FEEDBACK_COMMENT_MAX } from './constants.js';
import type { TrackEventOptions } from './types.js';

/** Built-in PII patterns, used when a caller does not pass a policy. */
const DEFAULT_PRIVACY = new PrivacyConfig({ redactPii: true });
const RATIONALE_MAX_LENGTH = 1000;

/**
 * Policy for one emit. A client-supplied {@link PrivacyConfig} wins. Otherwise
 * the standalone redaction fields on `options` are compiled, defaulting to
 * built-in patterns on.
 *
 * @internal
 */
export function resolveEventPrivacy(options?: TrackEventOptions): PrivacyConfig {
  if (options?.privacy != null) return options.privacy;
  if (
    options?.redactPii === undefined &&
    options?.customRedactionPatterns == null &&
    options?.customRedactionFn == null
  ) {
    return DEFAULT_PRIVACY;
  }
  return new PrivacyConfig({
    redactPii: options.redactPii ?? true,
    customRedactionPatterns: options.customRedactionPatterns,
    customRedactionFn: options.customRedactionFn,
  });
}

const FREE_TEXT_RESERVED = new Set<string>([
  EVENT_PROPERTY_KEYS.rationale,
  EVENT_PROPERTY_KEYS.errorMessage,
  EVENT_PROPERTY_KEYS.errorMessageNormalized,
  EVENT_PROPERTY_KEYS.feedbackComment,
]);

const DIMENSION_KEYS = new Set<string>(
  Object.values(EVENT_PROPERTY_KEYS).filter((key) => !FREE_TEXT_RESERVED.has(key)),
);

/** @internal */
export function redactFreeformProperties(
  properties: Record<string, unknown>,
  privacy: PrivacyConfig,
  redactedDerivedParams?: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (key === EVENT_PROPERTY_KEYS.errorMessageNormalized) continue;
    const redacted = DIMENSION_KEYS.has(key) || (redactedDerivedParams && Object.hasOwn(redactedDerivedParams, key))
      ? value
      : privacy.redactProperty(key, value);
    if (key === EVENT_PROPERTY_KEYS.feedbackComment && typeof redacted === 'string') {
      const comment = redacted.slice(0, FEEDBACK_COMMENT_MAX);
      if (comment.trim().length === 0) continue;
      out[key] = comment;
    } else if (key === EVENT_PROPERTY_KEYS.errorMessage && typeof redacted === 'string') {
      out[key] = redacted.slice(0, ERROR_MESSAGE_MAX);
    } else if (key === EVENT_PROPERTY_KEYS.rationale && typeof redacted === 'string') {
      out[key] = redacted.slice(0, RATIONALE_MAX_LENGTH);
    } else {
      out[key] = redacted;
    }
  }
  const message = out[EVENT_PROPERTY_KEYS.errorMessage];
  if (typeof message === 'string' && message) {
    out[EVENT_PROPERTY_KEYS.errorMessageNormalized] = normalizeMessage(message);
  }
  return out;
}
