import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Db } from 'mongodb';
import type { Logger } from 'pino';
import { z } from 'zod';
import { SCHEMA_DOC } from './schema-doc.js';
import { registerTools } from './tools.js';

export const SERVER_INFO = { name: 'smart-city-iot', version: '2.0.0' };

export function createServer(db: Db, logger: Logger) {
  const server = new McpServer(SERVER_INFO, {
    instructions:
      'Read-only access to a smart city IoT platform: street lights, water and gas meters, with hourly readings. ' +
      'Start with city_dashboard or list_regions. Time windows default to the latest data in the database. ' +
      'The smartcity://schema resource explains every field and unit.',
  });

  registerTools(server, db, logger);

  server.registerResource(
    'schema',
    'smartcity://schema',
    {
      title: 'Data model and units',
      description: 'Collections, fields, units and the rules the analytics use',
      mimeType: 'text/markdown',
    },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: SCHEMA_DOC }] }),
  );

  server.registerPrompt(
    'city_report',
    {
      title: 'City operations report',
      description: 'A short operations report for the city or one region, with priorities for the field team',
      argsSchema: { region: z.string().optional(), days: z.string().optional() },
    },
    ({ region, days }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              `Write an operations report for ${region ? `the ${region} region` : 'the whole city'} covering the last ${days ?? '7'} days of data.`,
              'Use city_dashboard, regional_summary, detect_leaks (water and gas), device_health, predict_maintenance and energy_efficiency.',
              'Structure: 1) headline numbers, 2) safety first: gas leaks, 3) water leaks, 4) street lighting, 5) maintenance plan for the next 7 days as a table with device, region and action.',
              'Be specific: device ids, regions, numbers with units. Keep it under one page.',
            ].join('\n'),
          },
        },
      ],
    }),
  );

  return server;
}
