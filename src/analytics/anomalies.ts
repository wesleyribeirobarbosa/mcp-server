import type { Db } from 'mongodb';
import { readings } from '../db.js';
import { METRICS, type DeviceType } from '../model.js';
import { InputError, iso, matchWindow, round, windowOut, type Window } from './common.js';

/**
 * Readings far from their own device's normal: z-score against the mean and standard
 * deviation of that device in the same window. Each device is its own baseline.
 */
export async function detectAnomalies(
  db: Db,
  q: { type: DeviceType; metric: string; window: Window; zScore: number; region?: string | undefined; limit: number },
) {
  if (!METRICS[q.type].includes(q.metric)) {
    throw new InputError(
      `Metric "${q.metric}" does not apply to ${q.type}. Use one of: ${METRICS[q.type].join(', ')}.`,
    );
  }
  const value = `$${q.metric}`;
  // A street light draws nothing when off; only compare power while it is on.
  const extra = q.type === 'lighting' && ['powerW', 'currentA', 'powerFactor'].includes(q.metric) ? { on: true } : {};

  const [result] = await readings(db)
    .aggregate<{
      count: { n: number }[];
      devices: { n: number }[];
      top: { deviceId: string; region: string; timestamp: Date; value: number; mean: number; std: number; z: number }[];
    }>([
      { $match: { ...matchWindow(q.type, q.window, q.region), ...extra, [q.metric]: { $type: 'number' } } },
      { $project: { timestamp: 1, deviceId: '$meta.deviceId', region: '$meta.region', value } },
      {
        $setWindowFields: {
          partitionBy: '$deviceId',
          output: { mean: { $avg: '$value' }, std: { $stdDevPop: '$value' } },
        },
      },
      { $match: { std: { $gt: 0 } } },
      { $addFields: { z: { $divide: [{ $subtract: ['$value', '$mean'] }, '$std'] } } },
      { $match: { $expr: { $gte: [{ $abs: '$z' }, q.zScore] } } },
      { $addFields: { absZ: { $abs: '$z' } } },
      {
        $facet: {
          count: [{ $count: 'n' }],
          devices: [{ $group: { _id: '$deviceId' } }, { $count: 'n' }],
          top: [{ $sort: { absZ: -1 } }, { $limit: q.limit }],
        },
      },
    ])
    .toArray();

  return {
    type: q.type,
    metric: q.metric,
    window: windowOut(q.window),
    zScore: q.zScore,
    summary: { anomalies: result?.count[0]?.n ?? 0, devicesAffected: result?.devices[0]?.n ?? 0 },
    top: (result?.top ?? []).map((a) => ({
      deviceId: a.deviceId,
      region: a.region,
      timestamp: iso(a.timestamp),
      value: round(a.value, 3),
      deviceMean: round(a.mean, 3),
      z: round(a.z),
    })),
  };
}
