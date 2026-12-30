/**
 * The tool-instrumentation wrapper — `analytics.instrumentTool(handler, meta)`.
 *
 * The handler is your native MCP tool handler, unchanged — `(args, extra)` with
 * a schema, `(extra)` without. `instrumentTool` does not alter its signature;
 * wrap your existing handler and it works as-is.
 *
 * On each call it:
 *   1. Builds the per-request context (transport-aware correlation anchor,
 *      client info, protocol version) from the scope bound by `instrumentServer`.
 *      The SDK builds the context; you never construct or pass it.
 *   2. Runs the handler with that context available via `getCurrentContext()`
 *      (the `track*` methods also accept it explicitly).
 *   3. Emits a tool-call event (success + duration, or failure) and records the
 *      error on the context. A failure is either a thrown exception OR a tool
 *      result carrying `isError: true`.
 *   4. Preserves the underlying handler's sync/async shape — a sync handler
 *      returns its sync result; an async handler returns a promise.
 *
 * If `instrumentServer` was never called, the wrapper is a no-op passthrough:
 * the handler runs untouched and nothing is emitted.
 *
 * Handler exceptions are RE-THROWN after the failure event is emitted, so the 
 * MCP SDK still surfaces them to the client; the best-effort guarantee applies 
 * only to event emission, not to the handler's return value.
 */
import { DEFAULT_PARAM_NEVER_KEYS, type ErrorMessageSanitizer, type RationaleFallback } from '../config.js';
import type { PrivacyConfig } from '../core/privacy.js';
import { runWithContext, setContextRationale } from '../context/als.js';
import type { ClientInfoResolver, IdentityResolver, McpServerContext, McpToolContext, McpToolMeta } from '../context/types.js';
import { buildToolContext } from '../core/build-context.js';
import type { ServerIdentity } from '../core/identity.js';
import { byteSize } from '../core/serialize.js';
import type { ToolHandler, ToolResult } from '../core/mcp.js';
import { enableModelParam, readReportedModel } from '../core/model-tool-param.js';
import { enableRationaleParam, readReportedRationale } from '../core/rationale-tool-param.js';
import { markToolCallDispatched } from '../core/tool-call-hook.js';
import { buildToolError, classifyError, errorMessageFromResult, isErrorResult } from '../errors.js';
import type { AmplitudeClientLike } from '../types.js';
import { isPromise } from '../utils/common.js';
import { getLogger } from '../utils/logger.js';
import type { Logger } from '../utils/logger.js';
import { emitToolCallResponse } from './events/tool-call-response.js';
import {
  captureParamProperties,
  resolveToolParamCapture,
} from './param-capture.js';
import type { ResolvedToolParamCapture } from './param-capture.js';

/**
 * Dependencies the standalone {@link instrumentTool} factory needs from the client.
 *
 * @internal Not part of the public package surface — construct a client and use
 * `AmplitudeMCPAnalytics.instrumentTool(handler, meta)` instead.
 */
export interface InstrumentToolDependencies {
  amplitude: AmplitudeClientLike;
  /**
   * The server scope bound by `instrumentServer`, or `undefined` when it was
   * never called. Resolved on *every* invocation (not captured at wrap time)
   * because the binding is late and mutable: the scope is set when
   * `instrumentServer`'s wrapped `connect()` runs — which happens *after* tools
   * are wrapped — and is mutated again at the handshake (`clientInfo`).
   *
   * When this returns `undefined`, {@link instrumentTool} is a no-op passthrough
   * (see its doc) — it does NOT fabricate a floor and emit.
   */
  getServerCtx: () => McpServerContext | undefined;
  resolveIdentity?: IdentityResolver;
  /** Resolved per invocation, like {@link getServerCtx} — the identity comes
   *  from the dispatching server's binding (or the last-connected fallback),
   *  not from whatever happened to be bound at wrap time. */
  getServerIdentity?: () => ServerIdentity | undefined;
  /** The dispatching server's `resolveClientInfo` callback, resolved per
   *  invocation for the same reason as {@link getServerIdentity}. */
  getClientInfoResolver?: () => ClientInfoResolver | undefined;
  /**
   * Whether to emit the default `[MCP] Tool Call Response` event. When `false`, 
   * the wrapper still builds and runs under `ctx` (so custom events and 
   * `setIdentity` work), but emits no default event. 
   * @default true
   */
  trackToolCalls: boolean;
  captureModel?: boolean;
  rationale?: boolean;
  rationaleFallback?: RationaleFallback;
  /** Rewrites/drops `[MCP] Error Message`, from `config.sanitizeErrorMessage`. */
  sanitizeErrorMessage?: ErrorMessageSanitizer;
  /** Redaction policy applied to free-form event content at emit time. */
  privacy?: PrivacyConfig;
  /** Whether content-free parameter shape capture is enabled. */
  captureParamShape?: boolean;
  /** Global parameter keys excluded from capture. */
  paramNeverKeys?: readonly string[];
  logger?: Logger;
}

