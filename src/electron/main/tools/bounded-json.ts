export const JSON_LIMITS = Object.freeze({
  depth: 24, nodes: 4096, array: 1024, properties: 256, string: 16384, bytes: 65536,
});

/** Check descriptors before reading values; no getters, toJSON, holes or exotic objects. */
export function boundedJson(input: unknown, optionalUndefined = false): unknown {
  let nodes = 0;
  let bytes = 0;
  const ancestors = new Set<object>();
  const charge = (text: string) => {
    bytes += Buffer.byteLength(text, 'utf8');
    if (bytes > JSON_LIMITS.bytes) throw new Error('INVALID_JSON');
  };
  const visit = (value: unknown, depth: number): unknown => {
    if (++nodes > JSON_LIMITS.nodes || depth > JSON_LIMITS.depth) throw new Error('INVALID_JSON');
    charge(' ');
    if (typeof value === 'string') {
      if (value.length > JSON_LIMITS.string) throw new Error('INVALID_JSON');
      charge(JSON.stringify(value));
      return value;
    }
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'number' && Number.isFinite(value)) { charge(String(value)); return Object.is(value, -0) ? 0 : value; }
    if (!value || typeof value !== 'object' || ancestors.has(value)) throw new Error('INVALID_JSON');
    const array = Array.isArray(value);
    if (!array && Object.getPrototypeOf(value) !== Object.prototype) throw new Error('INVALID_JSON');
    const length = array ? Object.getOwnPropertyDescriptor(value, 'length')?.value : 0;
    if (array && (!Number.isInteger(length) || length < 0
      || length > JSON_LIMITS.array || length + nodes > JSON_LIMITS.nodes)) throw new Error('INVALID_JSON');
    // ownKeys necessarily materializes the full collection, including hidden keys.
    // Budget that collection before descriptor traversal, sorting or cloning.
    const names = Reflect.ownKeys(value);
    if (names.length > (array ? JSON_LIMITS.array + 1 : JSON_LIMITS.properties)) throw new Error('INVALID_JSON');
    const keys: string[] = [];
    for (const key of names) {
      if (typeof key !== 'string' || key.length > JSON_LIMITS.string) throw new Error('INVALID_JSON');
      if (array && key === 'length') continue;
      charge(JSON.stringify(key));
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !('value' in descriptor)) throw new Error('INVALID_JSON');
      if (array && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= length)) throw new Error('INVALID_JSON');
      keys.push(key);
    }
    if (array && keys.length !== length) throw new Error('INVALID_JSON');
    ancestors.add(value);
    const result: Record<string, unknown> = {};
    const items: unknown[] = [];
    for (const key of keys.sort()) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !('value' in descriptor)) throw new Error('INVALID_JSON');
      if (!array && descriptor.value === undefined && optionalUndefined) {
        if (++nodes > JSON_LIMITS.nodes) throw new Error('INVALID_JSON');
        continue;
      }
      const child = visit(descriptor.value, depth + 1);
      if (array) items[Number(key)] = child;
      else Object.defineProperty(result, key, { value: child, enumerable: true });
    }
    ancestors.delete(value);
    return Object.freeze(array ? items : result);
  };
  const result = visit(input, 0);
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > JSON_LIMITS.bytes) throw new Error('INVALID_JSON');
  return result;
}
