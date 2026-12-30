import type { ErrorMessageSanitizer } from '../../config.js';
import type { McpServerContext, McpToolContext } from '../../context/types.js';
import type { ElicitationOutcome } from '../../core/elicitation-hook.js';
import type { PrivacyConfig } from '../../core/privacy.js';
import { classifyError, computeFingerprint } from '../../errors.js';
import type { AmplitudeClientLike } from '../../types.js';
import { ELICITATION_COMPLETED, EVENT_PROPERTY_KEYS as K } from '../constants.js';
import { sanitizeErrorMessage } from '../sanitize-error-message.js';
import { trackServerEvent } from '../track-server-event.js';
import { trackToolEvent } from '../track-tool-event.js';

/** Emit the outcome of a server-to-client elicitation request. @internal */
export function emitElicitationCompleted(
  amplitude: AmplitudeClientLike,
  ctx: McpServerContext,
  outcome: ElicitationOutcome,
  sanitize: ErrorMessageSanitizer | undefined,
  privacy: PrivacyConfig,
): void {
  const properties: Record<string, unknown> = {
    [K.isError]: outcome.isError,
    [K.responseDuration]: Math.round(outcome.durationMs),
  };
  if (outcome.mode != null) properties[K.elicitationMode] = outcome.mode;
  if (outcome.isError) {
    const { code, type } = classifyError(outcome.error);
    // The client can echo sensitive elicitation data in a protocol error's free text.
    const message = 'Elicitation request failed';
    const sanitized = sanitizeErrorMessage(message, sanitize);
    if (sanitized != null) properties[K.errorMessage] = sanitized;
    if (code != null && (type === 'transport_error' || /^-?\d+$/.test(code))) {
      properties[K.errorCode] = code;
    }
    properties[K.errorType] = type;
    properties[K.errorFingerprint] = computeFingerprint(type, message);
  } else if (outcome.action != null) {
    properties[K.elicitationAction] = outcome.action;
  }

  if ('tool' in ctx) {
    trackToolEvent(amplitude, ctx as McpToolContext, ELICITATION_COMPLETED, properties, { privacy });
  } else {
    trackServerEvent(amplitude, ctx, ELICITATION_COMPLETED, properties, { privacy });
  }
}
