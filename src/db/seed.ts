import { eq } from 'drizzle-orm';
import { createDatabase } from './index';
import { properties } from './schema';
import {
  computeSharePriceUsdCents,
  createPropertySchema,
  type CreatePropertyInput,
} from '../shared';

/** Demo listings for local development. Run with `bun run db:seed`; safe to re-run. */
const demoProperties: CreatePropertyInput[] = [
  {
    name: 'Lekki Garden Apartments',
    description: 'Twelve two-bedroom units close to the Lekki-Epe expressway.',
    type: 'residential',
    location: { address: '12 Admiralty Way', city: 'Lagos', country: 'NG' },
    valuationUsdCents: 50_000_000,
    totalShares: 10_000,
    expectedYieldBps: 750,
    imageUrl: null,
  },
  {
    name: 'Westlands Office Suites',
    description: 'Grade B office floor leased to three tenants on five-year terms.',
    type: 'commercial',
    location: { address: '4 Waiyaki Way', city: 'Nairobi', country: 'KE' },
    valuationUsdCents: 120_000_000,
    totalShares: 24_000,
    expectedYieldBps: 910,
    imageUrl: null,
  },
  {
    name: 'Osu Mixed-Use Block',
    description: 'Ground-floor retail with eight apartments above.',
    type: 'mixed_use',
    location: { address: '21 Oxford Street', city: 'Accra', country: 'GH' },
    valuationUsdCents: 85_000_000,
    totalShares: 17_000,
    expectedYieldBps: 820,
    imageUrl: null,
  },
  {
    name: 'Kigali Hillside Plot',
    description: 'Serviced residential land with approved subdivision plans.',
    type: 'land',
    location: { address: 'KG 9 Avenue', city: 'Kigali', country: 'RW' },
    valuationUsdCents: 30_000_000,
    totalShares: 6_000,
    expectedYieldBps: 0,
    imageUrl: null,
  },
];

async function seed(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL must be set to seed the database');
  const connection = createDatabase(url);
  let inserted = 0;
  try {
    for (const candidate of demoProperties) {
      const input = createPropertySchema.parse(candidate);
      const [existing] = await connection.db
        .select({ id: properties.id })
        .from(properties)
        .where(eq(properties.name, input.name))
        .limit(1);
      if (existing) {
        console.info(`Skipped (already exists): ${input.name}`);
        continue;
      }
      await connection.db.insert(properties).values({
        ...input,
        sharePriceUsdCents: computeSharePriceUsdCents(input.valuationUsdCents, input.totalShares),
      });
      console.info(`Inserted: ${input.name}`);
      inserted += 1;
    }
    console.info(`Seed complete: ${inserted} inserted.`);
  } finally {
    await connection.close();
  }
}

seed().catch((error) => {
  console.error('Seed failed:', error);
  process.exit(1);
});
