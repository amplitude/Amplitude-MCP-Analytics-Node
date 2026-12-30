import { performance } from 'node:perf_hooks';
import { isPromise } from '../utils/common.js';

type ElicitationAction = 'accept' | 'decline' | 'cancel';
type ElicitationMode = 'form' | 'url';

/** @internal */
export type ElicitationOutcome = { mode?: ElicitationMode; durationMs: number } & (
  | { isError: false; action?: ElicitationAction }
  | { isError: true; error: unknown }
);

/** Observe the outgoing wire request, including those sent by the SDK's elicitInput helper. @internal */
export function installElicitationHook(
  server: object,
  onComplete: (outcome: ElicitationOutcome) => void,
): void {
  const target = server as { request?: (request: unknown, ...args: unknown[]) => unknown };
  const original = target.request;
  if (typeof original !== 'function') return;

  target.request = function (request, ...args) {
    const candidate = request as { method?: unknown; params?: { mode?: unknown } } | undefined;
    let method: unknown;
    try {
      method = candidate?.method;
    } catch {
      // Let the SDK handle an unreadable request.
    }
    if (method !== 'elicitation/create') return original.call(this, request, ...args);

    let mode: ElicitationMode | undefined;
    try {
      const value = candidate?.params?.mode;
      if (value === 'form' || value === 'url') mode = value;
    } catch {
      // A shape probe must not change the request's behavior.
    }

    const start = performance.now();
    const report = (outcome: ElicitationOutcome): void => {
      try {
        onComplete(outcome);
      } catch {
        // Telemetry is best-effort.
      }
    };
    const success = (result: unknown): unknown => {
      const durationMs = performance.now() - start;
      let action: ElicitationAction | undefined;
      try {
        const value = (result as { action?: unknown } | undefined)?.action;
        if (value === 'accept' || value === 'decline' || value === 'cancel') action = value;
      } catch {
        // Malformed metadata is omitted.
      }
      report({ isError: false, mode, durationMs, action });
      return result;
    };
    const failure = (error: unknown): never => {
      report({ isError: true, mode, durationMs: performance.now() - start, error });
      throw error;
    };
    let result: unknown;
    try {
      result = original.call(this, request, ...args);
    } catch (error) {
      return failure(error);
    }
    return isPromise(result) ? result.then(success, failure) : success(result);
  };
}
