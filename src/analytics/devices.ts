import type { Db, Filter } from 'mongodb';
import { devices, readings } from '../db.js';
import type { Device, DeviceType } from '../model.js';
import { DAY, InputError, iso, type Window } from './common.js';

export interface DeviceQuery {
  type?: DeviceType | undefined;
  region?: string | undefined;
  status?: Device['status'] | undefined;
  limit: number;
  offset: number;
}

const toOut = (d: Device) => ({
  deviceId: d._id,
  type: d.type,
  region: d.region,
  status: d.status,
  latitude: d.location.coordinates[1],
  longitude: d.location.coordinates[0],
  installedAt: iso(d.installedAt),
  lastMaintenanceAt: iso(d.lastMaintenanceAt),
});

export async function listDevices(db: Db, q: DeviceQuery) {
  const filter: Filter<Device> = {};
  if (q.type) filter.type = q.type;
  if (q.region) filter.region = q.region;
  if (q.status) filter.status = q.status;
  const [items, total] = await Promise.all([
    devices(db).find(filter).sort({ _id: 1 }).skip(q.offset).limit(q.limit).toArray(),
    devices(db).countDocuments(filter),
  ]);
  return { total, limit: q.limit, offset: q.offset, items: items.map(toOut) };
}

/** The same page as GeoJSON, ready for a map. */
export async function listDevicesGeoJson(db: Db, q: DeviceQuery) {
  const page = await listDevices(db, q);
  return {
    type: 'FeatureCollection',
    total: page.total,
    features: page.items.map(({ latitude, longitude, ...properties }) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [longitude, latitude] },
      properties,
    })),
  };
}

const metricsOnly = ({ _id, meta, timestamp, ...metrics }: Record<string, unknown>) => {
  void _id;
  void meta;
  return { timestamp: iso(timestamp as Date), ...metrics };
};

export async function getDevice(db: Db, deviceId: string) {
  const device = await devices(db).findOne({ _id: deviceId });
  if (!device) throw new InputError(`Device ${deviceId} not found.`);
  const [latest] = await readings(db).find({ 'meta.deviceId': deviceId }).sort({ timestamp: -1 }).limit(1).toArray();
  const last24h = latest
    ? await readings(db).countDocuments({
        'meta.deviceId': deviceId,
        timestamp: { $gt: new Date(latest.timestamp.getTime() - DAY), $lte: latest.timestamp },
      })
    : 0;
  return { ...toOut(device), latestReading: latest ? metricsOnly(latest) : null, readingsInLast24h: last24h };
}

export async function getReadings(db: Db, deviceId: string, w: Window, limit: number) {
  if (!(await devices(db).countDocuments({ _id: deviceId }, { limit: 1 }))) {
    throw new InputError(`Device ${deviceId} not found.`);
  }
  const filter = { 'meta.deviceId': deviceId, timestamp: { $gte: w.from, $lte: w.to } };
  const [rows, total] = await Promise.all([
    readings(db).find(filter).sort({ timestamp: 1 }).limit(limit).toArray(),
    readings(db).countDocuments(filter),
  ]);
  return { deviceId, total, returned: rows.length, readings: rows.map(metricsOnly) };
}
