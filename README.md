# defi-estate-backend

REST API for [defi-estate](https://github.com/defi-estate), a real estate tokenization and rental yield platform on Stellar. Built with Elysia on Bun and Drizzle ORM on PostgreSQL.

## Related repositories

- [defi-estate-frontend](https://github.com/defi-estate/defi-estate-frontend): Next.js webapp that consumes this API
- [defi-estate-contract](https://github.com/defi-estate/defi-estate-contract): Soroban contracts this API administers

## Quick start

Requirements: [Bun](https://bun.sh) 1.3+ and Docker.

```bash
bun install
bun run db:up          # Postgres + Redis
cp .env.example .env
bun run db:migrate     # apply the migrations in drizzle/
bun run db:seed        # load demo properties (safe to run twice)
bun run dev            # http://localhost:3001, Swagger at /docs
```

Set `JWT_SECRET` in `.env` (32+ characters) and `OPERATOR_PUBLIC_KEY` to your wallet to get operator access. Without `DATABASE_URL` the API uses in-memory repositories, which is enough for frontend work. Contract calls, image uploads and emails each switch on only when their settings are present; until then their routes return `503`.

## Authentication

Wallet sign-in, no passwords:

1. `POST /auth/challenge` with `{ publicKey }` returns a single-use `nonce` (valid 5 minutes).
2. The wallet signs the UTF-8 bytes of the nonce with its Stellar secret key.
3. `POST /auth/verify` with `{ publicKey, nonce, signature }` (signature base64) returns a JWT.

Send it as `Authorization: Bearer <token>`. Roles (`investor`, `operator`) are read from the database on every request, so a role change applies immediately.

## Endpoints

| Method | Path                              | Who       | Description                                                                               |
| ------ | --------------------------------- | --------- | ----------------------------------------------------------------------------------------- |
| GET    | `/health`, `/ready`               | anyone    | liveness; readiness including a database ping                                             |
| POST   | `/auth/challenge`, `/auth/verify` | anyone    | wallet sign-in                                                                            |
| GET    | `/auth/me`                        | signed in | current user and role                                                                     |
| GET    | `/properties`                     | anyone    | list; filters `city`, `country`, `type`, `status`, `minYield`, `sort`; `page`, `pageSize` |
| GET    | `/properties/:id`                 | anyone    | one property with its images                                                              |
| POST   | `/properties`                     | operator  | create a draft property                                                                   |
| PATCH  | `/properties/:id`                 | operator  | update fields, status or token contract ID                                                |
| POST   | `/properties/:id/images`          | operator  | upload a JPEG, PNG or WebP (multipart, max 5 MB)                                          |
| POST   | `/properties/:id/whitelist`       | operator  | whitelist a KYC-approved wallet on the token                                              |
| POST   | `/properties/:id/mint`            | operator  | mint shares to a KYC-approved wallet                                                      |
| GET    | `/properties/:id/holders`         | operator  | indexed token balances                                                                    |
| GET    | `/properties/:id/distributions`   | operator  | past yield distributions                                                                  |
| POST   | `/properties/:id/distributions`   | operator  | distribute a period's yield pro rata to holders                                           |
| POST   | `/kyc`                            | investor  | submit KYC                                                                                |
| GET    | `/kyc/me`                         | investor  | latest own submission                                                                     |
| GET    | `/kyc?status=`                    | operator  | list submissions                                                                          |
| POST   | `/kyc/:id/review`                 | operator  | approve or reject                                                                         |
| GET    | `/audit?entityType=&entityId=`    | operator  | audit log of operator actions                                                             |

Responses use the `ApiResponse<T>` envelope from `src/shared/types/api.ts`; errors carry a stable `error.code`. POST routes accept an `Idempotency-Key` header: a retry with the same key and body replays the first successful response.

## Layout

| Path                | What it is                                                                      |
| ------------------- | ------------------------------------------------------------------------------- |
| `src/app.ts`        | `createApp(deps)`, the Elysia app without Swagger (used by tests)               |
| `src/index.ts`      | entry point: env, database, Swagger, workers, listen                            |
| `src/middleware/`   | auth, error envelope, rate limit, request log, idempotency                      |
| `src/services/`     | auth, Stellar contract calls, distributions, audit, cache, storage, email       |
| `src/workers/`      | contract event indexer and notification outbox sender                           |
| `src/routes/`       | route plugins                                                                   |
| `src/repositories/` | persistence behind an interface (Drizzle and in-memory)                         |
| `src/db/`           | Drizzle schema and client; migrations in `drizzle/`                             |
| `src/shared/`       | domain types, zod schemas, contract-ID registry (mirrored in the frontend repo) |

## Commands

```bash
make check             # same as CI
bun test               # unit + route tests; Drizzle tests also run when DATABASE_URL is set
bun run audit:ci       # fail on high/critical advisories not in .github/audit-allowlist.json
bun run db:generate    # write a migration after changing src/db/schema.ts
make fix               # prettier
```

More: [docs/architecture.md](docs/architecture.md).
