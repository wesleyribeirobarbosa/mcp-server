#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { MongoClient } from 'mongodb';
import { pino } from 'pino';
import { loadConfig } from './config.js';
import { readings } from './db.js';
import { createServer } from './mcp/server.js';

/*
 * stdio transport: stdout carries the protocol, so every log line goes to stderr
 * (MCP clients show it in their server logs).
 */
const config = loadConfig();
const logger = pino({ level: config.LOG_LEVEL }, pino.destination(2));

const client = new MongoClient(config.MONGO_URI, { serverSelectionTimeoutMS: 5000 });
try {
  await client.connect();
} catch (error) {
  logger.fatal({ err: error }, `cannot reach MongoDB at ${config.MONGO_URI.replace(/\/\/[^@]*@/, '//***@')}`);
  process.exit(1);
}
const db = client.db(config.MONGO_DB);
if (!(await readings(db).estimatedDocumentCount())) {
  logger.warn(`database "${config.MONGO_DB}" has no readings: run "npm run seed"`);
}

const server = createServer(db, logger);
await server.connect(new StdioServerTransport());
logger.info({ db: config.MONGO_DB }, 'smart-city-iot MCP server ready on stdio');

const shutdown = async () => {
  await server.close();
  await client.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.stdin.on('close', shutdown);
