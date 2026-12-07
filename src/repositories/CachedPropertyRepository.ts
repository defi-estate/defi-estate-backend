import type {
  CreatePropertyInput,
  Paginated,
  Property,
  PropertyImage,
  PropertyQueryInput,
  UpdatePropertyInput,
} from '../shared';
import type { CacheService } from '../services/CacheService';
import type { AddPropertyImageInput, PropertyRepository } from './PropertyRepository';

const CACHE_PREFIX = 'properties:';
const CACHE_TTL_SECONDS = 60;

/** Stable key for a list query: same filters in any order map to the same key. */
function listKey(query: PropertyQueryInput): string {
  const parts = Object.entries(query)
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${String(value)}`);
  return `${CACHE_PREFIX}list:${parts.join('&')}`;
}

/**
 * Read-through cache in front of another repository. Any write clears every
 * cached property entry, since a single change can move items between pages.
 */
export class CachedPropertyRepository implements PropertyRepository {
  constructor(
    private readonly repository: PropertyRepository,
    private readonly cache: CacheService,
  ) {}

  async list(query: PropertyQueryInput): Promise<Paginated<Property>> {
    const key = listKey(query);
    const cached = await this.cache.get<Paginated<Property>>(key);
    if (cached !== null) return cached;

    const page = await this.repository.list(query);
    await this.cache.set(key, page, CACHE_TTL_SECONDS);
    return page;
  }

  async get(id: string): Promise<Property | null> {
    const key = `${CACHE_PREFIX}item:${id}`;
    const cached = await this.cache.get<Property>(key);
    if (cached !== null) return cached;

    const property = await this.repository.get(id);
    if (property !== null) {
      await this.cache.set(key, property, CACHE_TTL_SECONDS);
    }
    return property;
  }

  async create(input: CreatePropertyInput): Promise<Property> {
    const property = await this.repository.create(input);
    await this.cache.deleteByPrefix(CACHE_PREFIX);
    return property;
  }

  async update(id: string, input: UpdatePropertyInput): Promise<Property | null> {
    const property = await this.repository.update(id, input);
    await this.cache.deleteByPrefix(CACHE_PREFIX);
    return property;
  }

  async addImage(propertyId: string, input: AddPropertyImageInput): Promise<PropertyImage> {
    const image = await this.repository.addImage(propertyId, input);
    await this.cache.deleteByPrefix(CACHE_PREFIX);
    return image;
  }

  listImages(propertyId: string): Promise<PropertyImage[]> {
    return this.repository.listImages(propertyId);
  }
}
