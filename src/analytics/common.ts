import type { Db, Document } from 'mongodb';
import { readings } from '../db.js';
import { TIME_ZONE, type DeviceType } from '../model.js';

export interface Window {
  from: Date;
  to: Date;
}

export const round = (n: number | null | undefined, d = 2) => (n == null ? null : Math.round(n * 10 ** d) / 10 ** d);

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

/** First and last reading in the database. */
export async function dataRange(db: Db): Promise<{ from: Date | null; to: Date | null }> {
  const [first] = await readings(db)
    .find({}, { projection: { timestamp: 1 } })
    .sort({ timestamp: 1 })
    .limit(1)
    .toArray();
  const [last] = await readings(db)
    .find({}, { projection: { timestamp: 1 } })
    .sort({ timestamp: -1 })
    .limit(1)
    .toArray();
  return { from: first?.timestamp ?? null, to: last?.timestamp ?? null };
}

export class InputError extends Error {}

/**
 * Turns optional ISO strings into a time window. Without `to`, the window ends at the
 * latest reading (not "now"), so a database seeded last week still answers.
 */
export async function resolveWindow(
  db: Db,
  input: { from?: string | undefined; to?: string | undefined },
  defaultHours: number,
): Promise<Window> {
  const parse = (s: string, name: string) => {
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) throw new InputError(`${name} is not a valid ISO 8601 date: ${s}`);
    return d;
  };
  let to = input.to ? parse(input.to, 'to') : null;
  if (!to) {
    const range = await dataRange(db);
    if (!range.to) throw new InputError('The database has no readings yet. Run `npm run seed` first.');
    to = range.to;
  }
  const from = input.from ? parse(input.from, 'from') : new Date(to.getTime() - defaultHours * HOUR);
  if (from >= to) throw new InputError('`from` must be before `to`.');
  return { from, to };
}

export function matchWindow(type: DeviceType, w: Window, region?: string): Document {
  return {
    'meta.type': type,
    timestamp: { $gte: w.from, $lte: w.to },
    ...(region ? { 'meta.region': region } : {}),
  };
}

/** Local hour of a reading, for day/night logic. */
export const localHour = { $hour: { date: '$timestamp', timezone: TIME_ZONE } };

/** Lux below this is night: street lights are expected on. Above DAYLIGHT_LUX they are expected off. */
export const NIGHT_LUX = 50;
export const DAYLIGHT_LUX = 1000;

export const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
export const windowOut = (w: Window) => ({ from: w.from.toISOString(), to: w.to.toISOString() });
