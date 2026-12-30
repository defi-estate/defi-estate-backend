# defi-estate-backend

[![Backend CI](https://github.com/defi-estate/defi-estate-backend/actions/workflows/ci.yml/badge.svg)](https://github.com/defi-estate/defi-estate-backend/actions/workflows/ci.yml)

REST API for [defi-estate](https://github.com/defi-estate), a real estate tokenization and rental yield platform on Stellar. Built with [Elysia](https://elysiajs.com) on [Bun](https://bun.sh) and [Drizzle ORM](https://orm.drizzle.team) on PostgreSQL.

The API lists properties, verifies investors (KYC), and holds the Stellar admin key that signs the operator-only contract calls: whitelisting investors, minting property shares and distributing rental yield. Investors sign everything else (transfers, claims) with their own wallet.

- [Features](#features)
- [Quick start](#quick-start)
- [Authentication](#authentication)
- [Using the API](#using-the-api)
- [Endpoints](#endpoints)
- [Errors](#errors)
- [Configuration](#configuration)
- [Development](#development)
- [Running with Docker](#running-with-docker)
- [Project layout](#project-layout)
- [Known limitations](#known-limitations)
- [Contributing](#contributing)

## Related repositories

- [defi-estate-frontend](https://github.com/defi-estate/defi-estate-frontend): Next.js webapp that consumes this API
- [defi-estate-contract](https://github.com/defi-estate/defi-estate-contract): Soroban contracts (`property-token`, `yield-distributor`) this API administers

## Features

- **Wallet sign-in.** No passwords: a Stellar keypair signs a one-time nonce and receives a JWT.
- **Property listings.** Filtering, sorting and pagination, a `draft → pending_review → tokenized → archived` lifecycle, and image uploads to S3-compatible storage.
- **KYC review.** Investors submit and operators approve or reject. Only approved wallets can be whitelisted or minted to.
- **Admin-signed contract calls.** `set_whitelisted`, `mint` and `distribute` are simulated, signed, submitted and confirmed on Soroban. Every call is recorded with its outcome.
- **Rental yield distribution.** Pro rata to token holders, in batches. Only one distribution is allowed per property and month.
- **Event indexer.** Follows token `mint` / `transfer` / `burn` events to keep holder balances current.
- **Email notifications.** KYC decisions and new yield go through an outbox with retries.
- **Audit log.** Records every operator action with before/after snapshots.
- **Production basics.** Consistent response envelope, per-IP rate limiting, `Idempotency-Key` support, structured request logs with request IDs, liveness/readiness probes, and Swagger docs at `/docs`.

## Quick start

Requirements: [Bun](https://bun.sh) 1.3+ and Docker (for Postgres and Redis).

```bash
bun install
bun run db:up          # start Postgres + Redis (docker-compose.dev.yml)
cp .env.example .env   # then set JWT_SECRET, see below
bun run db:migrate     # apply the migrations in drizzle/
bun run db:seed        # load demo properties (safe to run twice)
bun run dev            # http://localhost:3001, Swagger UI at /docs
```

In `.env`, set at least:

- `JWT_SECRET`: 32+ random characters, e.g. `bun -e "console.log(crypto.randomUUID() + crypto.randomUUID())"`
- `OPERATOR_PUBLIC_KEY`: your wallet's public key (`G...`), so you can sign in as an operator

**Frontend-only work?** Leave `DATABASE_URL` empty: the API then runs on in-memory repositories with no Docker needed (data is lost on restart).

Contract calls, image uploads and emails each switch on only when their settings are present. Until then the API still boots, and those routes answer `503 FEATURE_UNAVAILABLE`. See [Configuration](#configuration).

## Authentication

Sign-in proves control of a Stellar account:

1. `POST /auth/challenge` with `{ "publicKey": "G..." }` returns a single-use `nonce`, valid for 5 minutes.
2. The wallet signs the UTF-8 bytes of the nonce with its secret key (ed25519).
3. `POST /auth/verify` with `{ publicKey, nonce, signature }` (signature base64-encoded) returns a JWT.

Send the token as `Authorization: Bearer <token>`. A new account is registered as an `investor` on first sign-in. Accounts listed in `OPERATOR_PUBLIC_KEY` are promoted to `operator` on boot. Roles are read from the database on every request, so a role change applies immediately, without a new token.

Example client, e.g. for scripts and local testing (`STELLAR_SECRET=S... bun run sign-in.ts`):

```ts
import { Keypair } from '@stellar/stellar-sdk';

const API = process.env.API_URL ?? 'http://localhost:3001';
const keypair = Keypair.fromSecret(process.env.STELLAR_SECRET!);

const post = (path: string, body: unknown) =>
  fetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).then((r) => r.json());

const { data: challenge } = await post('/auth/challenge', { publicKey: keypair.publicKey() });
const signature = keypair.sign(Buffer.from(challenge.nonce, 'utf8')).toString('base64');
const { data: session } = await post('/auth/verify', {
  publicKey: keypair.publicKey(),
  nonce: challenge.nonce,
  signature,
});
console.log(session.token);
```

In the browser, have the wallet (e.g. Freighter) sign the nonce the same way.

## Using the API

Every response uses the `ApiResponse<T>` envelope from `src/shared/types/api.ts`:

```jsonc
{ "success": true, "data": { ... } }
{ "success": false, "error": { "code": "PROPERTY_NOT_FOUND", "message": "Property not found" } }
```

Create a property (operator):

```bash
curl -X POST http://localhost:3001/properties \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -H 'idempotency-key: lekki-garden-1' \
  -d '{
    "name": "Lekki Garden Apartments",
    "type": "residential",
    "location": { "address": "12 Admiralty Way", "city": "Lagos", "country": "NG" },
    "valuationUsdCents": 50000000,
    "totalShares": 10000,
    "expectedYieldBps": 750
  }'
```

The response is `201` with the new `draft` property; the share price is computed (`sharePriceUsdCents: 5000`).

List properties (anyone):

```bash
curl 'http://localhost:3001/properties?city=lagos&minYield=500&sort=yield_desc&page=1&pageSize=20'
```

```json
{
  "success": true,
  "data": { "items": [ ... ], "page": 1, "pageSize": 20, "total": 1, "totalPages": 1 }
}
```

Conventions:

- **Money** is integer USD cents (`valuationUsdCents`), and **yield** is basis points (`750` = 7.50%).
- **Token amounts** (mint, distribution) are positive integer strings in the token's smallest unit, up to the i128 maximum. They are sent as strings so they never lose precision in JSON.
- **Countries** are ISO 3166-1 alpha-2 codes (`NG`, `KE`). City and country filters are case-insensitive.
- **Idempotency:** POST routes accept an `Idempotency-Key` header. A retry with the same key and body replays the first successful response (marked with an `Idempotent-Replayed: true` header). The same key with a different body is rejected with `422`. Keys last 24 hours, and failed requests are not stored, so they can be retried.
- **Request IDs:** every response carries `x-request-id`. Send your own to correlate logs.

## Endpoints

Full request and response schemas are in Swagger at `/docs` (JSON at `/docs/json`).

| Method | Path                            | Who       | Description                                                                               |
| ------ | ------------------------------- | --------- | ----------------------------------------------------------------------------------------- |
| GET    | `/health`                       | anyone    | liveness                                                                                  |
| GET    | `/ready`                        | anyone    | readiness, including a database ping (`503` if unreachable)                               |
| POST   | `/auth/challenge`               | anyone    | request a sign-in nonce                                                                   |
| POST   | `/auth/verify`                  | anyone    | exchange a signed nonce for a JWT                                                         |
| GET    | `/auth/me`                      | signed in | current user and role                                                                     |
| GET    | `/properties`                   | anyone    | list; filters `city`, `country`, `type`, `status`, `minYield`, `sort`; `page`, `pageSize` |
| GET    | `/properties/:id`               | anyone    | one property with its images                                                              |
| POST   | `/properties`                   | operator  | create a draft property                                                                   |
| PATCH  | `/properties/:id`               | operator  | update fields, status or token contract ID                                                |
| POST   | `/properties/:id/images`        | operator  | upload a JPEG, PNG or WebP (multipart field `file`, max 5 MB)                             |
| POST   | `/properties/:id/whitelist`     | operator  | whitelist a KYC-approved wallet on the property token                                     |
| POST   | `/properties/:id/mint`          | operator  | mint shares to a KYC-approved wallet                                                      |
| GET    | `/properties/:id/holders`       | operator  | indexed token balances, largest first                                                     |
| GET    | `/properties/:id/distributions` | operator  | past yield distributions                                                                  |
| POST   | `/properties/:id/distributions` | operator  | distribute a month's yield pro rata to holders                                            |
| POST   | `/kyc`                          | investor  | submit KYC for review                                                                     |
| GET    | `/kyc/me`                       | investor  | own latest submission                                                                     |
| GET    | `/kyc?status=`                  | operator  | list submissions (default `pending`)                                                      |
| POST   | `/kyc/:id/review`               | operator  | approve or reject a pending submission                                                    |
| GET    | `/audit?entityType=&entityId=`  | operator  | audit log of operator actions, newest first                                               |

### Property lifecycle

```
draft ──► pending_review ──► tokenized ──► archived
              │    ▲
              └────┘ (back to draft)
```

Moving to `tokenized` requires a `tokenContractId` (the deployed `property-token`). Whitelist, mint, holders and distributions only work on tokenized properties.

## Errors

Errors return the envelope above with an HTTP status and a stable `error.code`. Validation errors include `error.details`.

| Status | Codes                                                                                                                                                                  |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | `VALIDATION_ERROR`, `INVALID_BODY`, `INVALID_AMOUNT`, `INVALID_IDEMPOTENCY_KEY`                                                                                        |
| 401    | `UNAUTHORIZED` (missing, invalid or expired token; bad signature; unknown or used nonce)                                                                               |
| 403    | `FORBIDDEN` (wrong role), `KYC_NOT_APPROVED`                                                                                                                           |
| 404    | `NOT_FOUND` (route), `PROPERTY_NOT_FOUND`, `KYC_NOT_FOUND`                                                                                                             |
| 409    | `INVALID_STATUS_TRANSITION`, `PROPERTY_NOT_TOKENIZED`, `KYC_ALREADY_SUBMITTED`, `KYC_ALREADY_REVIEWED`, `DISTRIBUTION_EXISTS`, `NO_HOLDERS`, `IDEMPOTENCY_IN_PROGRESS` |
| 413    | `FILE_TOO_LARGE`                                                                                                                                                       |
| 415    | `UNSUPPORTED_MEDIA_TYPE` (file type is detected from its contents, not its name)                                                                                       |
| 422    | `IDEMPOTENCY_KEY_REUSED`                                                                                                                                               |
| 429    | `RATE_LIMITED` (see `Retry-After` and the `X-RateLimit-*` headers)                                                                                                     |
| 500    | `INTERNAL_ERROR` (details are logged, never returned)                                                                                                                  |
| 502    | `SOROBAN_SIMULATION_FAILED`, `SOROBAN_SUBMISSION_FAILED`, `SOROBAN_TRANSACTION_FAILED`                                                                                 |
| 503    | `FEATURE_UNAVAILABLE` (not configured), `DATABASE_UNAVAILABLE`, `AUTH_BUSY`                                                                                            |
| 504    | `SOROBAN_TRANSACTION_TIMEOUT`                                                                                                                                          |

## Configuration

All settings are environment variables, validated at boot by `src/config/env.ts`. `.env.example` documents each one. Empty values count as unset.

| Variable                                                                                             | Default                 | Enables / notes                                                               |
| ---------------------------------------------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------- |
| `JWT_SECRET`                                                                                         | required                | 32+ characters; signs auth tokens                                             |
| `JWT_TTL_SECONDS`                                                                                    | `86400`                 | token lifetime                                                                |
| `PORT`                                                                                               | `3001`                  |                                                                               |
| `DATABASE_URL`                                                                                       | unset (in-memory)       | Postgres persistence, event indexer, holders, distributions                   |
| `REDIS_URL`                                                                                          | unset                   | 60 s cache for property reads                                                 |
| `CORS_ALLOWED_ORIGINS`                                                                               | `http://localhost:3000` | comma-separated                                                               |
| `OPERATOR_PUBLIC_KEY`                                                                                | unset                   | account promoted to operator on boot                                          |
| `STELLAR_NETWORK`                                                                                    | `testnet`               | `testnet` or `mainnet`; picks `src/shared/contracts/contracts.<network>.json` |
| `STELLAR_RPC_URL`                                                                                    | network default         | Soroban RPC endpoint                                                          |
| `STELLAR_ADMIN_SECRET`                                                                               | unset                   | whitelist, mint and distribute (never commit it)                              |
| `RATE_LIMIT_PER_MINUTE`                                                                              | `120`                   | per client IP; `/health` and `/ready` are exempt                              |
| `TRUST_PROXY`                                                                                        | `false`                 | trust `X-Forwarded-For` for rate limiting; only behind a proxy that overwrites it (see below) |
| `S3_BUCKET`, `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_PUBLIC_URL` | unset                   | image uploads (any S3-compatible store)                                       |
| `EMAIL_PROVIDER`                                                                                     | unset                   | `resend`, or `log` to print emails locally                                    |
| `EMAIL_PROVIDER_KEY`, `EMAIL_FROM`                                                                   | unset / example address | Resend API key and sender                                                     |
| `INDEXER_POLL_INTERVAL_MS`                                                                           | `15000`                 | event indexer poll interval                                                   |

Distributions also need the yield distributor's contract ID in `src/shared/contracts/contracts.<network>.json`. Contract IDs are data: record deployments there, never in code.

## Development

```bash
make check             # everything CI runs: frozen install, type-check, lint, prettier, tests, build
bun test               # unit + route tests (in-memory, no services needed)
bun run audit:ci       # fail on high/critical advisories not in .github/audit-allowlist.json
make fix               # prettier --write
```

**Database tests.** `tests/db/` exercises the Drizzle repositories against a real Postgres. It runs only when `DATABASE_URL` is set, and CI always sets it:

```bash
bun run db:up && bun run db:migrate
DATABASE_URL=postgres://defi_estate:defi_estate@localhost:5432/defi_estate bun test
```

**Schema changes.** Edit `src/db/schema.ts`, then run `bun run db:generate` and commit the generated migration in `drizzle/`. Use `bun run db:studio` to browse the data.

**Writing route tests.** `tests/helpers.ts` builds the whole app from in-memory dependencies with a fake contract gateway, and signs in real generated keypairs, so tests never touch the network:

```ts
const { call, signIn, tokenizedProperty } = buildTestApp();
const { token } = await signIn('operator');
const res = await call('POST', '/properties', propertyPayload, token);
```

## Running with Docker

```bash
docker build -t defi-estate-backend .
docker run --rm -p 3001:3001 --env-file .env defi-estate-backend
```

Inside the container `localhost` is the container itself, so point `DATABASE_URL` and `REDIS_URL` at hosts it can reach (e.g. `host.docker.internal` or a compose service name).

The image runs as a non-root user, listens on `3001` and has a `HEALTHCHECK` on `/health`. Migrations ship in `/app/drizzle`; apply them as a release step (`bunx drizzle-kit migrate`) before starting new versions. On `SIGTERM` the server stops accepting requests, finishes the workers and closes its connections (10 s limit).

## Project layout

| Path                  | What it is                                                                      |
| --------------------- | ------------------------------------------------------------------------------- |
| `src/index.ts`        | entry point: env, database, optional services, Swagger, workers, shutdown       |
| `src/app.ts`          | `createApp(deps)`: the Elysia app without Swagger, built from injected services |
| `src/routes/`         | route plugins: health, auth, properties, kyc, distributions, audit              |
| `src/middleware/`     | auth, error envelope, rate limit, request log, idempotency                      |
| `src/services/`       | auth, Stellar contract calls, distributions, audit, cache, storage, email       |
| `src/repositories/`   | persistence behind interfaces, each with Drizzle and in-memory implementations  |
| `src/workers/`        | contract event indexer and notification outbox sender                           |
| `src/db/`             | Drizzle schema, client and seed; migrations in `drizzle/`                       |
| `src/shared/`         | domain types, zod schemas, contract-ID registry (mirrored in the frontend repo) |
| `tests/`              | route and unit tests; `tests/db/` for Postgres integration tests                |
| `scripts/audit-ci.ts` | dependency advisory gate used by CI                                             |

How the pieces fit together (request pipeline, contract calls, distributions, workers): [docs/architecture.md](docs/architecture.md).

## Known limitations

- **Distribution balances.** Distributions use the indexer's current holder balances. `snapshotLedger` is recorded but not used to look up historical balances, so distribute right after a period closes.
- **Indexer cold start.** A token contract the indexer has never seen is read from about 24 hours back; older history needs a manual backfill.
- **Single distributor ID.** There is one yield distributor ID per network (in `contracts.<network>.json`), not one per property.
- **Rate limiting behind a proxy.** By default the limiter keys on the connecting IP and ignores `X-Forwarded-For`, so behind a load balancer all clients share one bucket. Set `TRUST_PROXY=true` to key on the forwarded client IP instead — but only when a trusted proxy in front overwrites `X-Forwarded-For` and clients cannot reach the API directly. Otherwise anyone can forge the header and bypass the limit entirely.
- **Process-local state.** Rate limiting and sign-in nonces are kept in process memory, so with several instances each one enforces its own limits and a nonce must be verified on the instance that issued it. Use sticky sessions or a single instance until these move to Redis.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). In short: branch from `main`, one logical change per commit using [Conventional Commits](https://www.conventionalcommits.org/), `make check` must pass, and changes to `src/shared` must be mirrored in the frontend repo. Agent-specific rules are in [CLAUDE.md](CLAUDE.md).

Never commit `.env` files or secret keys. Report vulnerabilities privately to the maintainers.
