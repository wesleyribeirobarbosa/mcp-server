<img src=".github/banner.svg" width="100%" alt="mcp-server: an MCP server that lets AI assistants query and analyse street lighting, water and gas meters stored in MongoDB.">

<p>
  <a href="https://github.com/wesleyribeirobarbosa/mcp-server/actions/workflows/ci.yml"><img src="https://github.com/wesleyribeirobarbosa/mcp-server/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <img src="https://img.shields.io/badge/MCP-stdio-05f5ff" alt="MCP over stdio">
  <img src="https://img.shields.io/badge/MongoDB-time%20series-47a248?logo=mongodb&logoColor=white" alt="MongoDB time series">
  <img src="https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white" alt="TypeScript strict">
  <img src="https://img.shields.io/badge/license-MIT-9a98a8" alt="MIT license">
</p>

# Smart city MCP server

A [Model Context Protocol](https://modelcontextprotocol.io) server that gives an AI assistant (Claude, GitHub Copilot, Cursor and other MCP clients) read-only access to a smart city IoT platform: **street lights, water meters and gas meters**, with hourly telemetry in MongoDB.

Ask in plain language and the assistant picks the tools:

> _"Are there gas leaks right now?"_ · _"Which region used the most water this week?"_ · _"Which street lights are on during the day?"_ · _"Plan the field team's visits for the next 7 days."_

Every tool does the heavy lifting inside MongoDB and returns a **small, precise answer** (under 2 KB, under a second on 430,000 readings), so the model reasons over results instead of drowning in raw rows.

## What's inside

|                      |                                                                                                                                               |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **12 tools**         | discovery, raw readings, consumption, leaks, anomalies, device health, maintenance forecast, lighting efficiency, regional and city overviews |
| **1 resource**       | `smartcity://schema`: fields, units and the rules behind every number                                                                         |
| **1 prompt**         | `city_report`: a one-page operations report for the city or a region                                                                          |
| **Synthetic city**   | a seeder that builds 600 devices and 30 days of hourly data in about 2 seconds, with real problems planted in it                              |
| **Proven analytics** | end-to-end tests through the MCP protocol check that each tool finds exactly the planted faults                                               |
| **Safe by design**   | read-only tools (annotated as such), a read-only database user, input validated with Zod, bad input returned as errors the model can fix      |

## Tools

| Tool                  | What it answers                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------- |
| `city_dashboard`      | Everything at a glance: fleet, consumption, lighting, leaks, upcoming maintenance, top alerts (gas first)     |
| `list_regions`        | Regions, device counts and the date range of the data                                                         |
| `list_devices`        | Devices by type, region or status, as a list or as GeoJSON for maps                                           |
| `get_device`          | One device and its latest reading                                                                             |
| `get_readings`        | Raw readings of one device in a window                                                                        |
| `get_consumption`     | kWh / m³ by region, device or day, from cumulative counters (last minus first, never a sum of counters)       |
| `detect_leaks`        | Water or gas meters with persistent leak flags, with night flow (01:00 to 05:00) as evidence                  |
| `detect_anomalies`    | Readings far from each device's own normal (z-score per device) for a chosen metric                           |
| `device_health`       | Score 0 to 100 per device with the reasons: lamps off at night or on by day, leaks, low battery, missing data |
| `predict_maintenance` | Batteries reaching 15% within the horizon (linear trend) and lamps failing at night                           |
| `energy_efficiency`   | Street lighting energy, hours on, energy wasted in daylight, power factor                                     |
| `regional_summary`    | One row per region to compare consumption, leaks and lighting availability                                    |

Time windows are optional ISO 8601 dates. Without them, a window **ends at the latest reading in the database**, not at "now", so data seeded last month still answers.

## How it works

```mermaid
flowchart LR
    user([You]) --> client["MCP client<br/>Claude, Copilot, Cursor"]
    client <-->|"stdio · JSON-RPC"| server

    subgraph server["smart-city MCP server"]
        tools["12 tools · schema resource · report prompt"]
        analytics["analytics<br/>aggregation pipelines"]
        tools --> analytics
    end

    analytics -->|read-only user| mongo[("MongoDB<br/>devices + readings<br/>(time series)")]
```

```text
src/
├── index.ts            stdio entry: config, MongoDB, server, shutdown (logs go to stderr)
├── config.ts           MONGO_URI, MONGO_DB, LOG_LEVEL validated with Zod
├── model.ts            device and reading types, units, counters, metrics per type
├── db.ts               collections and indexes (readings is a time series collection)
├── analytics/          one module per question, plain functions over a Db
├── mcp/                tool, resource and prompt registration
└── seed/               deterministic city generator and the seed CLI
test/                   the whole server through an in-memory MCP transport and a real mongod
```

## Quick start

Requires Node.js 22+ and a MongoDB (5.0 or newer, for time series collections).

```bash
npm install
docker compose up -d                                            # MongoDB with a read-only user
MONGO_URI=mongodb://admin:admin@localhost:27017 npm run seed    # 600 devices, 30 days, hourly
npm run build
```

Try it in the [MCP Inspector](https://github.com/modelcontextprotocol/inspector):

```bash
MONGO_URI=mongodb://mcp_reader:mcp_reader@localhost:27017/?authSource=admin npm run inspect
```

### Connect your assistant

**Claude Code**

```bash
claude mcp add smart-city \
  -e MONGO_URI="mongodb://mcp_reader:mcp_reader@localhost:27017/?authSource=admin" \
  -- node /absolute/path/to/mcp-server/dist/index.js
```

**Claude Desktop** (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "smart-city": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-server/dist/index.js"],
      "env": { "MONGO_URI": "mongodb://mcp_reader:mcp_reader@localhost:27017/?authSource=admin" }
    }
  }
}
```

**VS Code (Copilot agent mode)** and **Cursor**: open this folder; [`.vscode/mcp.json`](.vscode/mcp.json) and [`.cursor/mcp.json`](.cursor/mcp.json) are already set up.

**Docker**: `docker build -t smart-city-mcp .` then use `docker run -i --rm -e MONGO_URI=... smart-city-mcp` as the command.

## Configuration

| Variable    | Default                     |                                                        |
| ----------- | --------------------------- | ------------------------------------------------------ |
| `MONGO_URI` | `mongodb://localhost:27017` | a user with the `read` role is enough                  |
| `MONGO_DB`  | `smart_city`                |                                                        |
| `LOG_LEVEL` | `info`                      | logs go to stderr; stdout is reserved for the protocol |

