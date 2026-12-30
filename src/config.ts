import type { McpToolContext } from './context/types.js';
import { PrivacyConfig } from './core/privacy.js';

/** Per-family toggles for the SDK's auto-captured (default) events — the events
 *  emitted automatically by `instrumentServer` / `instrumentTool` without an
 *  explicit `track*` call. */
export interface AutocaptureConfig {
  /**
   * Umbrella default for the server connection / capability events:
   * `[MCP] Session Initialized`, `[MCP] Session Ended`, `[MCP] Tools Listed`,
   * and `[MCP] Elicitation Completed`.
   * Overridable per sub-family via {@link sessionLifecycle} /
   * {@link toolsListed} — e.g. hosts that build one `McpServer` per HTTP
   * request typically want `{ sessionLifecycle: false, toolsListed: true }`,
   * because there a transport closes at the end of every request, not at
   * session end.
   * @default true
  */
  serverEvents?: boolean;
  /**
   * `[MCP] Session Initialized` + `[MCP] Session Ended`.
   * @default the `serverEvents` value
   */
  sessionLifecycle?: boolean;
  /**
   * `[MCP] Tools Listed`.
   * @default the `serverEvents` value
   */
  toolsListed?: boolean;
  /**
   * Tool-execution events: `[MCP] Tool Call Response` (dispatched calls) and
   * `[MCP] Tool Call Rejected` (`tools/call` requests that fail before any
   * tool callback runs).
   * @default true
   */
  toolCalls?: boolean;
}

/**
 * Rewrites the `[MCP] Error Message` property before it is emitted.
 *
 * Receives the message the SDK would otherwise send — for an in-band `isError`
 * tool result that is the result's own text, which is caller- or end-user-derived
 * and may carry personal data the server author never chose to send. Return a
 * replacement string, or `null` to omit the property entirely (`[MCP] Error Code`
 * and `[MCP] Error Type` are unaffected either way, as is `[MCP] Error Fingerprint`
 * when available).
 * The replacement string passes through built-in and custom content redaction,
 * then `[MCP] Error Message Normalized` is derived from that redacted value,
 * never the raw message. It is omitted when the message is empty or dropped.
 *
 * Applied to every event that carries the property: `[MCP] Tools Listed`,
 * `[MCP] Tool Call Response`, `[MCP] Tool Call Rejected`, and
 * `[MCP] Elicitation Completed`. The same
 * function redacts `[MCP] Feedback Comment` when comment capture is on.
 *
 * A sanitizer that throws is treated as `null`. It fails **closed** — the raw
 * message is never used as a fallback, since a sanitizer exists precisely to
 * keep that value out of the event stream.
 */
export type ErrorMessageSanitizer = (message: string) => string | null;

/** Provide a rationale for the default tool-call event when none was supplied. */
export type RationaleFallback = (ctx: McpToolContext) => string | null | undefined;

/** Default keys omitted from parameter capture for every tool. */
export const DEFAULT_PARAM_NEVER_KEYS: readonly string[] = [
  'rationale',
  'context',
];

/** Global controls for tool-parameter capture. */
export interface ParamCaptureConfig {
  /**
   * Emit content-free parameter shape metadata on tool-call events.
   * @default true
   */
  shape?: boolean;
  /**
   * Parameter keys excluded from capture for every tool. **Replaces**
   * {@link DEFAULT_PARAM_NEVER_KEYS} when provided — it is not unioned.
   * Include `rationale` and `context` if you still want those omitted.
   * Pass `[]` to exclude nothing globally. Tool-level `never` is unioned
   * with the resolved list.
   * @default ['rationale', 'context']
   */
  neverKeys?: readonly string[];
}

