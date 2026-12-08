import type { Db } from 'mongodb';
import { readings } from '../db.js';
import type { MeterType } from '../model.js';
import { iso, localHour, matchWindow, round, windowOut, type Window } from './common.js';

const FLOW: Record<MeterType, { field: string; unit: string }> = {
  water: { field: 'flowLpm', unit: 'L/min' },
  gas: { field: 'flowM3h', unit: 'm3/h' },
};

/** A meter is a suspected leak when at least this share of its readings raise the leak flag. */
export const LEAK_RATIO = 0.2;

export interface LeakRow {
  deviceId: string;
  region: string;
  readings: number;
  leakEvents: number;
  leakRatio: number;
  nightFlow: number | null;
  firstLeakAt: string | null;
  lastLeakAt: string | null;
}

export async function leakStats(db: Db, type: MeterType, w: Window, region?: string): Promise<LeakRow[]> {
  const { field } = FLOW[type];
  const rows = await readings(db)
    .aggregate<{
      _id: string;
      region: string;
      readings: number;
      leaks: number;
      nightFlow: number | null;
      first: Date | null;
      last: Date | null;
    }>([
      { $match: matchWindow(type, w, region) },
      { $addFields: { h: localHour } },
      {
        $group: {
          _id: '$meta.deviceId',
          region: { $first: '$meta.region' },
          readings: { $sum: 1 },
          leaks: { $sum: { $cond: ['$leak', 1, 0] } },
          // Between 01:00 and 05:00 almost nobody uses water or gas: steady flow then is the classic leak sign.
          nightFlow: { $avg: { $cond: [{ $and: [{ $gte: ['$h', 1] }, { $lt: ['$h', 5] }] }, `$${field}`, null] } },
          first: { $min: { $cond: ['$leak', '$timestamp', null] } },
          last: { $max: { $cond: ['$leak', '$timestamp', null] } },
        },
      },
      { $match: { leaks: { $gt: 0 } } },
    ])
    .toArray();
  return rows.map((r) => ({
    deviceId: r._id,
    region: r.region,
    readings: r.readings,
    leakEvents: r.leaks,
    leakRatio: round(r.leaks / r.readings, 3) as number,
    nightFlow: round(r.nightFlow, 3),
    firstLeakAt: iso(r.first),
    lastLeakAt: iso(r.last),
  }));
}

export async function detectLeaks(
  db: Db,
  q: { type: MeterType; window: Window; region?: string | undefined; limit: number },
) {
  const rows = await leakStats(db, q.type, q.window, q.region);
  const suspected = rows
    .filter((r) => r.leakRatio >= LEAK_RATIO)
    .sort((a, b) => b.leakRatio - a.leakRatio || b.leakEvents - a.leakEvents);
  const isolated = rows.filter((r) => r.leakRatio < LEAK_RATIO);
  return {
    type: q.type,
    window: windowOut(q.window),
    nightFlowUnit: FLOW[q.type].unit,
    summary: {
      suspectedLeaks: suspected.length,
      isolatedAlarms: isolated.length,
      rule: `suspected when ${LEAK_RATIO * 100}% or more of the readings flag a leak; isolated alarms are single flags, usually noise`,
    },
    suspected: suspected.slice(0, q.limit),
  };
}
