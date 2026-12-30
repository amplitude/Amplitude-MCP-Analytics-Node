import { isPromise } from '../utils/common.js';
import { getRequestHandlers, isRecord, readRegisteredTool, readRegisteredToolCallback } from './mcp.js';

const COMBINATORS = ['allOf', 'anyOf', 'oneOf'] as const;

function resolveLocalRef(root: Record<string, unknown>, ref: unknown): unknown {
  if (typeof ref !== 'string' || !ref.startsWith('#')) return undefined;
  let pointer: string;
  try {
    pointer = decodeURIComponent(ref.slice(1));
  } catch {
    return undefined;
  }
  if (pointer === '') return root;
  if (!pointer.startsWith('/')) return undefined;
  let value: unknown = root;
  for (const token of pointer.slice(1).split('/')) {
    if (/~(?![01])/.test(token)) return undefined;
    const key = token.replaceAll('~1', '/').replaceAll('~0', '~');
    if (Array.isArray(value)) {
      if (!/^(0|[1-9]\d*)$/.test(key) || !Object.hasOwn(value, key)) return undefined;
      value = value[Number(key)];
    } else if (isRecord(value) && Object.hasOwn(value, key)) {
      value = value[key];
    } else {
      return undefined;
    }
  }
  return value;
}

/** @internal */
export function matchesSchema(
  root: Record<string, unknown>,
  predicate: (schema: Record<string, unknown>, inUnion: boolean) => boolean,
): boolean {
  const visited = new Set<object>();
  const visitedInUnion = new Set<object>();
  function visit(schema: unknown, inUnion: boolean): boolean {
    if (!isRecord(schema)) return false;
    const seen = inUnion ? visitedInUnion : visited;
    if (seen.has(schema)) return false;
    seen.add(schema);
    if (predicate(schema, inUnion) || visit(resolveLocalRef(root, schema.$ref), inUnion)) return true;
    return COMBINATORS.some((key) => {
      const branches = schema[key];
      return Array.isArray(branches) && branches.some((branch: unknown) =>
        visit(branch, inUnion || key !== 'allOf'));
    });
  }
  return visit(root, false);
}

/** Decorate the wire schema and remove the analytics argument before SDK validation. @internal */
export function createToolParam({
  param,
  description,
  skipAdvertisement,
  skipStripping,
}: {
  param: string;
  description: string;
  skipAdvertisement?: (schema: Record<string, unknown>) => boolean;
  skipStripping?: (schema: Record<string, unknown>) => boolean;
}) {
  const property = { type: 'string', description };
  const enabled = new WeakSet<object>();
  const reported = new WeakMap<object, { handler: object; value: string }>();
  const installed = new WeakSet<object>();

  function hasDeclaredParam(schema: Record<string, unknown>): boolean {
    return matchesSchema(schema, (node) =>
      isRecord(node.properties) && Object.hasOwn(node.properties, param));
  }

  function readHandler(server: object, name: string): object | undefined {
    const tool = readRegisteredTool(server, name);
    if (tool == null) return undefined;
    const callback = readRegisteredToolCallback(tool);
    if (callback == null || !enabled.has(callback)) return undefined;

    // An application argument of the same name always belongs to the application.
    if (tool.inputSchema == null) return callback;
    if ('toolInputSchemaJson' in server && typeof server.toolInputSchemaJson === 'function') {
      const schema: unknown = server.toolInputSchemaJson(name);
      return isRecord(schema) && !hasDeclaredParam(schema) && !skipStripping?.(schema) ? callback : undefined;
    }

    if (!isRecord(tool.inputSchema)) return undefined;
    const shape = tool.inputSchema.shape;
    return isRecord(shape) && !Object.hasOwn(shape, param) ? callback : undefined;
  }

  function advertise(result: unknown, server: object): unknown {
    if (!isRecord(result) || !Array.isArray(result.tools)) return result;
    return {
      ...result,
      tools: result.tools.map((tool: unknown) => {
        if (!isRecord(tool) || typeof tool.name !== 'string' || !isRecord(tool.inputSchema) ||
          readHandler(server, tool.name) == null || hasDeclaredParam(tool.inputSchema) ||
          skipAdvertisement?.(tool.inputSchema)) return tool;
        const schema = tool.inputSchema;
        return {
          ...tool,
          inputSchema: {
            ...schema,
            properties: { ...(isRecord(schema.properties) ? schema.properties : {}), [param]: property },
          },
        };
      }),
    };
  }

  return {
    enable(handler: object): void {
      enabled.add(handler);
    },
    read(extra: unknown, handler: object): string | undefined {
      const capture = isRecord(extra) ? reported.get(extra) : undefined;
      return capture?.handler === handler ? capture.value : undefined;
    },
    install(server: object, lowLevelServer: object): void {
      const handlers = getRequestHandlers(lowLevelServer);
      if (handlers == null || installed.has(handlers)) return;
      const list = handlers.get('tools/list');
      const call = handlers.get('tools/call');
      if (list == null || call == null) return;
      installed.add(handlers);

      handlers.set('tools/list', (request, extra) => {
        const result = list(request, extra);
        return isPromise(result) ? result.then((value) => advertise(value, server)) : advertise(result, server);
      });

      handlers.set('tools/call', (request, extra) => {
        if (!isRecord(request) || !isRecord(request.params)) return call(request, extra);
        const { name, arguments: args } = request.params;
        if (typeof name !== 'string' || !isRecord(args) || !Object.hasOwn(args, param)) return call(request, extra);
        const handler = readHandler(server, name);
        if (handler == null) return call(request, extra);
        const { [param]: value, ...toolArgs } = args;
        if (isRecord(extra) && typeof value === 'string') reported.set(extra, { handler, value });
        return call({ ...request, params: { ...request.params, arguments: toolArgs } }, extra);
      });
    },
  };
}
