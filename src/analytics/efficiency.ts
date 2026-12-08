import type { Db } from 'mongodb';
import { readings } from '../db.js';
import { DAYLIGHT_LUX, matchWindow, round, windowOut, type Window } from './common.js';

/**
 * Street lighting efficiency from per-reading energy deltas (the counter is cumulative):
 * energy used, hours on, energy burnt in daylight, power factor.
 */
export async function energyEfficiency(db: Db, q: { window: Window; region?: string | undefined; limit: number }) {
  const rows = await readings(db)
    .aggregate<{
      _id: string;
      region: string;
      wh: number;
      hoursOn: number;
      wastedWh: number;
      wastedHours: number;
      pf: number | null;
    }>([
      { $match: matchWindow('lighting', q.window, q.region) },
      {
        $setWindowFields: {
          partitionBy: '$meta.deviceId',
          sortBy: { timestamp: 1 },
          output: {
            prevWh: { $shift: { output: '$energyWh', by: -1 } },
            prevT: { $shift: { output: '$timestamp', by: -1 } },
          },
        },
      },
      { $match: { prevWh: { $ne: null } } },
      {
        $addFields: {
          dWh: { $subtract: ['$energyWh', '$prevWh'] },
          dH: { $divide: [{ $subtract: ['$timestamp', '$prevT'] }, 3_600_000] },
          daylight: { $gte: ['$luxAmbient', DAYLIGHT_LUX] },
        },
      },
      {
        $group: {
          _id: '$meta.deviceId',
          region: { $first: '$meta.region' },
          wh: { $sum: '$dWh' },
          hoursOn: { $sum: { $cond: ['$on', '$dH', 0] } },
          wastedWh: { $sum: { $cond: [{ $and: ['$on', '$daylight'] }, '$dWh', 0] } },
          wastedHours: { $sum: { $cond: [{ $and: ['$on', '$daylight'] }, '$dH', 0] } },
          pf: { $avg: { $cond: ['$on', '$powerFactor', null] } },
        },
      },
    ])
    .toArray();

  const totalKWh = rows.reduce((s, r) => s + r.wh, 0) / 1000;
  const wastedKWh = rows.reduce((s, r) => s + r.wastedWh, 0) / 1000;
  const devices = rows
    .map((r) => ({
      deviceId: r._id,
      region: r.region,
      kWh: round(r.wh / 1000),
      hoursOn: round(r.hoursOn, 1),
      avgPowerW: r.hoursOn ? round(r.wh / r.hoursOn, 1) : null,
      wastedKWh: round(r.wastedWh / 1000),
      wastedHours: round(r.wastedHours, 1),
      powerFactor: round(r.pf, 3),
    }))
    .sort((a, b) => (b.wastedKWh ?? 0) - (a.wastedKWh ?? 0));

  return {
    window: windowOut(q.window),
    summary: {
      lights: rows.length,
      totalKWh: round(totalKWh),
      wastedKWh: round(wastedKWh),
      wastedShare: totalKWh ? round(wastedKWh / totalKWh, 3) : 0,
      lightsOnInDaylight: devices.filter((d) => (d.wastedHours ?? 0) > 0).length,
      lowPowerFactor: devices.filter((d) => d.powerFactor !== null && d.powerFactor < 0.92).length,
    },
    topWasters: devices.filter((d) => (d.wastedKWh ?? 0) > 0).slice(0, q.limit),
  };
}
