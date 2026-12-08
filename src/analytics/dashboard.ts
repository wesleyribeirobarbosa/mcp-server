import type { Db } from 'mongodb';
import { devices } from '../db.js';
import { DAY, round, windowOut, type Window } from './common.js';
import { consumptionByDevice } from './consumption.js';
import { energyEfficiency } from './efficiency.js';
import { lightingHealth } from './health.js';
import { LEAK_RATIO, leakStats } from './leaks.js';
import { predictMaintenance } from './maintenance.js';

/** The whole city on one screen: totals, the state of each network and the most urgent alerts. */
export async function cityDashboard(db: Db, w: Window) {
  const sum = (rows: { value: number }[]) => rows.reduce((s, r) => s + r.value, 0);
  const trendWindow = { from: new Date(w.to.getTime() - 14 * DAY), to: w.to };

  const [status, light, water, gas, waterLeaks, gasLeaks, lamps, efficiency, maintenance] = await Promise.all([
    devices(db)
      .aggregate<{ _id: { type: string; status: string }; n: number }>([
        { $group: { _id: { type: '$type', status: '$status' }, n: { $sum: 1 } } },
      ])
      .toArray(),
    consumptionByDevice(db, 'lighting', w),
    consumptionByDevice(db, 'water', w),
    consumptionByDevice(db, 'gas', w),
    leakStats(db, 'water', w),
    leakStats(db, 'gas', w),
    lightingHealth(db, w),
    energyEfficiency(db, { window: w, limit: 3 }),
    predictMaintenance(db, { window: trendWindow, horizonDays: 7, limit: 3 }),
  ]);

  const fleet: Record<string, Record<string, number>> = {};
  for (const s of status) (fleet[s._id.type] ??= {})[s._id.status] = s.n;

  const suspected = [
    ...waterLeaks.map((l) => ({ ...l, type: 'water' })),
    ...gasLeaks.map((l) => ({ ...l, type: 'gas' })),
  ]
    .filter((l) => l.leakRatio >= LEAK_RATIO)
    .sort((a, b) => (a.type === b.type ? b.leakRatio - a.leakRatio : a.type === 'gas' ? -1 : 1)); // gas first: safety
  const failingLamps = lamps.filter((l) => (l.metrics.nightAvailability as number) < 0.9);
  const availability = lamps.length
    ? lamps.reduce((s, l) => s + (l.metrics.nightAvailability as number), 0) / lamps.length
    : null;

  const alerts = [
    ...suspected.slice(0, 5).map((l) => ({
      severity: l.type === 'gas' ? 'critical' : 'high',
      deviceId: l.deviceId,
      region: l.region,
      message: `${l.type} leak suspected (${Math.round(l.leakRatio * 100)}% of readings)`,
    })),
    ...maintenance.batteries.map((b) => ({
      severity: 'medium',
      deviceId: b.deviceId,
      region: b.region,
      message: `battery at ${b.batteryPct}%, below ${15}% in about ${b.daysUntilThreshold} days`,
    })),
    ...failingLamps
      .slice(0, 3)
      .map((l) => ({ severity: 'medium', deviceId: l.deviceId, region: l.region, message: l.issues[0] as string })),
  ];

  return {
    window: windowOut(w),
    fleet,
    consumption: { energyKWh: round(sum(light)), waterM3: round(sum(water)), gasM3: round(sum(gas)) },
    lighting: {
      nightAvailability: round(availability, 3),
      failingLamps: failingLamps.length,
      wastedKWhInDaylight: efficiency.summary.wastedKWh,
      lightsOnInDaylight: efficiency.summary.lightsOnInDaylight,
    },
    leaks: {
      waterSuspected: suspected.filter((l) => l.type === 'water').length,
      gasSuspected: suspected.filter((l) => l.type === 'gas').length,
    },
    maintenanceNext7Days: maintenance.summary.batteries,
    alerts,
  };
}