The seeder takes `--devices` (per type, default 200), `--days` (30), `--per-day` (24) and `--seed` (42): `npm run seed -- --devices 50 --days 7`.

## The data

Two collections. `devices` holds each device with its region, GeoJSON location and status. `readings` is a MongoDB **time series** collection with one reading per device per hour:

| Type     | Metrics                                                                                                   |
| -------- | --------------------------------------------------------------------------------------------------------- |
| lighting | `on`, `luxAmbient`, `voltageV`, `currentA`, `powerW`, `powerFactor`, `energyWh` (counter), `temperatureC` |
| water    | `volumeL` (counter), `flowLpm`, `pressureBar`, `temperatureC`, `batteryPct`, `leak`                       |
| gas      | `volumeM3` (counter), `flowM3h`, `pressureMbar`, `temperatureC`, `batteryPct`, `leak`                     |

The seeder follows real patterns (lights on from dusk to dawn, daylight curve, morning and evening demand peaks) and plants problems on a few devices: **lights stuck on** in daylight, **lamps failing** at night, **water and gas leaks** with steady night flow, **batteries draining** fast, **pressure spikes**. Same seed, same city, which is what lets the tests assert exact answers.

## Testing

```bash
npm test         # starts a real mongod, seeds a small city, talks MCP to the server
npm run check    # typecheck + lint + format + tests, what CI runs
```

The suite connects a real MCP client to the server over an in-memory transport and checks, among other things, that `detect_leaks` returns exactly the leaking meters, `energy_efficiency` exactly the lights stuck on, `predict_maintenance` exactly the draining batteries and failing lamps, and that consumption matches the generator to the decimal.

## License

[MIT](LICENSE)