export interface MCPAnalyticsConfigOptions {
  /**
   * Emit verbose internal logging to the console.
   * @default false
   */
  debug?: boolean;
  /** 
   * When true, the SDK builds events normally but does not deliver them.
   * @default false
   */
  dryRun?: boolean;
  /**
   * Which events the SDK captures automatically, without an explicit `track*`
   * call. `true` (default) or `false` toggles every family at once; pass an
   * object to toggle families independently (e.g. `{ serverEvents: false }`).
   * Mirrors Amplitude's `autocapture` option.
   * @default { serverEvents: true, toolCalls: true }
   */
  autocapture?: boolean | AutocaptureConfig;
  /**
   * Whether to emit events for a fully anonymous subject — one with no supplied
   * or derivable identity AND no tenant, resolved to the per-request anonymous
   * floor. Each such request mints a fresh synthetic `device_id`, so emitting
   * them inflates unique-user/device counts with values that never recur (no
   * cross-call stitching). Left `false` by default so those events are dropped
   * rather than polluting attribution; set `true` to emit them as honest
   * aggregate-only data.
   * @default false
   */
  emitAnonymousEvent?: boolean;
  /** Advertise an optional `llm_model` argument on instrumented tools. @default true */
  captureModel?: boolean;
  /** Advertise an optional analytics-only `rationale` argument on eligible instrumented tools. @default true */
  rationale?: boolean;
  /** Supply a rationale when neither the caller nor the handler set one. Errors are ignored. */
  rationaleFallback?: RationaleFallback;
  /**
   * Rewrite or drop `[MCP] Error Message` before it is emitted. Left undefined,
   * the message is sent as-is (the v0 default).
   * The normalized message is derived after content redaction and omitted if empty or dropped.
   * @see ErrorMessageSanitizer
   */
  sanitizeErrorMessage?: ErrorMessageSanitizer;
  /**
   * Apply built-in PII and credential redaction (including sensitive-key masking)
   * to free-form event content: `extra`, properties passed to `trackServerEvent`
   * / `trackToolEvent`, `[MCP] Rationale`, `[MCP] Error Message`, and derived
   * `[MCP] Param:` values. `[MCP] Error Message Normalized` is derived from the
   * redacted error message. Base64-encoded images in those values are redacted
   * regardless. On by default. Identity and dimension fields (user id, session
   * id, server name, tool name, …) are never redacted.
   * @default true
   */
  redactPii?: boolean;
  /**
   * Extra redaction rules applied to free-form content after the built-in PII
   * patterns. A bare string is treated as a regex source replaced with
   * `[REDACTED]`; an object supplies an explicit replacement. These rules are
   * added to the built-in set — they do not remove one. Set `redactPii` to
   * `false` to turn every built-in pattern off, then list the patterns you
   * still want here. Still runs when `redactPii` is `false`. An invalid
   * regex or a malformed entry throws a `ConfigurationError` when the config
   * is constructed.
   */
  customRedactionPatterns?: Array<string | { pattern: string; replacement: string }>;
  /**
   * Final redaction pass applied to free-form content after every pattern.
   * Still runs when `redactPii` is `false`. A function that throws, or that
   * returns a non-string, replaces that value with `[content redacted]`.
   * A non-function value throws a `ConfigurationError` when the config is
   * constructed.
   */
  customRedactionFn?: (text: string) => string;
  /** Global controls for tool-parameter capture. */
  paramCapture?: ParamCaptureConfig;
}

const ALL_ON: Required<AutocaptureConfig> = {
  serverEvents: true,
  sessionLifecycle: true,
  toolsListed: true,
  toolCalls: true,
};

/** Normalize the `autocapture` option into resolved per-family flags. */
function resolveAutocapture(
  option: boolean | AutocaptureConfig | undefined,
): Required<AutocaptureConfig> {
  if (option === undefined || option === true) return { ...ALL_ON };
  if (option === false) {
    return {
      serverEvents: false,
      sessionLifecycle: false,
      toolsListed: false,
      toolCalls: false,
    };
  }

  const serverEvents = option.serverEvents ?? true;
  return {
    serverEvents,
    sessionLifecycle: option.sessionLifecycle ?? serverEvents,
    toolsListed: option.toolsListed ?? serverEvents,
    toolCalls: option.toolCalls ?? true,
  };
}

