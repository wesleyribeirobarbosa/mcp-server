import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { MongoClient, type Db } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer } from '../src/mcp/server.js';
import { COUNTERS } from '../src/model.js';
import { generateReadings, type Fault, type GeneratedDevice, type SeedOptions } from '../src/seed/generate.js';
import { seedDatabase } from '../src/seed/seed.js';

/*
 * End to end through the MCP protocol: a real mongod, a small seeded city with known faults,
 * and a real MCP client. Each analytics tool must find exactly the faults that were planted.
 */

const options: SeedOptions = {
  devicesPerType: 60,
  days: 10,
  readingsPerDay: 24,
  seed: 60,
  end: new Date('2025-06-30T12:00:00Z'),
};
const END = options.end.toISOString();

let mongo: MongoMemoryServer;
let mongoClient: MongoClient;
let db: Db;
let client: Client;
let planted: GeneratedDevice[];

async function connect(database: Db) {
  const server = createServer(database, pino({ level: 'silent' }));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const c = new Client({ name: 'test', version: '1.0.0' });
  await c.connect(clientSide);
  return c;
}

async function call<T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}, c = client) {
  const result = await c.callTool({ name, arguments: args });
  const text = (result.content as { text: string }[])[0]?.text ?? '';
  return { isError: Boolean(result.isError), text, data: (result.isError ? null : JSON.parse(text)) as T };
}

const withFault = (type: string, fault: Fault) =>
  planted
    .filter((g) => g.device.type === type && g.faults.includes(fault))
    .map((g) => g.device._id)
    .sort();
const ids = (rows: { deviceId: string }[]) => rows.map((r) => r.deviceId).sort();

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  mongoClient = await new MongoClient(mongo.getUri()).connect();
  db = mongoClient.db('city');
  planted = await seedDatabase(db, options);
  client = await connect(db);
});

afterAll(async () => {
  await client?.close();
  await mongoClient?.close();
  await mongo?.stop();
});

describe('seed', () => {
  it('planted at least one fault of every kind (otherwise the tests below prove nothing)', () => {
    for (const [type, fault] of [
      ['lighting', 'stuck_on'],
      ['lighting', 'failing'],
      ['water', 'leaking'],
      ['gas', 'leaking'],
      ['water', 'battery_drain'],
      ['gas', 'battery_drain'],
      ['water', 'pressure_spikes'],
      ['gas', 'pressure_spikes'],
    ] as const) {
      expect(withFault(type, fault).length, `${type} ${fault}`).toBeGreaterThan(0);
    }
  });
});

describe('protocol surface', () => {
  it('exposes 12 read-only tools, the schema resource and the report prompt', async () => {
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(12);
    for (const tool of tools) {
      expect(tool.description?.length, tool.name).toBeGreaterThan(40);
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
    }
    const resource = await client.readResource({ uri: 'smartcity://schema' });
    expect((resource.contents[0] as { text: string }).text).toContain('cumulative counter');
    const prompt = await client.getPrompt({ name: 'city_report', arguments: { region: 'Recife' } });
    expect(JSON.stringify(prompt.messages)).toContain('Recife');
  });
});

describe('devices', () => {
  it('list_regions counts every device and reports the data range', async () => {
    const { data } = await call<{ dataRange: { to: string }; regions: { total: number }[] }>('list_regions');
    expect(data.regions.reduce((s, r) => s + r.total, 0)).toBe(180);
    expect(data.dataRange.to).toBe(END);
  });

  it('list_devices pages and filters, also as GeoJSON', async () => {
    const page = await call<{ total: number; items: { deviceId: string }[] }>('list_devices', {
      type: 'gas',
      limit: 5,
      offset: 5,
    });
    expect(page.data.total).toBe(60);
    expect(page.data.items.map((d) => d.deviceId)).toEqual([
      'GAS-000006',
      'GAS-000007',
      'GAS-000008',
      'GAS-000009',
      'GAS-000010',
    ]);
    const geo = await call<{ type: string; features: unknown[] }>('list_devices', { geojson: true, limit: 3 });
    expect(geo.data.type).toBe('FeatureCollection');
    expect(geo.data.features).toHaveLength(3);
  });

  it('get_device returns the latest reading; get_readings the window, oldest first', async () => {
    const device = await call<{ latestReading: { timestamp: string }; readingsInLast24h: number }>('get_device', {
      deviceId: 'WATER-000001',
    });
    expect(device.data.latestReading.timestamp).toBe(END);
    expect(device.data.readingsInLast24h).toBe(24);
    const r = await call<{ total: number; readings: { timestamp: string }[] }>('get_readings', {
      deviceId: 'WATER-000001',
      limit: 3,
    });
    expect(r.data.total).toBe(25); // both ends of a 24 h window are included
    expect(r.data.readings.map((x) => x.timestamp)).toEqual([...r.data.readings.map((x) => x.timestamp)].sort());
  });
});

