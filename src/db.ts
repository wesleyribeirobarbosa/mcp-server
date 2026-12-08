import type { Collection, Db } from 'mongodb';
import type { Device, Reading } from './model.js';

export const devices = (db: Db): Collection<Device> => db.collection<Device>('devices');
export const readings = (db: Db): Collection<Reading> => db.collection<Reading>('readings');

/** Creates the time series collection and the indexes the analytics rely on. Idempotent. */
export async function ensureCollections(db: Db) {
  const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
  if (!existing.has('readings')) {
    await db.createCollection('readings', {
      timeseries: { timeField: 'timestamp', metaField: 'meta', granularity: 'hours' },
    });
  }
  await readings(db).createIndexes([
    { key: { 'meta.type': 1, timestamp: 1 } },
    { key: { 'meta.deviceId': 1, timestamp: 1 } },
  ]);
  await devices(db).createIndexes([{ key: { type: 1, region: 1 } }, { key: { location: '2dsphere' } }]);
}