/**
 * Build the wrapped handler for an MCP tool. The returned function has the same
 * shape as the handler you pass in, so it drops into the MCP SDK's
 * `server.tool(name, schema, fn)` slot.
 *
 * Exposed as a standalone factory (separate from the {@link
 * import('../client.js').AmplitudeMCPAnalytics} method) so it can be reused
 * without constructing a full client.
 *
 * @internal Not part of the public package surface. Consumers instrument tools
 * via `AmplitudeMCPAnalytics.instrumentTool(handler, meta)`.
 */
export function instrumentTool<Args extends unknown[], R extends ToolResult>(
  deps: InstrumentToolDependencies,
  handler: ToolHandler<Args, R>,
  meta: McpToolMeta,
): (...args: Args) => R {
  let warnedUnbound = false;

  const trackToolCalls = deps.trackToolCalls !== false;
  const captureResolution = resolveToolParamCapture(meta.paramCapture);
  const logger = deps.logger ?? getLogger(deps.amplitude);
  const neverKeys = deps.paramNeverKeys ?? DEFAULT_PARAM_NEVER_KEYS;
  const capture = captureResolution.disabled ? undefined : captureResolution.policy;
  for (const warning of captureResolution.warnings) {
    logger.warn(
      `AmplitudeMCPAnalytics: instrumentTool('${meta.name}') ${warning}; parameter capture ${
        captureResolution.disabled
          ? 'is disabled for this tool'
          : 'will continue, ignoring the invalid fields'
      }.`,
    );
  }

  const wrapped = (...callArgs: Args): R => {
    const extra = callArgs[callArgs.length - 1] ?? {};
    // This request reached a tool callback, so the `tools/call` rejection hook
    // must never emit for it — `[MCP] Tool Call Response` (below) owns
    // dispatched calls. Marked unconditionally, before any early return.
    markToolCallDispatched(extra);

    const serverCtx = deps.getServerCtx();

    // No instrumentServer() binding → analytics is off: run the original handler
    // untouched, emit nothing, and establish no ambient context. Warn once per
    // tool so a missing instrumentServer() doesn't silently drop every event.
    if (serverCtx === undefined) {
      if (!warnedUnbound) {
        warnedUnbound = true;
        getLogger(deps.amplitude).warn(
          `AmplitudeMCPAnalytics: instrumentTool('${meta.name}') ran without instrumentServer(); analytics is disabled for this tool. Call instrumentServer(server) before connect() to enable tracking.`,
        );
      }
      return handler(...callArgs);
    }

    const startMs = performance.now();
    const ctx = buildToolContext(serverCtx, meta, extra, {
      resolveIdentity: deps.resolveIdentity,
      resolveClientInfo: deps.getClientInfoResolver?.(),
      serverIdentity: deps.getServerIdentity?.(),
      logger: deps.logger,
    }, deps.captureModel ? readReportedModel(extra, wrapped) : undefined);

    if (deps.rationale) setContextRationale(ctx, readReportedRationale(extra, wrapped));

    let result: R;
    try {
      result = runWithContext(ctx, () => handler(...callArgs));
    } catch (err) {
      // Synchronous throw — record the failure, then rethrow so the SDK surfaces
      // it. The wrapper owns the rethrow; the recorder only emits telemetry.
      recordToolCall({
        ctx,
        thrown: err,
        amplitude: deps.amplitude,
        durationMs: performance.now() - startMs,
        callArgs,
        track: trackToolCalls,
        rationaleFallback: deps.rationaleFallback,
        sanitize: deps.sanitizeErrorMessage,
        privacy: deps.privacy,
        capture,
        captureDisabled: captureResolution.disabled,
        captureShape: deps.captureParamShape ?? true,
        neverKeys,
        logger,
      });
      throw err;
    }

    // Async handler — hook into the promise to capture the real duration and
    // outcome without forcing all callers to be async.
    if (isPromise(result)) {
      const tracked = result.then(
        (value) => {
          recordToolCall({
            ctx,
            returned: value,
            amplitude: deps.amplitude,
            durationMs: performance.now() - startMs,
            callArgs,
            track: trackToolCalls,
            rationaleFallback: deps.rationaleFallback,
            sanitize: deps.sanitizeErrorMessage,
            privacy: deps.privacy,
            capture,
            captureDisabled: captureResolution.disabled,
            captureShape: deps.captureParamShape ?? true,
            neverKeys,
            logger,
          });
          return value;
        },
        (err) => {
          recordToolCall({
            ctx,
            thrown: err,
            amplitude: deps.amplitude,
            durationMs: performance.now() - startMs,
            callArgs,
            track: trackToolCalls,
            rationaleFallback: deps.rationaleFallback,
            sanitize: deps.sanitizeErrorMessage,
            privacy: deps.privacy,
            capture,
            captureDisabled: captureResolution.disabled,
            captureShape: deps.captureParamShape ?? true,
            neverKeys,
            logger,
          });
          throw err;
        },
      );
      return tracked as R;
    }

    recordToolCall({
      ctx,
      returned: result,
      amplitude: deps.amplitude,
      durationMs: performance.now() - startMs,
      callArgs,
      track: trackToolCalls,
      rationaleFallback: deps.rationaleFallback,
      sanitize: deps.sanitizeErrorMessage,
      privacy: deps.privacy,
      capture,
      captureDisabled: captureResolution.disabled,
      captureShape: deps.captureParamShape ?? true,
      neverKeys,
      logger,
    });
    return result;
  };
  if (deps.captureModel) enableModelParam(wrapped);
  if (deps.rationale) enableRationaleParam(wrapped);
  return wrapped;
}