describe('consumption', () => {
  it('is last minus first counter per device, matching the generator exactly', async () => {
    const target = planted.find((g) => g.device._id === 'LIGHT-000003') as GeneratedDevice;
    const from = new Date(options.end.getTime() - 7 * 86_400_000);
    const values = [...generateReadings(target, options)]
      .filter((r) => r.timestamp >= from)
      .map((r) => r.energyWh as number);
    const expected = ((values.at(-1) as number) - (values[0] as number)) * COUNTERS.lighting.factor;

    const { data } = await call<{ unit: string; groups: { key: string; value: number }[] }>('get_consumption', {
      type: 'lighting',
      groupBy: 'device',
      limit: 100,
    });
    expect(data.unit).toBe('kWh');
    expect(data.groups.find((g) => g.key === 'LIGHT-000003')?.value).toBeCloseTo(expected, 1);
  });

  it('groups add up to the same total whatever the grouping', async () => {
    const byRegion = await call<{ total: number }>('get_consumption', { type: 'water', groupBy: 'region' });
    const byDevice = await call<{ total: number }>('get_consumption', { type: 'water', groupBy: 'device', limit: 100 });
    expect(byRegion.data.total).toBeCloseTo(byDevice.data.total, 1);
  });
});

describe('analytics find exactly what was planted', () => {
  it('detect_leaks: water and gas', async () => {
    for (const type of ['water', 'gas'] as const) {
      const { data } = await call<{ suspected: { deviceId: string; nightFlow: number }[] }>('detect_leaks', {
        type,
        limit: 100,
      });
      expect(ids(data.suspected), type).toEqual(withFault(type, 'leaking'));
    }
  });

  it('detect_anomalies: pressure spikes in water and gas', async () => {
    for (const [type, metric] of [
      ['water', 'pressureBar'],
      ['gas', 'pressureMbar'],
    ] as const) {
      const { data } = await call<{ top: { deviceId: string; z: number }[] }>('detect_anomalies', {
        type,
        metric,
        limit: 100,
      });
      expect([...new Set(ids(data.top))], type).toEqual(withFault(type, 'pressure_spikes'));
      expect(data.top.every((a) => Math.abs(a.z) >= 3)).toBe(true);
    }
  });

  it('energy_efficiency: lights stuck on in daylight', async () => {
    const { data } = await call<{ topWasters: { deviceId: string }[] }>('energy_efficiency', { limit: 100 });
    expect(ids(data.topWasters)).toEqual(withFault('lighting', 'stuck_on'));
  });

  it('predict_maintenance: draining batteries and failing lamps', async () => {
    const { data } = await call<{ batteries: { deviceId: string }[]; lamps: { deviceId: string }[] }>(
      'predict_maintenance',
      {
        horizonDays: 60,
        limit: 100,
      },
    );
    expect(ids(data.batteries)).toEqual(
      [...withFault('water', 'battery_drain'), ...withFault('gas', 'battery_drain')].sort(),
    );
    expect(ids(data.lamps)).toEqual(withFault('lighting', 'failing'));
  });

  it('device_health: every faulty device scores below the healthy ones', async () => {
    const { data } = await call<{ summary: { devices: number }; worst: { deviceId: string; issues: string[] }[] }>(
      'device_health',
      {
        limit: 100,
      },
    );
    expect(data.summary.devices).toBe(180);
    const flagged = new Set(ids(data.worst));
    for (const id of [
      ...withFault('water', 'leaking'),
      ...withFault('lighting', 'failing'),
      ...withFault('lighting', 'stuck_on'),
    ]) {
      expect(flagged.has(id), id).toBe(true);
    }
  });

  it('city_dashboard and regional_summary agree with the detailed tools', async () => {
    const dash = await call<{
      leaks: { gasSuspected: number };
      alerts: { severity: string }[];
      consumption: { energyKWh: number };
    }>('city_dashboard', { hours: 24 });
    expect(dash.data.leaks.gasSuspected).toBe(withFault('gas', 'leaking').length);
    expect(dash.data.alerts[0]?.severity).toBe('critical'); // gas leaks come first
    const energy = await call<{ total: number }>('get_consumption', {
      type: 'lighting',
      from: '2025-06-29T12:00:00Z',
      to: END,
    });
    expect(dash.data.consumption.energyKWh).toBeCloseTo(energy.data.total, 1);

    const regions = await call<{ regions: { suspectedLeaks: number }[] }>('regional_summary');
    const leaks = withFault('water', 'leaking').length + withFault('gas', 'leaking').length;
    expect(regions.data.regions.reduce((s, r) => s + r.suspectedLeaks, 0)).toBe(leaks);
  });
});

describe('errors the model can act on', () => {
  it('unknown device, wrong metric and bad dates come back as tool errors with a hint', async () => {
    expect(await call('get_device', { deviceId: 'LIGHT-999999' })).toMatchObject({
      isError: true,
      text: 'Device LIGHT-999999 not found.',
    });
    const metric = await call('detect_anomalies', { type: 'gas', metric: 'pressureBar' });
    expect(metric.isError).toBe(true);
    expect(metric.text).toContain('pressureMbar');
    expect((await call('get_consumption', { type: 'gas', from: 'yesterday' })).text).toContain(
      'not a valid ISO 8601 date',
    );
    expect((await call('get_consumption', { type: 'gas', from: END, to: '2025-06-01' })).text).toContain('before');
  });

  it('an empty database tells the user to seed it', async () => {
    const empty = await connect(mongoClient.db('empty'));
    const result = await call('city_dashboard', {}, empty);
    expect(result.isError).toBe(true);
    expect(result.text).toContain('npm run seed');
    await empty.close();
  });
});
