import { ID_PREFIX, type Device, type DeviceType, type Reading } from '../model.js';

/*
 * Synthetic but believable city data. Deterministic for a given seed, so tests can assert on it.
 * A few devices get a known problem, so every analytics tool has something real to find:
 *   lighting: stuck on during the day (wasted energy), failing at night (lamp to replace)
 *   water/gas: leaking (constant night flow), battery draining fast, pressure spikes
 */

export const REGIONS = [
  { name: 'São Paulo', lat: -23.5505, lon: -46.6333, radius: 0.25 },
  { name: 'Rio de Janeiro', lat: -22.9068, lon: -43.1729, radius: 0.2 },
  { name: 'Belo Horizonte', lat: -19.9167, lon: -43.9345, radius: 0.15 },
  { name: 'Curitiba', lat: -25.4284, lon: -49.2733, radius: 0.15 },
  { name: 'Porto Alegre', lat: -30.0346, lon: -51.2177, radius: 0.15 },
  { name: 'Salvador', lat: -12.9714, lon: -38.5014, radius: 0.15 },
  { name: 'Recife', lat: -8.0476, lon: -34.877, radius: 0.12 },
  { name: 'Fortaleza', lat: -3.7319, lon: -38.5267, radius: 0.12 },
  { name: 'Manaus', lat: -3.119, lon: -60.0217, radius: 0.15 },
  { name: 'Brasília', lat: -15.7975, lon: -47.8919, radius: 0.2 },
] as const;

export type Fault = 'stuck_on' | 'failing' | 'leaking' | 'battery_drain' | 'pressure_spikes';

export interface SeedOptions {
  devicesPerType: number;
  days: number;
  readingsPerDay: number;
  /** Time of the last reading. */
  end: Date;
  seed: number;
}

export interface GeneratedDevice {
  device: Device;
  faults: Fault[];
}

const FAULT_RATES: Record<DeviceType, [Fault, number][]> = {
  lighting: [
    ['stuck_on', 0.05],
    ['failing', 0.05],
  ],
  water: [
    ['leaking', 0.05],
    ['battery_drain', 0.04],
    ['pressure_spikes', 0.03],
  ],
  gas: [
    ['leaking', 0.03],
    ['battery_drain', 0.04],
    ['pressure_spikes', 0.03],
  ],
};

/** mulberry32: tiny, fast, seedable. */
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    between: (min: number, max: number) => min + next() * (max - min),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T,
  };
}
type Rng = ReturnType<typeof rng>;

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

export function generateDevices(options: SeedOptions): GeneratedDevice[] {
  const r = rng(options.seed);
  const start = new Date(options.end.getTime() - options.days * 86_400_000);
  const out: GeneratedDevice[] = [];
  for (const type of ['lighting', 'water', 'gas'] as const) {
    for (let i = 1; i <= options.devicesPerType; i++) {
      const region = r.pick(REGIONS);
      const faults = FAULT_RATES[type].filter(([, rate]) => r.next() < rate).map(([fault]) => fault);
      const installedAt = new Date(start.getTime() - r.between(200, 2000) * 86_400_000);
      out.push({
        faults,
        device: {
          _id: `${ID_PREFIX[type]}-${String(i).padStart(6, '0')}`,
          type,
          region: region.name,
          location: {
            type: 'Point',
            coordinates: [
              round(region.lon + r.between(-1, 1) * region.radius, 6),
              round(region.lat + r.between(-1, 1) * region.radius, 6),
            ],
          },
          status: r.next() < 0.02 ? 'maintenance' : 'active',
          installedAt,
          lastMaintenanceAt: new Date(installedAt.getTime() + r.between(0, 180) * 86_400_000),
        },
      });
    }
  }
  return out;
}

/** Local hour (UTC-3, no daylight saving) for day/night behaviour. */
const localHour = (t: Date) => ((t.getUTCHours() + 21) % 24) + t.getUTCMinutes() / 60;

