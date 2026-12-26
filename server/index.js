'use strict';

const config = require('./config');
const { createApp } = require('./app');

async function main() {
  const ctx = createApp();
  const addr = await ctx.start(config.port, config.host);
  const port = typeof addr === 'object' && addr ? addr.port : config.port;

  console.log('');
  console.log('  Krikbuzz Live is running!');
  console.log(`  - HTTP API & Web Client : http://localhost:${port}`);
  console.log(`  - WebSocket Hub         : ws://localhost:${port}/ws?matchId=demo&since=0`);
  console.log(`  - Instance ID           : ${ctx.hub.instanceId} (pubsub: ${ctx.hub.pubsubMode})`);
  console.log(`  - LLM Provider          : ${config.hasLlmKey ? 'enabled' : 'grounded fallback (no API key set)'}`);
  console.log(`  - Demo Simulator        : ${config.autoStartSimulator ? `running every ${config.demoBallIntervalMs}ms` : 'paused'}`);
  console.log(`  - Seeded Admin Login    : ${config.adminEmail}`);
  console.log('');

  const shutdown = async (signal) => {
    console.log(`\nReceived ${signal}, shutting down gracefully...`);
    await ctx.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
