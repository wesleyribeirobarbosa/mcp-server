import type { Db } from 'mongodb';
import { ensureCollections, devices, readings } from '../db.js';
import type { Reading } from '../model.js';
import { generateDevices, generateReadings, type GeneratedDevice, type SeedOptions } from './generate.js';

export const DEFAULT_SEED: Omit<SeedOptions, 'end'> = { devicesPerType: 200, days: 30, readingsPerDay: 24, seed: 42 };

/** Drops and refills the database. Returns the devices with the faults that were planted. */
export async function seedDatabase(
  db: Db,
  options: SeedOptions,
  onProgress: (done: number, total: number) => void = () => {},
): Promise<GeneratedDevice[]> {
  await db.dropDatabase();
  await ensureCollections(db);

  const generated = generateDevices(options);
  await devices(db).insertMany(generated.map((g) => g.device));

  const BATCH = 10_000;
  let batch: Reading[] = [];
  let done = 0;
  for (const g of generated) {
    for (const reading of generateReadings(g, options)) {
      batch.push(reading);
      if (batch.length === BATCH) {
        await readings(db).insertMany(batch, { ordered: false });
        batch = [];
      }
    }
    onProgress(++done, generated.length);
  }
  if (batch.length) await readings(db).insertMany(batch, { ordered: false });
  return generated;
}
