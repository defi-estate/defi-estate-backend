import { Elysia, t } from 'elysia';
import { fileTypeFromBuffer } from 'file-type';
import {
  apiErrorSchema,
  apiSuccessSchema,
  createPropertySchema,
  mintSchema,
  paginatedPropertiesResponseSchema,
  propertyQuerySchema,
  propertyResponseSchema,
  updatePropertySchema,
  whitelistSchema,
  type ApiSuccess,
  type ContractTransaction,
  type HolderBalance,
  type Paginated,
  type Property,
  type PropertyImage,
  type TransactionKind,
} from '../shared';
import { HttpError } from '../lib/errors';
import { authPlugin, bearerSecurity, requireRole } from '../middleware/auth';
import type { AuthService } from '../services/AuthService';
import type { AuditService } from '../services/AuditService';
import type { ContractGateway, InvocationResult } from '../services/StellarService';
import type { StorageService } from '../services/StorageService';
import type { PropertyRepository } from '../repositories/PropertyRepository';
import type { KycRepository } from '../repositories/KycRepository';
import type { TransactionRepository } from '../repositories/TransactionRepository';
import type { HolderBalanceRepository } from '../repositories/HolderBalanceRepository';

const ok = <T>(data: T): ApiSuccess<T> => ({ success: true, data });

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const imageSchema = t.Object({
  id: t.String(),
  propertyId: t.String(),
  url: t.String(),
  storageKey: t.String(),
  contentType: t.String(),
  sizeBytes: t.Number(),
  createdAt: t.String(),
});

const propertyWithImagesSchema = t.Composite([
  propertyResponseSchema,
  t.Object({ images: t.Array(imageSchema) }),
]);

const transactionSchema = t.Object({
  id: t.String(),
  propertyId: t.String(),
  kind: t.UnionEnum(['whitelist', 'mint', 'distribute']),
  walletAddress: t.Union([t.String(), t.Null()]),
  txHash: t.Union([t.String(), t.Null()]),
  status: t.UnionEnum(['pending', 'submitted', 'confirmed', 'failed']),
  error: t.Union([t.String(), t.Null()]),
  createdAt: t.String(),
  updatedAt: t.String(),
});

const holderSchema = t.Object({
  propertyId: t.String(),
  holder: t.String(),
  balance: t.String(),
  updatedAt: t.String(),
});

const idParams = t.Object({ id: t.String({ format: 'uuid' }) });

const operatorErrors = {
  400: apiErrorSchema,
  401: apiErrorSchema,
  403: apiErrorSchema,
  404: apiErrorSchema,
};

export interface PropertyRouteDeps {
  auth: AuthService;
  properties: PropertyRepository;
  kyc?: KycRepository;
  transactions?: TransactionRepository;
  holders?: HolderBalanceRepository;
  contracts?: ContractGateway;
  storage?: StorageService;
  audit?: AuditService;
}

function unavailable(feature: string): never {
  throw new HttpError(503, 'FEATURE_UNAVAILABLE', `${feature} is not configured on this server`);
}

