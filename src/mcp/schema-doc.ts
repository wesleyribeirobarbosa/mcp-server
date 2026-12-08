export const SCHEMA_DOC = `# Smart city IoT data model

## devices
| field | type | notes |
| --- | --- | --- |
| _id | string | LIGHT-000001, WATER-000001, GAS-000001 |
| type | lighting, water, gas | |
| region | string | city region |
| location | GeoJSON Point | [longitude, latitude] |
| status | active, maintenance, inactive | |
| installedAt, lastMaintenanceAt | date | |

## readings (MongoDB time series, one per device per hour)
Every reading has \`timestamp\` and \`meta: { deviceId, type, region }\`.

**lighting**: on (bool), luxAmbient (lx), voltageV, currentA, powerW, powerFactor, energyWh (cumulative counter), temperatureC
**water**: volumeL (cumulative counter), flowLpm (L/min), pressureBar, temperatureC, batteryPct, leak (bool)
**gas**: volumeM3 (cumulative counter), flowM3h (m3/h), pressureMbar, temperatureC, batteryPct, leak (bool)

## Rules the analytics use
- Consumption = last counter value minus first in the window, per device. Reported as kWh (energy) and m3 (water, gas).
- Night = ambient light below 50 lx (lights should be on). Daylight = 1000 lx or more (lights should be off).
- Suspected leak = 20% or more of a meter's readings flag a leak; night flow (01:00 to 05:00 local) is reported as evidence.
- Anomaly = a reading at least N standard deviations from that device's own mean in the window.
- Battery forecast = linear trend over the last 14 days; a visit is due at 15%.
- Local time zone: America/Sao_Paulo.
`;
