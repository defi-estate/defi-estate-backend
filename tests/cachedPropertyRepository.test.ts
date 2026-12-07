import { describe, expect, it } from 'bun:test';
import { CachedPropertyRepository } from '../src/repositories/CachedPropertyRepository';
import { InMemoryPropertyRepository } from '../src/repositories/PropertyRepository';
import { InMemoryCacheService } from '../src/services/CacheService';
import { createPropertySchema, propertyQuerySchema } from '../src/shared';
import { propertyPayload } from './helpers';

function setup() {
  let now = 0;
  const inner = new InMemoryPropertyRepository();
  let listCalls = 0;
  const originalList = inner.list.bind(inner);
  inner.list = async (query) => {
    listCalls += 1;
    return originalList(query);
  };
  const cache = new InMemoryCacheService(() => now);
  const repo = new CachedPropertyRepository(inner, cache);
  return {
    repo,
    listCalls: () => listCalls,
    advance: (ms: number) => (now += ms),
  };
}

const input = createPropertySchema.parse(propertyPayload);
const query = propertyQuerySchema.parse({});

describe('CachedPropertyRepository', () => {
  it('serves repeated list queries from cache', async () => {
    const { repo, listCalls } = setup();
    await repo.list(query);
    await repo.list(query);
    expect(listCalls()).toBe(1);
  });

  it('caches different queries separately', async () => {
    const { repo, listCalls } = setup();
    await repo.list(query);
    await repo.list(propertyQuerySchema.parse({ city: 'Lagos' }));
    expect(listCalls()).toBe(2);
  });

  it('invalidates on write so new properties appear immediately', async () => {
    const { repo } = setup();
    expect((await repo.list(query)).total).toBe(0);
    await repo.create(input);
    expect((await repo.list(query)).total).toBe(1);
  });

  it('expires entries after the TTL', async () => {
    const { repo, listCalls, advance } = setup();
    await repo.list(query);
    advance(61_000);
    await repo.list(query);
    expect(listCalls()).toBe(2);
  });
});