export function propertyRoutes(deps: PropertyRouteDeps) {
  const { auth, properties, audit } = deps;

  const load = async (id: string): Promise<Property> => {
    const property = await properties.get(id);
    if (!property) throw new HttpError(404, 'PROPERTY_NOT_FOUND', 'Property not found');
    return property;
  };

  const loadTokenized = async (id: string): Promise<Property & { tokenContractId: string }> => {
    const property = await load(id);
    if (property.status !== 'tokenized' || !property.tokenContractId) {
      throw new HttpError(409, 'PROPERTY_NOT_TOKENIZED', 'Property has no token contract');
    }
    return property as Property & { tokenContractId: string };
  };

  const assertKycApproved = async (walletAddress: string) => {
    const kyc = deps.kyc ?? unavailable('KYC');
    const latest = await kyc.latestForUser(walletAddress);
    if (latest?.status !== 'approved') {
      throw new HttpError(403, 'KYC_NOT_APPROVED', 'Investor KYC is not approved');
    }
  };

  /** Records the call as pending, runs it, then stores the outcome either way. */
  const recordContractCall = async (
    propertyId: string,
    kind: TransactionKind,
    walletAddress: string,
    call: (contracts: ContractGateway) => Promise<InvocationResult>,
  ): Promise<ContractTransaction> => {
    const contracts = deps.contracts ?? unavailable('Stellar contract calls');
    const transactions = deps.transactions ?? unavailable('Transaction storage');
    const pending = await transactions.create({ propertyId, kind, walletAddress });
    try {
      const { txHash } = await call(contracts);
      return await transactions.complete(pending.id, { status: 'confirmed', txHash });
    } catch (error) {
      const details =
        error instanceof HttpError ? (error.details as { txHash?: string }) : undefined;
      await transactions.complete(pending.id, {
        status: 'failed',
        txHash: details?.txHash ?? null,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  };

  return new Elysia({ prefix: '/properties', detail: { tags: ['Properties'] } })
    .use(authPlugin(auth))
    .get(
      '/',
      async ({ query }): Promise<ApiSuccess<Paginated<Property>>> =>
        ok(await properties.list(propertyQuerySchema.parse(query))),
      {
        detail: { summary: 'List properties' },
        response: { 200: apiSuccessSchema(paginatedPropertiesResponseSchema), 400: apiErrorSchema },
      },
    )
    .get(
      '/:id',
      async ({ params }): Promise<ApiSuccess<Property & { images: PropertyImage[] }>> => {
        const property = await load(params.id);
        return ok({ ...property, images: await properties.listImages(property.id) });
      },
      {
        params: idParams,
        detail: { summary: 'Get a property with its images' },
        response: {
          200: apiSuccessSchema(propertyWithImagesSchema),
          400: apiErrorSchema,
          404: apiErrorSchema,
        },
      },
    )
    .post(
      '/',
      async ({ body, set, user }): Promise<ApiSuccess<Property>> => {
        const operator = requireRole(user, 'operator');
        const property = await properties.create(createPropertySchema.parse(body));
        await audit?.log({
          actor: operator.publicKey,
          action: 'property.create',
          entityType: 'property',
          entityId: property.id,
          after: property,
        });
        set.status = 201;
        return ok(property);
      },
      {
        detail: { summary: 'Create a draft property (operator)', security: bearerSecurity },
        response: { 201: apiSuccessSchema(propertyResponseSchema), ...operatorErrors },
      },
    )
    .patch(
      '/:id',
      async ({ params, body, user }): Promise<ApiSuccess<Property>> => {
        const operator = requireRole(user, 'operator');
        const input = updatePropertySchema.parse(body);
        const before = await load(params.id);
        // The repository enforces allowed status transitions.
        const property = (await properties.update(params.id, input)) ?? (await load(params.id));
        await audit?.log({
          actor: operator.publicKey,
          action: 'property.update',
          entityType: 'property',
          entityId: property.id,
          before,
          after: property,
        });
        return ok(property);
      },
      {
        params: idParams,
        detail: { summary: 'Update a property (operator)', security: bearerSecurity },
        response: {
          200: apiSuccessSchema(propertyResponseSchema),
          409: apiErrorSchema,
          ...operatorErrors,
        },
      },
    )
    .post(
      '/:id/whitelist',
      async ({ params, body, set, user }): Promise<ApiSuccess<ContractTransaction>> => {
        const operator = requireRole(user, 'operator');
        const { walletAddress } = whitelistSchema.parse(body);
        const property = await loadTokenized(params.id);
        await assertKycApproved(walletAddress);
        const record = await recordContractCall(property.id, 'whitelist', walletAddress, (c) =>
          c.setWhitelisted(property.tokenContractId, walletAddress, true),
        );
        await audit?.log({
          actor: operator.publicKey,
          action: 'property.whitelist',
          entityType: 'property',
          entityId: property.id,
          after: record,
        });
        set.status = 201;
        return ok(record);
      },
      {
        params: idParams,
        detail: {
          summary: 'Whitelist a KYC-approved wallet on the property token (operator)',
          security: bearerSecurity,
        },
        response: {
          201: apiSuccessSchema(transactionSchema),
          409: apiErrorSchema,
          502: apiErrorSchema,
          503: apiErrorSchema,
          ...operatorErrors,
        },
      },
    )
    .post(
      '/:id/mint',
      async ({ params, body, set, user }): Promise<ApiSuccess<ContractTransaction>> => {
        const operator = requireRole(user, 'operator');
        const { walletAddress, amount } = mintSchema.parse(body);
        const property = await loadTokenized(params.id);
        await assertKycApproved(walletAddress);
        const record = await recordContractCall(property.id, 'mint', walletAddress, (c) =>
          c.mint(property.tokenContractId, walletAddress, BigInt(amount)),
        );
        await audit?.log({
          actor: operator.publicKey,
          action: 'property.mint',
          entityType: 'property',
          entityId: property.id,
          after: { ...record, amount },
        });
        set.status = 201;
        return ok(record);
      },
      {
        params: idParams,
        detail: {
          summary: 'Mint property shares to a KYC-approved wallet (operator)',
          security: bearerSecurity,
        },
        response: {
          201: apiSuccessSchema(transactionSchema),
          409: apiErrorSchema,
          502: apiErrorSchema,
          503: apiErrorSchema,
          ...operatorErrors,
        },
      },
    )
    .get(
      '/:id/holders',
      async ({ params, user }): Promise<ApiSuccess<HolderBalance[]>> => {
        requireRole(user, 'operator');
        const holders = deps.holders ?? unavailable('Holder balances');
        const property = await load(params.id);
        return ok(await holders.listByProperty(property.id));
      },
      {
        params: idParams,
        detail: { summary: 'List token holders (operator)', security: bearerSecurity },
        response: {
          200: apiSuccessSchema(t.Array(holderSchema)),
          503: apiErrorSchema,
          ...operatorErrors,
        },
      },
    )
    .post(
      '/:id/images',
      async ({ params, body, set, user }): Promise<ApiSuccess<PropertyImage>> => {
        requireRole(user, 'operator');
        const storage = deps.storage ?? unavailable('Image storage');
        const property = await load(params.id);

        const bytes = new Uint8Array(await body.file.arrayBuffer());
        if (bytes.byteLength === 0) {
          throw new HttpError(400, 'VALIDATION_ERROR', 'Uploaded file is empty');
        }
        if (bytes.byteLength > MAX_IMAGE_BYTES) {
          throw new HttpError(413, 'FILE_TOO_LARGE', 'Uploaded file exceeds the 5 MB limit');
        }
        // Trust the file's magic bytes, not the client-supplied content type.
        const detected = await fileTypeFromBuffer(bytes);
        const extension = detected && IMAGE_EXTENSIONS[detected.mime];
        if (!detected || !extension) {
          throw new HttpError(
            415,
            'UNSUPPORTED_MEDIA_TYPE',
            'Only JPEG, PNG and WebP images are allowed',
          );
        }

        const storageKey = `properties/${property.id}/${crypto.randomUUID()}.${extension}`;
        const { url } = await storage.upload({
          key: storageKey,
          body: bytes,
          contentType: detected.mime,
        });
        const image = await properties.addImage(property.id, {
          storageKey,
          url,
          contentType: detected.mime,
          sizeBytes: bytes.byteLength,
        });
        set.status = 201;
        return ok(image);
      },
      {
        params: idParams,
        body: t.Object({ file: t.File() }),
        detail: { summary: 'Upload a property image (operator)', security: bearerSecurity },
        response: {
          201: apiSuccessSchema(imageSchema),
          413: apiErrorSchema,
          415: apiErrorSchema,
          503: apiErrorSchema,
          ...operatorErrors,
        },
      },
    );
}
