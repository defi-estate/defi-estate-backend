# Architecture

```
            Investor browser                         Operator / admin
     (Next.js webapp + Freighter wallet)
          |                    |                            |
          | REST               | user-signed txs            | REST
          v                    v                            v
   +-------------+      +-----------------------------------------+
   |  backend    |----->|          Stellar / Soroban              |
   |  (Elysia)   | admin|  property-token      yield-distributor  |
   +-------------+ txs  +-----------------------------------------+
          |
          v
   PostgreSQL (Drizzle)   Redis (cache, jobs)
```

## Repositories

- **[defi-estate-frontend](https://github.com/defi-estate/defi-estate-frontend)**: Next.js App Router. Server components fetch from this API; client components handle wallet connection.
- **defi-estate-backend** (this repo): Elysia app built by `createApp(deps)` in `src/app.ts` so tests can inject an in-memory repository. Routes validate input with the zod schemas in `src/shared/schemas` and return the `ApiResponse<T>` envelope. The OpenAPI docs are mounted at `/docs` in `src/index.ts`.
- **`src/shared`**: domain types, validation and the per-network contract registry. Mirrored in the frontend repo; keep both copies in sync.
- **[defi-estate-contract](https://github.com/defi-estate/defi-estate-contract)**: Soroban workspace with `property-token` and `yield-distributor`.

## Property lifecycle

1. Operator creates a property in the API (`draft`), then moves it to `pending_review`.
2. After review, the admin deploys a `property-token` for it with `max_supply = totalShares` and a `yield-distributor` bound to that token and the payout asset. The token's contract ID is saved on the property and its status set to `tokenized`.
3. Investors pass KYC; the admin whitelists their address on the token, then mints their purchased shares.
4. Each rental period the API snapshots holder balances, computes pro rata allocations and calls `distribute`. Holders call `claim` from the webapp.

## Signing model

| Action                       | Signed by       |
| ---------------------------- | --------------- |
| whitelist, mint, distribute  | API admin key   |
| transfer shares, claim yield | investor wallet |

## Request pipeline

`createApp` mounts, in order: idempotency (must precede the error handler so a failed request releases its key), the error handler (maps `HttpError`, zod and Elysia validation errors onto the `ApiError` envelope and hides internal messages), CORS, the request logger (one JSON line per request with an `x-request-id`), the per-IP rate limiter, then the route groups. Each route group mounts `authPlugin`, which turns the bearer token into `user`; handlers call `requireUser` / `requireRole`.

Optional dependencies are injected only when configured (`src/index.ts`). A route whose dependency is missing answers `503 FEATURE_UNAVAILABLE` instead of failing at boot.

## Admin-signed contract calls

`StellarService` implements `ContractGateway` (`setWhitelisted`, `mint`, `distribute`): build, simulate, assemble, sign with `STELLAR_ADMIN_SECRET`, submit, and poll until confirmed. Routes record each call in `transactions` as `pending` first, then `confirmed` or `failed` with the hash and error, so an interrupted call leaves a row to reconcile. Whitelist and mint require the target wallet's latest KYC submission to be approved.

## Distributions

`POST /properties/:id/distributions` takes `{ period: 'YYYY-MM', grossAmount, snapshotLedger }`:

1. Holder balances come from `holder_balances`, kept by the event indexer.
2. `allocateProRata` floors each share and gives the remainder to the largest holder, so allocations sum exactly to `grossAmount`.
3. A `pending` row is inserted; the unique `(property_id, period)` index makes a duplicate request fail with `409` before anything is sent.
4. Allocations go to the yield distributor's `distribute(Map<Address, i128>)` in batches of 100. The distributor contract ID comes from `contracts.<network>.json`.
5. The row is marked `completed` (and holders are notified) or `failed` with the hashes of batches already sent.

Known limitation: balances are the indexer's current view, not a historical snapshot at `snapshotLedger`; the ledger is stored for reference. Pause transfers or distribute right after the period closes.

## Background workers

- **Event indexer** (`src/workers/eventIndexer.ts`): polls `getEvents` for each tokenized property's token contract, decodes `mint` / `transfer` / `burn`, stores each event once (`contract_events.event_id` is unique) and applies balance deltas in the same transaction as the page cursor, so restarts neither skip nor double-count. A contract with no cursor starts about 24 hours back; older history needs a manual backfill.
- **Notification worker** (`src/workers/notificationWorker.ts`): drains the `notifications` outbox with `FOR UPDATE SKIP LOCKED`, sends through Resend's HTTP API, and retries with exponential backoff up to 5 attempts.
