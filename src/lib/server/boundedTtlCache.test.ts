import { describe, expect, test } from 'vitest';
import { BoundedTtlCache } from './boundedTtlCache';

function cacheWithClock(opts: { max: number; ttlMs: number }) {
  let t = 0;
  const cache = new BoundedTtlCache<string>({ ...opts, now: () => t });
  return { cache, advance: (ms: number) => (t += ms) };
}

describe('BoundedTtlCache', () => {
  test('returns a stored value', () => {
    const { cache } = cacheWithClock({ max: 10, ttlMs: 1000 });
    cache.set('a', 'A');
    expect(cache.get('a')).toEqual({ value: 'A' });
    expect(cache.get('missing')).toBeUndefined();
  });

  test('distinguishes a cached undefined from a miss', () => {
    const cache = new BoundedTtlCache<string | undefined>({ max: 10, ttlMs: 1000 });
    cache.set('a', undefined);
    expect(cache.get('a')).toEqual({ value: undefined });
  });

  test('expires entries and deletes them on read', () => {
    const { cache, advance } = cacheWithClock({ max: 10, ttlMs: 1000 });
    cache.set('a', 'A');
    advance(999);
    expect(cache.get('a')?.value).toBe('A');
    advance(1);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  test('setting again restarts the expiry', () => {
    const { cache, advance } = cacheWithClock({ max: 10, ttlMs: 1000 });
    cache.set('a', 'A');
    advance(800);
    cache.set('a', 'A2');
    advance(800);
    expect(cache.get('a')?.value).toBe('A2');
  });

  test('never holds more than max entries', () => {
    const { cache } = cacheWithClock({ max: 3, ttlMs: 1000 });
    for (let i = 0; i < 100; i++) cache.set(`k${i}`, `v${i}`);
    expect(cache.size).toBe(3);
    expect(cache.get('k99')?.value).toBe('v99');
    expect(cache.get('k96')).toBeUndefined();
  });

  test('evicts the least recently used entry', () => {
    const { cache } = cacheWithClock({ max: 2, ttlMs: 1000 });
    cache.set('a', 'A');
    cache.set('b', 'B');
    cache.get('a'); // a is now more recent than b
    cache.set('c', 'C');
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')?.value).toBe('A');
    expect(cache.get('c')?.value).toBe('C');
  });

  test('delete removes an entry', () => {
    const { cache } = cacheWithClock({ max: 2, ttlMs: 1000 });
    cache.set('a', 'A');
    cache.delete('a');
    expect(cache.get('a')).toBeUndefined();
  });
});
