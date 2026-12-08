import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Db } from 'mongodb';
import type { Logger } from 'pino';
import { z } from 'zod';
import { detectAnomalies } from '../analytics/anomalies.js';
import { InputError, resolveWindow } from '../analytics/common.js';
import { consumption } from '../analytics/consumption.js';
import { cityDashboard } from '../analytics/dashboard.js';
import { getDevice, getReadings, listDevices, listDevicesGeoJson } from '../analytics/devices.js';
import { energyEfficiency } from '../analytics/efficiency.js';
import { deviceHealth } from '../analytics/health.js';
import { detectLeaks } from '../analytics/leaks.js';
import { predictMaintenance } from '../analytics/maintenance.js';
import { listRegions, regionalSummary } from '../analytics/regions.js';
import { DEVICE_TYPES, METER_TYPES } from '../model.js';

/* Shared input pieces. Every description is written for the model that will call the tool. */
const deviceType = z.enum(DEVICE_TYPES).describe('lighting (street lights), water or gas (meters)');
const region = z
  .string()
  .min(1)
  .optional()
  .describe('Region name exactly as list_regions returns it, e.g. "São Paulo"');
const from = z.string().optional().describe('Window start, ISO 8601 (e.g. 2025-06-01 or 2025-06-01T00:00:00Z)');
const to = z.string().optional().describe('Window end, ISO 8601. Defaults to the latest reading in the database');
const limit = (def: number, max: number) =>
  z.number().int().min(1).max(max).default(def).describe(`Max rows to return (1-${max})`);

const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

