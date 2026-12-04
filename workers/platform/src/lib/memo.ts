// Shared helpers: remember async results per isolate, bounded (oldest dropped first).
// For pure derivations like PDAs, which cost a SHA-256 plus an off-curve check each.
export function memoAsync<K, V>(max: number, fn: (key: K) => Promise<V>): (key: K) => Promise<V> {
  const cache = new Map<K, Promise<V>>();
  return (key) => {
    let v = cache.get(key);
    if (!v) {
      if (cache.size >= max) cache.delete(cache.keys().next().value as K);
      v = fn(key);
      cache.set(key, v);
      v.catch(() => cache.delete(key));
    }
    return v;
  };
}
