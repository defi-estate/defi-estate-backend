import { describe, expect, it } from 'bun:test';
import { buildTestApp, propertyPayload, TOKEN_CONTRACT } from './helpers';

const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
]);

describe('GET /properties', () => {
  it('returns an empty page envelope', async () => {
    const { call } = buildTestApp();
    const res = await call('GET', '/properties');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      data: { items: [], page: 1, pageSize: 20, total: 0, totalPages: 0 },
    });
  });

  it('filters by city case-insensitively and by minimum yield', async () => {
    const { call, signIn } = buildTestApp();
    const { token } = await signIn('operator');
    await call('POST', '/properties', propertyPayload, token);
    await call(
      'POST',
      '/properties',
      {
        ...propertyPayload,
        name: 'Nairobi Offices',
        type: 'commercial',
        location: { address: '4 Waiyaki Way', city: 'Nairobi', country: 'KE' },
        expectedYieldBps: 900,
      },
      token,
    );

    const lagos = await call('GET', '/properties?city=lagos');
    expect(lagos.body.data.items.map((p: { name: string }) => p.name)).toEqual([
      'Lekki Garden Apartments',
    ]);

    const highYield = await call('GET', '/properties?minYield=800');
    expect(highYield.body.data.total).toBe(1);
    expect(highYield.body.data.items[0].name).toBe('Nairobi Offices');
  });

  it('paginates and reports totalPages', async () => {
    const { call, signIn } = buildTestApp();
    const { token } = await signIn('operator');
    for (let i = 0; i < 3; i += 1) {
      await call('POST', '/properties', { ...propertyPayload, name: `Property ${i}` }, token);
    }
    const res = await call('GET', '/properties?page=2&pageSize=2');
    expect(res.body.data).toMatchObject({ page: 2, pageSize: 2, total: 3, totalPages: 2 });
    expect(res.body.data.items).toHaveLength(1);
  });

  it('rejects an invalid query with the error envelope', async () => {
    const { call } = buildTestApp();
    const res = await call('GET', '/properties?pageSize=1000');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('POST /properties', () => {
  it('requires authentication', async () => {
    const { call } = buildTestApp();
    const res = await call('POST', '/properties', propertyPayload);
    expect(res.status).toBe(401);
  });

  it('forbids investors', async () => {
    const { call, signIn } = buildTestApp();
    const { token } = await signIn('investor');
    expect((await call('POST', '/properties', propertyPayload, token)).status).toBe(403);
  });

  it('creates a draft with a computed share price and audits it', async () => {
    const { call, signIn, audit } = buildTestApp();
    const { token, keypair } = await signIn('operator');
    const res = await call('POST', '/properties', propertyPayload, token);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ status: 'draft', sharePriceUsdCents: 5000 });

    const log = await audit.list({ page: 1, pageSize: 10 });
    expect(log.items[0]).toMatchObject({ action: 'property.create', actor: keypair.publicKey() });
  });

  it('rejects an invalid body', async () => {
    const { call, signIn } = buildTestApp();
    const { token } = await signIn('operator');
    const res = await call('POST', '/properties', { ...propertyPayload, totalShares: 0 }, token);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('GET /properties/:id', () => {
  it('returns 404 in the envelope for an unknown id', async () => {
    const { call } = buildTestApp();
    const res = await call('GET', `/properties/${crypto.randomUUID()}`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      success: false,
      error: { code: 'PROPERTY_NOT_FOUND', message: 'Property not found' },
    });
  });

  it('rejects a malformed id', async () => {
    const { call } = buildTestApp();
    expect((await call('GET', '/properties/not-a-uuid')).status).toBe(400);
  });
});

describe('PATCH /properties/:id status lifecycle', () => {
  it('walks draft -> pending_review -> tokenized -> archived', async () => {
    const { call, signIn } = buildTestApp();
    const { token } = await signIn('operator');
    const id = (await call('POST', '/properties', propertyPayload, token)).body.data.id;

    const review = await call('PATCH', `/properties/${id}`, { status: 'pending_review' }, token);
    expect(review.body.data.status).toBe('pending_review');

    const tokenized = await call(
      'PATCH',
      `/properties/${id}`,
      { status: 'tokenized', tokenContractId: TOKEN_CONTRACT },
      token,
    );
    expect(tokenized.body.data).toMatchObject({
      status: 'tokenized',
      tokenContractId: TOKEN_CONTRACT,
    });

    const archived = await call('PATCH', `/properties/${id}`, { status: 'archived' }, token);
    expect(archived.body.data.status).toBe('archived');
  });

  it('rejects skipping review', async () => {
    const { call, signIn } = buildTestApp();
    const { token } = await signIn('operator');
    const id = (await call('POST', '/properties', propertyPayload, token)).body.data.id;
    const res = await call(
      'PATCH',
      `/properties/${id}`,
      { status: 'tokenized', tokenContractId: TOKEN_CONTRACT },
      token,
    );
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVALID_STATUS_TRANSITION');
  });

  it('requires a token contract to tokenize', async () => {
    const { call, signIn } = buildTestApp();
    const { token } = await signIn('operator');
    const id = (await call('POST', '/properties', propertyPayload, token)).body.data.id;
    await call('PATCH', `/properties/${id}`, { status: 'pending_review' }, token);
    const res = await call('PATCH', `/properties/${id}`, { status: 'tokenized' }, token);
    expect(res.status).toBe(409);
  });

  it('recomputes the share price when the valuation changes', async () => {
    const { call, signIn } = buildTestApp();
    const { token } = await signIn('operator');
    const id = (await call('POST', '/properties', propertyPayload, token)).body.data.id;
    const res = await call('PATCH', `/properties/${id}`, { valuationUsdCents: 60_000_000 }, token);
    expect(res.body.data.sharePriceUsdCents).toBe(6000);
  });
});

describe('POST /properties/:id/images', () => {
  async function upload(bytes: Uint8Array, filename: string, type: string) {
    const ctx = buildTestApp();
    const { token } = await ctx.signIn('operator');
    const id = (await ctx.call('POST', '/properties', propertyPayload, token)).body.data.id;
    const form = new FormData();
    form.append('file', new File([bytes], filename, { type }));
    const res = await ctx.app.handle(
      new Request(`http://localhost/properties/${id}/images`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        body: form,
      }),
    );
    return {
      ctx,
      id,
      res, // eslint-disable-next-line @typescript-eslint/no-explicit-any
      body: (await res.json()) as any,
    };
  }

  it('stores a PNG detected by its magic bytes and lists it on the property', async () => {
    const { ctx, id, res, body } = await upload(PNG, 'photo.png', 'image/png');
    expect(res.status).toBe(201);
    expect(body.data).toMatchObject({ propertyId: id, contentType: 'image/png', sizeBytes: 32 });
    expect(ctx.storage.objects.size).toBe(1);

    const detail = await ctx.call('GET', `/properties/${id}`);
    expect(detail.body.data.images).toHaveLength(1);
  });

  it('rejects a non-image even when it claims to be one', async () => {
    const { res, body, ctx } = await upload(
      new TextEncoder().encode('#!/bin/sh\necho hi'),
      'x.png',
      'image/png',
    );
    expect(res.status).toBe(415);
    expect(body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
    expect(ctx.storage.objects.size).toBe(0);
  });
});