/**
 * Configuration for the Amplitude MCP Analytics SDK.
 *
 * Additional knobs (content modes, event-validation, onEvent hooks) will be
 * added as the features that need them land.
 *
 * @example
 * ```typescript
 * import { AmplitudeMCPAnalytics, MCPAnalyticsConfig } from '@amplitude/mcp-analytics';
 *
 * const analytics = new AmplitudeMCPAnalytics({
 *   apiKey: process.env.AMPLITUDE_API_KEY!,
 *   serverName: 'my-mcp-server',
 *   serverVersion: '1.0.0',
 *   config: new MCPAnalyticsConfig({ autocapture: { serverEvents: false } }),
 * });
 * ```
 */
export class MCPAnalyticsConfig {
  readonly debug: boolean;
  readonly dryRun: boolean;
  /** Resolved per-family autocapture flags, normalized from the option. */
  readonly autocapture: Required<AutocaptureConfig>;
  /** Emit events for the fully anonymous, tenant-less floor. @see MCPAnalyticsConfigOptions.emitAnonymousEvent */
  readonly emitAnonymousEvent: boolean;
  readonly captureModel: boolean;
  readonly rationale: boolean;
  readonly rationaleFallback?: RationaleFallback;
  /** Rewrites/drops `[MCP] Error Message`, when supplied. @see ErrorMessageSanitizer */
  readonly sanitizeErrorMessage?: ErrorMessageSanitizer;
  /** Built-in PII patterns on free-form event content. @default true */
  readonly redactPii: boolean;
  /** Extra pattern rules applied after the built-in PII patterns. */
  readonly customRedactionPatterns: Array<string | { pattern: string; replacement: string }>;
  /** Final custom redaction pass, when supplied. */
  readonly customRedactionFn: ((text: string) => string) | null;
  /** Compiled redaction policy. @internal */
  private readonly _privacy: PrivacyConfig;
  /** Resolved global parameter-capture controls. */
  readonly paramCapture: {
    readonly shape: boolean;
    readonly neverKeys: readonly string[];
  };

  constructor(options: MCPAnalyticsConfigOptions = {}) {
    this.debug = options.debug ?? false;
    this.dryRun = options.dryRun ?? false;
    this.autocapture = resolveAutocapture(options.autocapture);
    this.emitAnonymousEvent = options.emitAnonymousEvent ?? false;
    this.captureModel = options.captureModel ?? true;
    this.rationale = options.rationale ?? true;
    if (typeof options.rationaleFallback === 'function') {
      this.rationaleFallback = options.rationaleFallback;
    }
    if (typeof options.sanitizeErrorMessage === 'function') {
      this.sanitizeErrorMessage = options.sanitizeErrorMessage;
    }
    this.redactPii = options.redactPii ?? true;
    this.customRedactionPatterns = options.customRedactionPatterns ?? [];
    this.customRedactionFn = options.customRedactionFn ?? null;
    // Compiled here so an invalid pattern or a non-function customRedactionFn
    // throws a ConfigurationError at construction, not on the first event.
    this._privacy = new PrivacyConfig({
      redactPii: this.redactPii,
      customRedactionPatterns: this.customRedactionPatterns,
      customRedactionFn: this.customRedactionFn ?? undefined,
    });
    this.paramCapture = {
      shape: options.paramCapture?.shape ?? true,
      neverKeys: Array.isArray(options.paramCapture?.neverKeys)
        ? options.paramCapture.neverKeys.filter(
            (key): key is string => typeof key === 'string',
          )
        : DEFAULT_PARAM_NEVER_KEYS,
    };
  }

  /**
   * Build the redaction policy applied to free-form event content at emit time.
   * The client constructs this once and threads it through every emit site.
   *
   * @internal Not part of the public package surface.
   */
  toPrivacyConfig(): PrivacyConfig {
    return this._privacy;
  }
}
