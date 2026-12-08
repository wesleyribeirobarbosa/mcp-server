import type { Db } from 'mongodb';
import { readings } from '../db.js';
import { COUNTERS, TIME_ZONE, type DeviceType } from '../model.js';
import { matchWindow, round, windowOut, type Window } from './common.js';

export interface DeviceConsumption {
  deviceId: string;
  region: string;
  value: number;
}

/**
 * Consumption comes from cumulative counters, so it is last minus first per device,
 * never a sum of counter values.
 */
export async function consumptionByDevice(db: Db, type: DeviceType, w: Window, region?: string) {
  const { field, factor } = COUNTERS[type];
  const rows = await readings(db)
    .aggregate<{ _id: string; region: string; min: number; max: number }>([
      { $match: matchWindow(type, w, region) },
      {
        $group: {
          _id: '$meta.deviceId',
          region: { $first: '$meta.region' },
          min: { $min: `$${field}` },
          max: { $max: `$${field}` },
        },
      },
    ])
    .toArray();
  return rows.map((r): DeviceConsumption => ({ deviceId: r._id, region: r.region, value: (r.max - r.min) * factor }));
}

export type GroupBy = 'region' | 'device' | 'day';

export async function consumption(
  db: Db,
  q: { type: DeviceType; window: Window; groupBy: GroupBy; region?: string | undefined; limit: number },
) {
  const { unit, field, factor } = COUNTERS[q.type];
  let groups: { key: string; value: number; devices?: number }[];

  if (q.groupBy === 'day') {
    const rows = await readings(db)
      .aggregate<{ _id: Date; value: number; devices: number }>([
        { $match: matchWindow(q.type, q.window, q.region) },
        {
          $group: {
            _id: { d: '$meta.deviceId', day: { $dateTrunc: { date: '$timestamp', unit: 'day', timezone: TIME_ZONE } } },
            min: { $min: `$${field}` },
            max: { $max: `$${field}` },
          },
        },
        { $group: { _id: '$_id.day', value: { $sum: { $subtract: ['$max', '$min'] } }, devices: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ])
      .toArray();
    groups = rows.map((r) => ({ key: r._id.toISOString().slice(0, 10), value: r.value * factor, devices: r.devices }));
  } else {
    const perDevice = await consumptionByDevice(db, q.type, q.window, q.region);
    if (q.groupBy === 'device') {
      groups = perDevice.map((d) => ({ key: d.deviceId, value: d.value }));
    } else {
      const byRegion = new Map<string, { value: number; devices: number }>();
      for (const d of perDevice) {
        const g = byRegion.get(d.region) ?? { value: 0, devices: 0 };
        g.value += d.value;
        g.devices += 1;
        byRegion.set(d.region, g);
      }
      groups = [...byRegion].map(([key, g]) => ({ key, ...g }));
    }
    groups.sort((a, b) => b.value - a.value);
  }

  const total = groups.reduce((s, g) => s + g.value, 0);
  return {
    type: q.type,
    unit,
    window: windowOut(q.window),
    groupBy: q.groupBy,
    total: round(total),
    groups: groups
      .slice(0, q.limit)
      .map((g) => ({ ...g, value: round(g.value), share: total ? round(g.value / total, 3) : 0 })),
    ...(groups.length > q.limit ? { omittedGroups: groups.length - q.limit } : {}),
  };
}
