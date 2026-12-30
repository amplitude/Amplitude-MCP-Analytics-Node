export const NO_SESSION = 'no-session';
export const UNKNOWN = 'unknown';

/** Default tool-execution event. */
export const TOOL_CALL_RESPONSE = '[MCP] Tool Call Response';

/**
 * Default rejected-tool-call event — a `tools/call` request that failed before
 * any tool callback ran (unknown/disabled tool, input-schema validation).
 * Server-scope on purpose: the attempted name is unvalidated caller input, so
 * it never lands on the `[MCP] Tool Name` reserved key.
 */
export const TOOL_CALL_REJECTED = '[MCP] Tool Call Rejected';

/** Upper bound on `[MCP] Attempted Tool Name` — rejected requests carry
 *  unvalidated names (typos, hallucinations, scanner junk), so the value is
 *  capped to keep property payloads bounded. */
export const ATTEMPTED_TOOL_NAME_MAX = 200;

export const ERROR_MESSAGE_MAX = 500;

/**
 * Default server connection / capability events. `[MCP] Session Initialized`
 * tracks the `initialize` handshake, so it fires wherever one happens —
 * including sessionless transport mode (`sessionIdGenerator: undefined`), which
 * drops the session id but keeps the handshake. Protocol revision
 * `2026-07-28` removes the handshake outright, so neither session event exists
 * there. `[MCP] Session Ended` additionally requires a transport that outlives
 * the request that opened it, since a per-request "session" has no duration to
 * report.
 */
export const SESSION_INITIALIZED = '[MCP] Session Initialized';
export const SESSION_ENDED = '[MCP] Session Ended';
export const TOOLS_LISTED = '[MCP] Tools Listed';
export const ELICITATION_COMPLETED = '[MCP] Elicitation Completed';

/**
 * Opt-in feedback event. Emitted only for a tool registered with
 * `registerFeedbackTool`, and never paired with `[MCP] Tool Call Response`.
 */
export const FEEDBACK_SUBMITTED = '[MCP] Feedback Submitted';

/** Cap on `[MCP] Feedback Comment`. Free text the user agreed to share. */
export const FEEDBACK_COMMENT_MAX = 500;

/** Cap on `[MCP] Feedback Tool Names` after registry filtering. */
export const FEEDBACK_TOOLS_MAX = 8;

/** Upper bound on `[MCP] Tool Names` emitted on `[MCP] Tools Listed`; larger
 *  lists are truncated to this many names and flagged `[MCP] Tool Names
 *  Truncated` (the `[MCP] Tool Count` always reflects the true total). */
export const TOOL_NAMES_MAX = 100;

/**
 * camelCase → wire property-name map for the default events: the reserved
 * ctx-derived fields plus the tool-call outcome keys. Every property carries the
 * `[MCP] ` prefix so MCP analytics never collide with same-named properties on
 * other Amplitude events (e.g. a native `session id`).
 */
export const EVENT_PROPERTY_KEYS = {
  // server-scope reserved fields
  sessionId: '[MCP] Session ID',
  clientName: '[MCP] Client Name',
  clientNameSource: '[MCP] Client Name Source',
  clientFamilySource: '[MCP] Client Family Source',
  clientFamily: '[MCP] Client Family',
  clientSurface: '[MCP] Client Surface',
  clientVersion: '[MCP] Client Version',
  clientCapabilities: '[MCP] Client Capabilities',
  /** OAuth `client_id` — a client *registration*, deliberately not folded into
   *  `[MCP] Client Name` (see {@link McpClientInfo.oauthClientId}). */
  oauthClientId: '[MCP] OAuth Client ID',
  oauthScopes: '[MCP] OAuth Scopes',
  oauthResource: '[MCP] OAuth Resource',
  modelName: '[MCP] Model Name',
  modelSource: '[MCP] Model Source',
  userAgent: '[MCP] User Agent',
  serverName: '[MCP] Server Name',
  serverVersion: '[MCP] Server Version',
  transport: '[MCP] Transport',
  anchorType: '[MCP] Anchor Type',
  serverType: '[MCP] Server Type',
  protocolVersion: '[MCP] Protocol Version',
  authType: '[MCP] Auth Type',
  conversationId: '[MCP] Conversation ID',
  runId: '[MCP] Run ID',
  turnId: '[MCP] Turn ID',
  subjectId: '[MCP] Subject ID',
  traceId: '[MCP] Trace ID',
  episodeAnchorType: '[MCP] Episode Anchor Type',
  episodeAnchorConfidence: '[MCP] Episode Anchor Confidence',
  // tool-scope reserved fields
  toolName: '[MCP] Tool Name',
  toolOwner: '[MCP] Tool Owner',
  toolTags: '[MCP] Tool Tags',
  toolCategory: '[MCP] Tool Category',
  rationale: '[MCP] Rationale',
  // tool-call outcome
  /** Rejected-call tool name — unvalidated input, kept off `[MCP] Tool Name`. */
  attemptedToolName: '[MCP] Attempted Tool Name',
  /** Why a `tools/call` was rejected pre-dispatch — the structured, PII-free
   *  companion to `[MCP] Error Message`, which the SDK cannot separate by code. */
  rejectionReason: '[MCP] Rejection Reason',
  isError: '[MCP] Is Error',
  errorMessage: '[MCP] Error Message',
  errorMessageNormalized: '[MCP] Error Message Normalized',
  errorCode: '[MCP] Error Code',
  errorType: '[MCP] Error Type',
  errorFingerprint: '[MCP] Error Fingerprint',
  errorHttpStatus: '[MCP] Error HTTP Status',
  responseHttpStatus: '[MCP] Response HTTP Status',
  responseDuration: '[MCP] Response Duration',
  responseSize: '[MCP] Response Size',
  requestSize: '[MCP] Request Size',
  paramKeys: '[MCP] Param Keys',
  paramCount: '[MCP] Param Count',
  paramShape: '[MCP] Param Shape',
  paramFingerprint: '[MCP] Param Fingerprint',
  // server connection / capability outcome
  toolCount: '[MCP] Tool Count',
  toolNames: '[MCP] Tool Names',
  toolNamesTruncated: '[MCP] Tool Names Truncated',
  sessionDuration: '[MCP] Session Duration',
  elicitationAction: '[MCP] Elicitation Action',
  elicitationMode: '[MCP] Elicitation Mode',
  // opt-in feedback outcome
  feedbackHelpful: '[MCP] Feedback Helpful',
  feedbackReason: '[MCP] Feedback Reason',
  feedbackSolicited: '[MCP] Feedback Solicited',
  feedbackToolNames: '[MCP] Feedback Tool Names',
  feedbackHasComment: '[MCP] Feedback Has Comment',
  feedbackComment: '[MCP] Feedback Comment',
} as const;
