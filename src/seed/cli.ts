/**
 * Fills MongoDB with a synthetic city.
 *   npm run seed                      200 devices per type, 30 days, hourly
 *   npm run seed -- --devices 50 --days 7
 */
import { parseArgs } from 'node:util';
import { MongoClient } from 'mongodb';
import { loadConfig } from '../config.js';
import { DEFAULT_SEED, seedDatabase } from './seed.js';

const { values } = parseArgs({
  options: {
    devices: { type: 'string' },
    days: { type: 'string' },
    'per-day': { type: 'string' },
    seed: { type: 'string' },
  },
});
const options = {
  devicesPerType: Number(values.devices ?? DEFAULT_SEED.devicesPerType),
  days: Number(values.days ?? DEFAULT_SEED.days),
  readingsPerDay: Number(values['per-day'] ?? DEFAULT_SEED.readingsPerDay),
  seed: Number(values.seed ?? DEFAULT_SEED.seed),
  end: new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000),
};

const config = loadConfig();
const client = await new MongoClient(config.MONGO_URI).connect();
const started = Date.now();
console.log(
  `Seeding "${config.MONGO_DB}": ${options.devicesPerType} devices per type, ${options.days} days, ${options.readingsPerDay} readings a day`,
);
const generated = await seedDatabase(client.db(config.MONGO_DB), options, (done, total) => {
  if (done % 50 === 0 || done === total) process.stdout.write(`\r  ${done}/${total} devices`);
});
const faults = generated.flatMap((g) => g.faults);
const count = (f: string) => faults.filter((x) => x === f).length;
console.log(
  `\nDone in ${((Date.now() - started) / 1000).toFixed(1)} s: ${generated.length * options.days * options.readingsPerDay} readings. ` +
    `Planted: ${count('leaking')} leaks, ${count('battery_drain')} draining batteries, ${count('stuck_on')} lights stuck on, ` +
    `${count('failing')} failing lights, ${count('pressure_spikes')} meters with pressure spikes.`,
);
await client.close();