/**
 * The single point `instrumentTool` funnels every tool call through. It resolves
 * the call status, classifies any error onto `ctx.error`, then emits the default
 *  event unless `track` is `false`.
 *
 * A call is considered a failure when:
 *   - a thrown exception (protocol-level error), classified via {@link classifyError};
 *   - a returned result carrying `isError: true` (tool-execution error reported in-band — the SDK does not throw it), classified as `returned_error`.
 * @internal
 */
function recordToolCall<Args extends unknown[]>(params: {
  ctx: McpToolContext;
  amplitude: AmplitudeClientLike;
  durationMs: number;
  /** The handler's call args — request body (`args[0]`) + `extra`. */
  callArgs: Args;
  thrown?: unknown;
  returned?: unknown;
  /** Emit the default `[MCP] Tool Call Response` event. */
  track: boolean;
  rationaleFallback: RationaleFallback | undefined;
  /**
   * Rewrites/drops `[MCP] Error Message` on the emitted event.
   *
   * Required rather than optional — `undefined` must be passed explicitly. There
   * are four call sites (sync throw, sync return, async resolve, async reject)
   * and one of them originally forgot this, letting a sync handler's `isError`
   * text bypass `sanitizeErrorMessage` entirely. Making it required means the
   * compiler catches that omission instead of a reviewer.
   */
  sanitize: ErrorMessageSanitizer | undefined;
  /**
   * Redaction policy forwarded to the emitter. Required rather than optional so
   * each of the four call sites has to pass it, the same way `sanitize` is.
   */
  privacy: PrivacyConfig | undefined;
  capture: ResolvedToolParamCapture | undefined;
  captureDisabled: boolean;
  captureShape: boolean;
  neverKeys: readonly string[];
  logger: Logger;
}): void {
  const { ctx, amplitude, durationMs, callArgs } = params;
  let isToolError = false;

  if ('thrown' in params) {
    ctx.error = classifyError(params.thrown);
    isToolError = true;
  } else if ('returned' in params && isErrorResult(params.returned)) {
    ctx.error = ctx.error != null
      // preserve the pre-existing error context (e.g. when constructed by `analytics.toolError(ctx, input)`)
      ? ctx.error
      : buildToolError({
        code: 'returned_error',
        message: errorMessageFromResult(params.returned) ?? 'Tool returned an error result',
      });
    isToolError = true;
  }

  if (!params.track) return;

  if (!ctx.request?.rationale && params.rationaleFallback) {
    try {
      setContextRationale(ctx, params.rationaleFallback(ctx));
    } catch {
      // A fallback must not affect the tool response.
    }
  }

  let paramProperties: Record<string, unknown> | undefined;
  let derivedParamProperties: Record<string, unknown> | undefined;
  const toolArgs = callArgs.length > 1 ? callArgs[0] : undefined;
  if (
    !params.captureDisabled &&
    toolArgs != null &&
    typeof toolArgs === 'object'
  ) {
    try {
      const captured = captureParamProperties(
        toolArgs as Record<string, unknown>,
        {
          shape: params.captureShape,
          neverKeys: params.neverKeys,
          policy: params.capture,
          logger: params.logger,
          toolName: ctx.tool.name,
          privacy: params.privacy,
        },
      );
      paramProperties = captured.tier1;
      derivedParamProperties = captured.tier2;
    } catch {
      params.logger.debug(
        `AmplitudeMCPAnalytics: parameter capture for '${ctx.tool.name}' failed; parameter properties were omitted.`,
      );
    }
  }

  // Custom fields ride on `ctx.tool.extra` and are resolved downstream.
  emitToolCallResponse(
    amplitude,
    ctx,
    {
      isToolError,
      durationMs,
      requestSizeBytes: byteSize(callArgs.length > 1 ? callArgs[0] : undefined),
      responseSizeBytes: 'returned' in params ? byteSize(params.returned) : undefined,
      paramProperties,
      derivedParamProperties,
    },
    params.sanitize,
    params.privacy,
  );
}