export function registerTools(server: McpServer, db: Db, logger: Logger) {
  /** Runs a handler, returns compact JSON, and turns bad input into a tool error the model can read and fix. */
  const run =
    <A>(name: string, handler: (args: A) => Promise<unknown>) =>
    async (args: A): Promise<CallToolResult> => {
      const started = Date.now();
      try {
        const data = await handler(args);
        logger.info({ tool: name, ms: Date.now() - started }, 'tool call');
        return { content: [{ type: 'text', text: JSON.stringify(data) }] };
      } catch (error) {
        if (error instanceof InputError) return { isError: true, content: [{ type: 'text', text: error.message }] };
        logger.error({ tool: name, err: error }, 'tool failed');
        return { isError: true, content: [{ type: 'text', text: `${name} failed: ${(error as Error).message}` }] };
      }
    };

  server.registerTool(
    'list_regions',
    {
      title: 'List regions',
      description:
        'Regions of the city with how many street lights, water and gas meters each has, plus the date range of the stored readings. Call this first to learn valid region names and dates.',
      inputSchema: {},
      annotations: READ_ONLY,
    },
    run('list_regions', () => listRegions(db)),
  );

  server.registerTool(
    'list_devices',
    {
      title: 'List devices',
      description:
        'Pages through devices with their location and status. Set geojson=true to get a GeoJSON FeatureCollection for maps.',
      inputSchema: {
        type: deviceType.optional(),
        region,
        status: z.enum(['active', 'maintenance', 'inactive']).optional(),
        geojson: z.boolean().default(false),
        limit: limit(20, 100),
        offset: z.number().int().min(0).default(0),
      },
      annotations: READ_ONLY,
    },
    run('list_devices', ({ geojson, ...q }) => (geojson ? listDevicesGeoJson(db, q) : listDevices(db, q))),
  );

  server.registerTool(
    'get_device',
    {
      title: 'Get device',
      description: 'One device with its latest reading. Device ids look like LIGHT-000001, WATER-000001, GAS-000001.',
      inputSchema: { deviceId: z.string().min(1) },
      annotations: READ_ONLY,
    },
    run('get_device', ({ deviceId }) => getDevice(db, deviceId)),
  );

  server.registerTool(
    'get_readings',
    {
      title: 'Get readings',
      description:
        'Raw readings of one device in a time window, oldest first. Default window: the last 24 hours of data.',
      inputSchema: { deviceId: z.string().min(1), from, to, limit: limit(48, 500) },
      annotations: READ_ONLY,
    },
    run('get_readings', async ({ deviceId, limit: max, ...w }) =>
      getReadings(db, deviceId, await resolveWindow(db, w, 24), max),
    ),
  );

  server.registerTool(
    'get_consumption',
    {
      title: 'Get consumption',
      description:
        'Energy (kWh), water (m3) or gas (m3) consumed in a window, grouped by region, device or day, largest first (days in order). Computed from cumulative counters. Default window: last 7 days of data.',
      inputSchema: {
        type: deviceType,
        groupBy: z.enum(['region', 'device', 'day']).default('region'),
        region,
        from,
        to,
        limit: limit(20, 100),
      },
      annotations: READ_ONLY,
    },
    run('get_consumption', async ({ type, groupBy, region: r, limit: max, ...w }) =>
      consumption(db, { type, groupBy, region: r, limit: max, window: await resolveWindow(db, w, 7 * 24) }),
    ),
  );

  server.registerTool(
    'detect_leaks',
    {
      title: 'Detect leaks',
      description:
        'Water or gas meters with a suspected leak: many leak flags and steady flow between 01:00 and 05:00. Gas leaks are safety issues. Default window: last 7 days of data.',
      inputSchema: { type: z.enum(METER_TYPES).default('water'), region, from, to, limit: limit(20, 100) },
      annotations: READ_ONLY,
    },
    run('detect_leaks', async ({ type, region: r, limit: max, ...w }) =>
      detectLeaks(db, { type, region: r, limit: max, window: await resolveWindow(db, w, 7 * 24) }),
    ),
  );

  server.registerTool(
    'detect_anomalies',
    {
      title: 'Detect anomalies',
      description:
        "Readings far from their own device's normal (z-score per device). Metrics: lighting powerW, voltageV, currentA, powerFactor, temperatureC; water flowLpm, pressureBar, temperatureC; gas flowM3h, pressureMbar, temperatureC. Default window: last 7 days of data.",
      inputSchema: {
        type: deviceType,
        metric: z.string().min(1),
        zScore: z.number().min(2).max(10).default(3).describe('How many standard deviations away counts as anomalous'),
        region,
        from,
        to,
        limit: limit(20, 100),
      },
      annotations: READ_ONLY,
    },
    run('detect_anomalies', async ({ type, metric, zScore, region: r, limit: max, ...w }) =>
      detectAnomalies(db, { type, metric, zScore, region: r, limit: max, window: await resolveWindow(db, w, 7 * 24) }),
    ),
  );

  server.registerTool(
    'device_health',
    {
      title: 'Device health',
      description:
        'Health score 0-100 per device with the reasons: lamps off at night or on by day, meter leaks, low battery, missing data. Returns a summary and the worst devices. Default window: last 7 days of data.',
      inputSchema: { type: deviceType.optional(), region, from, to, limit: limit(20, 100) },
      annotations: READ_ONLY,
    },
    run('device_health', async ({ type, region: r, limit: max, ...w }) =>
      deviceHealth(db, { type, region: r, limit: max, window: await resolveWindow(db, w, 7 * 24) }),
    ),
  );

  server.registerTool(
    'predict_maintenance',
    {
      title: 'Predict maintenance',
      description:
        'Field work coming up: meters whose battery trend reaches 15% within the horizon, and street lights failing at night. Trends use the last 14 days of data.',
      inputSchema: { horizonDays: z.number().int().min(1).max(365).default(30), to, limit: limit(20, 100) },
      annotations: READ_ONLY,
    },
    run('predict_maintenance', async ({ horizonDays, to: end, limit: max }) =>
      predictMaintenance(db, { horizonDays, limit: max, window: await resolveWindow(db, { to: end }, 14 * 24) }),
    ),
  );

  server.registerTool(
    'energy_efficiency',
    {
      title: 'Street lighting efficiency',
      description:
        'Street lighting energy use, hours on, energy wasted by lights on in daylight, and power factor. Lists the biggest wasters. Default window: last 7 days of data.',
      inputSchema: { region, from, to, limit: limit(10, 100) },
      annotations: READ_ONLY,
    },
    run('energy_efficiency', async ({ region: r, limit: max, ...w }) =>
      energyEfficiency(db, { region: r, limit: max, window: await resolveWindow(db, w, 7 * 24) }),
    ),
  );

  server.registerTool(
    'regional_summary',
    {
      title: 'Regional summary',
      description:
        'One row per region: energy, water and gas consumption, suspected leaks and street light availability at night. Good for comparing regions. Default window: last 7 days of data.',
      inputSchema: { from, to },
      annotations: READ_ONLY,
    },
    run('regional_summary', async (w) => regionalSummary(db, await resolveWindow(db, w, 7 * 24))),
  );

  server.registerTool(
    'city_dashboard',
    {
      title: 'City dashboard',
      description:
        'The whole city at a glance: fleet status, consumption, lighting, leaks, upcoming maintenance and the most urgent alerts. Start here for a general question.',
      inputSchema: {
        hours: z
          .number()
          .int()
          .min(1)
          .max(24 * 90)
          .default(24)
          .describe('Window length, ending at the latest reading'),
        to,
      },
      annotations: READ_ONLY,
    },
    run('city_dashboard', async ({ hours, to: end }) => cityDashboard(db, await resolveWindow(db, { to: end }, hours))),
  );
}
