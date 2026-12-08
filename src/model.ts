/** The data model: one `devices` collection and one `readings` time series collection. */

export const DEVICE_TYPES = ['lighting', 'water', 'gas'] as const;
export type DeviceType = (typeof DEVICE_TYPES)[number];

export const METER_TYPES = ['water', 'gas'] as const;
export type MeterType = (typeof METER_TYPES)[number];

/** Local time zone of the city, used for day/night logic. */
export const TIME_ZONE = 'America/Sao_Paulo';

export interface Device {
  _id: string; // LIGHT-000001, WATER-000001, GAS-000001
  type: DeviceType;
  region: string;
  location: { type: 'Point'; coordinates: [longitude: number, latitude: number] };
  status: 'active' | 'maintenance' | 'inactive';
  installedAt: Date;
  lastMaintenanceAt: Date;
}

export interface ReadingMeta {
  deviceId: string;
  type: DeviceType;
  region: string;
}

/** Street light. `energyWh` is a cumulative counter. */
export interface LightingMetrics {
  on: boolean;
  luxAmbient: number;
  voltageV: number;
  currentA: number;
  powerW: number;
  powerFactor: number;
  energyWh: number;
  temperatureC: number;
}

/** Water meter. `volumeL` is a cumulative counter. */
export interface WaterMetrics {
  volumeL: number;
  flowLpm: number;
  pressureBar: number;
  temperatureC: number;
  batteryPct: number;
  leak: boolean;
}

/** Gas meter. `volumeM3` is a cumulative counter. */
export interface GasMetrics {
  volumeM3: number;
  flowM3h: number;
  pressureMbar: number;
  temperatureC: number;
  batteryPct: number;
  leak: boolean;
}

export type Reading = { timestamp: Date; meta: ReadingMeta } & Partial<LightingMetrics & WaterMetrics & GasMetrics>;

/** Cumulative counter per type, and how to turn it into the unit we report. */
export const COUNTERS: Record<DeviceType, { field: string; unit: string; factor: number }> = {
  lighting: { field: 'energyWh', unit: 'kWh', factor: 1 / 1000 },
  water: { field: 'volumeL', unit: 'm3', factor: 1 / 1000 },
  gas: { field: 'volumeM3', unit: 'm3', factor: 1 },
};

/** Numeric metrics that make sense for anomaly detection, per type. */
export const METRICS: Record<DeviceType, readonly string[]> = {
  lighting: ['powerW', 'voltageV', 'currentA', 'powerFactor', 'temperatureC'],
  water: ['flowLpm', 'pressureBar', 'temperatureC'],
  gas: ['flowM3h', 'pressureMbar', 'temperatureC'],
};

export const ID_PREFIX: Record<DeviceType, string> = { lighting: 'LIGHT', water: 'WATER', gas: 'GAS' };

export function typeOfDevice(deviceId: string): DeviceType | null {
  const prefix = deviceId.split('-')[0];
  return DEVICE_TYPES.find((t) => ID_PREFIX[t] === prefix) ?? null;
}
