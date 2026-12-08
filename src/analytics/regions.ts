import type { Db } from 'mongodb';
import { devices } from '../db.js';
import { COUNTERS } from '../model.js';
import { dataRange, iso, round, windowOut, type Window } from './common.js';
import { consumptionByDevice } from './consumption.js';
import { lightingHealth } from './health.js';
import { LEAK_RATIO, leakStats } from './leaks.js';

/** Regions with their device counts, and the time span covered by the data. */
export async function listRegions(db: Db) {
  const rows = await devices(db)
    .aggregate<{ _id: string; lighting: number; water: number; gas: number; total: number }>([
      {
        $group: {
          _id: '$region',
          lighting: { $sum: { $cond: [{ $eq: ['$type', 'lighting'] }, 1, 0] } },
          water: { $sum: { $cond: [{ $eq: ['$type', 'water'] }, 1, 0] } },
          gas: { $sum: { $cond: [{ $eq: ['$type', 'gas'] }, 1, 0] } },
          total: { $sum: 1 },
        },
      },
      { $sort: { total: -1, _id: 1 } },
    ])
    .toArray();
  const range = await dataRange(db);
  return {
    dataRange: { from: iso(range.from), to: iso(range.to) },
    regions: rows.map(({ _id, ...counts }) => ({ region: _id, ...counts })),
  };
}

/** One row per region: consumption of each utility, leaks, street light availability. */
export async function regionalSummary(db: Db, w: Window) {
  const [light, water, gas, waterLeaks, gasLeaks, lamps] = await Promise.all([
    consumptionByDevice(db, 'lighting', w),
    consumptionByDevice(db, 'water', w),
    consumptionByDevice(db, 'gas', w),
    leakStats(db, 'water', w),
    leakStats(db, 'gas', w),
    lightingHealth(db, w),
  ]);

  type Row = {
    energyKWh: number;
    waterM3: number;
    gasM3: number;
    suspectedLeaks: number;
    lights: number;
    nightAvailabilitySum: number;
  };
  const regions = new Map<string, Row>();
  const row = (name: string) => {
    let r = regions.get(name);
    if (!r)
      regions.set(
        name,
        (r = { energyKWh: 0, waterM3: 0, gasM3: 0, suspectedLeaks: 0, lights: 0, nightAvailabilitySum: 0 }),
      );
    return r;
  };
  for (const d of light) row(d.region).energyKWh += d.value;
  for (const d of water) row(d.region).waterM3 += d.value;
  for (const d of gas) row(d.region).gasM3 += d.value;
  for (const l of [...waterLeaks, ...gasLeaks]) if (l.leakRatio >= LEAK_RATIO) row(l.region).suspectedLeaks += 1;
  for (const l of lamps) {
    const r = row(l.region);
    r.lights += 1;
    r.nightAvailabilitySum += l.metrics.nightAvailability as number;
  }

  return {
    window: windowOut(w),
    units: { energy: COUNTERS.lighting.unit, water: COUNTERS.water.unit, gas: COUNTERS.gas.unit },
    regions: [...regions]
      .map(([region, r]) => ({
        region,
        energyKWh: round(r.energyKWh),
        waterM3: round(r.waterM3),
        gasM3: round(r.gasM3),
        suspectedLeaks: r.suspectedLeaks,
        lightingNightAvailability: r.lights ? round(r.nightAvailabilitySum / r.lights, 3) : null,
      }))
      .sort((a, b) => a.region.localeCompare(b.region)),
  };
}
