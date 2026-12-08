/* global db */ // mongosh provides `db`
// Runs once, when the volume is created. The MCP server only needs to read.
db.getSiblingDB('admin').createUser({
  user: 'mcp_reader',
  pwd: 'mcp_reader',
  roles: [{ role: 'read', db: 'smart_city' }],
});
