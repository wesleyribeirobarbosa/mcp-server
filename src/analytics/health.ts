import type { Db } from 'mongodb';
import { readings } from '../db.js';
import type { DeviceType, MeterType } from '../model.js';
import { DAYLIGHT_LUX, NIGHT_LUX, iso, matchWindow, round, windowOut, type Window } from './common.js';

export interface DeviceHealth {
  deviceId: string;
  type: DeviceType;
  region: string;
  score: number;
  issues: string[];
  metrics: Record<string, number | string | null>;
}

/** Street lights: on at night, off by day. */
export async function lightingHealth(db: Db, w: Window, region?: string): Promise<DeviceHealth[]> {
  const rows = await readings(db)
    .aggregate<{
      _id: string;
      region: string;
      night: number;
      nightOff: number;
      day: number;
      dayOn: number;
      last: Date;
    }>([
      { $match: matchWindow('lighting', w, region) },
      {
        $group: {
          _id: '$meta.deviceId',
          region: { $first: '$meta.region' },
          night: { $sum: { $cond: [{ $lt: ['$luxAmbient', NIGHT_LUX] }, 1, 0] } },
          nightOff: { $sum: { $cond: [{ $and: [{ $lt: ['$luxAmbient', NIGHT_LUX] }, { $not: ['$on'] }] }, 1, 0] } },
          day: { $sum: { $cond: [{ $gte: ['$luxAmbient', DAYLIGHT_LUX] }, 1, 0] } },
          dayOn: { $sum: { $cond: [{ $and: [{ $gte: ['$luxAmbient', DAYLIGHT_LUX] }, '$on'] }, 1, 0] } },
          last: { $max: '$timestamp' },
        },
      },
    ])
    .toArray();

  return rows.map((r) => {
    const availability = r.night ? 1 - r.nightOff / r.night : 1;
    const daylightOn = r.day ? r.dayOn / r.day : 0;
    const issues: string[] = [];
    if (availability < 0.9)
      issues.push(`off during ${Math.round((1 - availability) * 100)}% of the night: lamp or driver failing`);
    if (daylightOn > 0.2)
      issues.push(`on during ${Math.round(daylightOn * 100)}% of daylight: photocell stuck, wasting energy`);
    return {
      deviceId: r._id,
      type: 'lighting' as const,
      region: r.region,
      score: Math.max(0, Math.round(100 * availability - 40 * daylightOn)),
      issues,
      metrics: {
        nightAvailability: round(availability, 3),
        daylightOnRatio: round(daylightOn, 3),
        lastReadingAt: iso(r.last),
      },
    };
  });
}

/** Water and gas meters: leaks, battery, missing data. */
export async function meterHealth(db: Db, type: MeterType, w: Window, region?: string): Promise<DeviceHealth[]> {
  const rows = await readings(db)
    .aggregate<{ _id: string; region: string; n: number; leaks: number; battery: number; last: Date }>([
      { $match: matchWindow(type, w, region) },
      { $sort: { timestamp: 1 } },
      {
        $group: {
          _id: '$meta.deviceId',
          region: { $first: '$meta.region' },
          n: { $sum: 1 },
          leaks: { $sum: { $cond: ['$leak', 1, 0] } },
          battery: { $last: '$batteryPct' },
          last: { $last: '$timestamp' },
        },
      },
    ])
    .toArray();

  return rows.map((r) => {
    const leakRatio = r.leaks / r.n;
    const silentHours = (w.to.getTime() - r.last.getTime()) / 3_600_000;
    const issues: string[] = [];
    let score = 100;
    if (leakRatio >= 0.2) {
      score -= 50;
      issues.push(`leak flagged in ${Math.round(leakRatio * 100)}% of readings`);
    }
    if (r.battery < 15) {
      score -= 40;
      issues.push(`battery critical (${round(r.battery, 1)}%)`);
    } else if (r.battery < 30) {
      score -= 15;
      issues.push(`battery low (${round(r.battery, 1)}%)`);
    }
    if (silentHours > 6) {
      score -= 30;
      issues.push(`no data for ${Math.round(silentHours)} h`);
    }
    return {
      deviceId: r._id,
      type,
      region: r.region,
      score: Math.max(0, score),
      issues,
      metrics: { leakRatio: round(leakRatio, 3), batteryPct: round(r.battery, 1), lastReadingAt: iso(r.last) },
    };
  });
}

export async function deviceHealth(
  db: Db,
  q: { type?: DeviceType | undefined; window: Window; region?: string | undefined; limit: number },
) {
  const types: DeviceType[] = q.type ? [q.type] : ['lighting', 'water', 'gas'];
  const all = (
    await Promise.all(
      types.map((t) =>
        t === 'lighting' ? lightingHealth(db, q.window, q.region) : meterHealth(db, t, q.window, q.region),
      ),
    )
  ).flat();
  const avg = all.length ? all.reduce((s, d) => s + d.score, 0) / all.length : null;
  return {
    window: windowOut(q.window),
    summary: {
      devices: all.length,
      averageScore: round(avg, 1),
      healthy: all.filter((d) => d.score >= 85).length,
      warning: all.filter((d) => d.score >= 50 && d.score < 85).length,
      critical: all.filter((d) => d.score < 50).length,
    },
    worst: all
      .filter((d) => d.issues.length)
      .sort((a, b) => a.score - b.score)
      .slice(0, q.limit),
  };
}
