import type { Db } from 'mongodb';
import { readings } from '../db.js';
import type { MeterType } from '../model.js';
import { DAY, matchWindow, round, windowOut, type Window } from './common.js';
import { lightingHealth } from './health.js';

/** Battery level at which a field visit is due. */
export const BATTERY_THRESHOLD = 15;

/** Linear regression of battery over time, per meter: slope in % per day. */
async function batteryTrends(db: Db, type: MeterType, w: Window) {
  const x = { $divide: [{ $subtract: ['$timestamp', w.from] }, DAY] };
  const rows = await readings(db)
    .aggregate<{
      _id: string;
      region: string;
      n: number;
      sx: number;
      sy: number;
      sxy: number;
      sxx: number;
      last: number;
    }>([
      { $match: matchWindow(type, w) },
      { $sort: { timestamp: 1 } },
      { $addFields: { x } },
      {
        $group: {
          _id: '$meta.deviceId',
          region: { $first: '$meta.region' },
          n: { $sum: 1 },
          sx: { $sum: '$x' },
          sy: { $sum: '$batteryPct' },
          sxy: { $sum: { $multiply: ['$x', '$batteryPct'] } },
          sxx: { $sum: { $multiply: ['$x', '$x'] } },
          last: { $last: '$batteryPct' },
        },
      },
    ])
    .toArray();
  return rows.map((r) => {
    const denominator = r.n * r.sxx - r.sx * r.sx;
    const slope = denominator ? (r.n * r.sxy - r.sx * r.sy) / denominator : 0;
    return { deviceId: r._id, type, region: r.region, batteryPct: r.last, slopePerDay: slope };
  });
}

export async function predictMaintenance(db: Db, q: { window: Window; horizonDays: number; limit: number }) {
  const meters = (await Promise.all([batteryTrends(db, 'water', q.window), batteryTrends(db, 'gas', q.window)])).flat();

  const batteries = meters
    .map((m) => {
      const daysLeft =
        m.batteryPct <= BATTERY_THRESHOLD
          ? 0
          : m.slopePerDay < -0.01
            ? (m.batteryPct - BATTERY_THRESHOLD) / -m.slopePerDay
            : Infinity;
      return { ...m, daysLeft };
    })
    .filter((m) => m.daysLeft <= q.horizonDays)
    .sort((a, b) => a.daysLeft - b.daysLeft)
    .map((m) => ({
      deviceId: m.deviceId,
      type: m.type,
      region: m.region,
      action: 'replace battery',
      batteryPct: round(m.batteryPct, 1),
      drainPerDay: round(-m.slopePerDay, 2),
      daysUntilThreshold: round(m.daysLeft, 1),
      dueBy: new Date(q.window.to.getTime() + m.daysLeft * DAY).toISOString().slice(0, 10),
    }));

  const lamps = (await lightingHealth(db, q.window))
    .filter((d) => (d.metrics.nightAvailability as number) < 0.9)
    .sort((a, b) => (a.metrics.nightAvailability as number) - (b.metrics.nightAvailability as number))
    .map((d) => ({
      deviceId: d.deviceId,
      type: d.type,
      region: d.region,
      action: 'inspect lamp and driver',
      nightAvailability: d.metrics.nightAvailability,
    }));

  return {
    window: windowOut(q.window),
    horizonDays: q.horizonDays,
    rule: `batteries: linear trend reaching ${BATTERY_THRESHOLD}% within the horizon; lamps: off for more than 10% of the night`,
    summary: { batteries: batteries.length, lamps: lamps.length },
    batteries: batteries.slice(0, q.limit),
    lamps: lamps.slice(0, q.limit),
  };
}