/** Ambient light: zero at night, a bell between 06:00 and 18:00, peaking around 60 klx. */
function ambientLux(hour: number, r: Rng) {
  if (hour < 6 || hour >= 18) return round(r.between(0, 5));
  return round(Math.sin(((hour - 6) / 12) * Math.PI) * r.between(20_000, 60_000) + r.between(50, 400));
}

/** Household demand curve: morning and evening peaks, near zero at 03:00. */
function demand(hour: number) {
  const morning = Math.exp(-((hour - 7.5) ** 2) / 3);
  const lunch = 0.5 * Math.exp(-((hour - 12.5) ** 2) / 2);
  const evening = 0.9 * Math.exp(-((hour - 19.5) ** 2) / 4);
  return 0.03 + morning + lunch + evening;
}

export function* generateReadings({ device, faults }: GeneratedDevice, options: SeedOptions): Generator<Reading> {
  const r = rng(options.seed ^ hash(device._id));
  const stepH = 24 / options.readingsPerDay;
  const total = options.days * options.readingsPerDay;
  const meta = { deviceId: device._id, type: device.type, region: device.region };
  const has = (f: Fault) => faults.includes(f);

  let counter = r.between(0, 50_000);
  let battery = r.between(70, 100);
  const drainPerDay = has('battery_drain') ? r.between(1.5, 2.5) : r.between(0.01, 0.05);
  const leakStart = Math.floor(r.between(0.1, 0.6) * total);
  const ratedW = r.pick([60, 80, 100, 120]);

  for (let i = 0; i < total; i++) {
    const timestamp = new Date(options.end.getTime() - (total - 1 - i) * stepH * 3_600_000);
    const hour = localHour(timestamp);
    const night = hour < 6 || hour >= 18;

    if (device.type === 'lighting') {
      const lux = ambientLux(hour, r);
      let on = night;
      if (has('stuck_on')) on = true;
      if (has('failing') && night && r.next() < 0.35) on = false;
      if (night && r.next() < 0.01) on = false; // rare glitch anywhere
      const voltageV = round(r.between(215, 225));
      const powerFactor = round(r.between(0.9, 0.97));
      const powerW = on ? round(ratedW * r.between(0.95, 1.05)) : 0;
      counter += powerW * stepH;
      yield {
        timestamp,
        meta,
        on,
        luxAmbient: lux,
        voltageV,
        currentA: round(powerW / (voltageV * powerFactor), 3),
        powerW,
        powerFactor,
        energyWh: round(counter),
        temperatureC: round(r.between(18, 30) + (on ? 6 : 0)),
      };
      continue;
    }

    const leaking = has('leaking') && i >= leakStart;
    battery = Math.max(0, battery - drainPerDay * (stepH / 24));
    const spike = has('pressure_spikes') && r.next() < 0.04;

    if (device.type === 'water') {
      // About 500 L a day per household; a leak adds a steady 0.4 to 1.2 L/min, day and night.
      const flowLpm = round(demand(hour) * r.between(0.6, 1.4) + (leaking ? r.between(0.4, 1.2) : 0));
      counter += flowLpm * 60 * stepH;
      yield {
        timestamp,
        meta,
        volumeL: round(counter),
        flowLpm,
        pressureBar: round(spike ? r.between(7.5, 9) : r.between(2.8, 3.8)),
        temperatureC: round(r.between(19, 25)),
        batteryPct: round(battery, 1),
        leak: leaking ? r.next() < 0.85 : r.next() < 0.003,
      };
    } else {
      const flowM3h = round(demand(hour) * r.between(0.05, 0.25) + (leaking ? r.between(0.08, 0.15) : 0), 4);
      counter += flowM3h * stepH;
      yield {
        timestamp,
        meta,
        volumeM3: round(counter, 4),
        flowM3h,
        pressureMbar: round(spike ? r.between(32, 40) : r.between(20, 23)),
        temperatureC: round(r.between(20, 26)),
        batteryPct: round(battery, 1),
        leak: leaking ? r.next() < 0.85 : r.next() < 0.002,
      };
    }
  }
}

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
