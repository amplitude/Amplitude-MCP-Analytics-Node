const MAX_CAPABILITY_DEPTH = 3;
const CLIENT_CAPABILITY_MAX_LENGTH = 100;
const CLIENT_CAPABILITIES_MAX = 64;

/** @internal */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Flatten a capability declaration, preserving an explicitly empty declaration. @internal */
export function readClientCapabilities(value: unknown): string[] | undefined {
  try {
    if (!isPlainObject(value)) return undefined;
    const names = new Set<string>();
    const walk = (node: Record<string, unknown>, prefix: string, depth: number): void => {
      for (const [key, child] of Object.entries(node)) {
        if (key === 'experimental') continue;
        const object = isPlainObject(child);
        if (child !== true && !object) continue;
        const name = prefix + key;
        if (name.length > CLIENT_CAPABILITY_MAX_LENGTH) continue;
        names.add(name);
        if (object && depth < MAX_CAPABILITY_DEPTH) {
          walk(child, `${name}.`, depth + 1);
        }
      }
    };
    walk(value, '', 1);
    return [...names].sort().slice(0, CLIENT_CAPABILITIES_MAX);
  } catch {
    return undefined;
  }
}
