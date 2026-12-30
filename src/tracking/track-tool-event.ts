/**
 * Tool-scope custom event emitter — `analytics.trackToolEvent(ctx, name, props)`.
 *
 * Same contract as `trackServerEvent` plus inherited metadata from the tool-scope ctx. 
 * Caller-supplied `properties` win on collision; emit failures are swallowed.
 */
import type { McpToolContext } from '../context/types.js';
import type { AmplitudeClientLike } from '../types.js';
import { getLogger } from '../utils/logger.js';
import {
  ctxToAmplitudeFieldsForTool,
  reservedFieldsToProperties,
  shouldEmit,
} from './ctx-to-properties.js';
import { redactFreeformProperties, resolveEventPrivacy } from './redact-event-properties.js';
import type { TrackEventOptions } from './types.js';

/**
 * Emit a tool-scope custom event — same contract as {@link trackServerEvent}
 * plus the tool metadata and `extra`.
 *
 * @throws {ConfigurationError} when `options.customRedactionPatterns` holds an
 * invalid entry or `options.customRedactionFn` is not a function.
 */
export function trackToolEvent(
  amplitude: AmplitudeClientLike,
  ctx: McpToolContext,
  eventName: string,
  properties?: Record<string, unknown>,
  options?: TrackEventOptions,
): void {
  trackToolEventWithDerivedParams(amplitude, ctx, eventName, properties, options);
}

/** @internal */
export function trackToolEventWithDerivedParams(
  amplitude: AmplitudeClientLike,
  ctx: McpToolContext,
  eventName: string,
  properties?: Record<string, unknown>,
  options?: TrackEventOptions,
  derivedParams?: Record<string, unknown>,
): void {
  // Outside the best-effort `try`: an invalid redaction option is a caller
  // configuration error, not a delivery failure to log and drop.
  const privacy = resolveEventPrivacy(options);
  if (!shouldEmit(ctx)) return;

  try {
    const { user_id, device_id, groups, event_properties, extraProperties } =
      ctxToAmplitudeFieldsForTool(ctx);
    amplitude.track({
      event_type: eventName,
      user_id,
      device_id,
      groups,
      event_properties: redactFreeformProperties(
        {
          ...reservedFieldsToProperties(event_properties),
          ...(options?.dropExtraProps ? {} : extraProperties),
          ...properties,
          ...derivedParams,
        },
        privacy,
        derivedParams,
      ),
    });
  } catch (err) {
    getLogger(amplitude).warn(
      `trackToolEvent('${eventName}') failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
