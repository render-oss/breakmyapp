const http = require('node:http');
const path = require('node:path');
const { createDatabase } = require('./src/db');
const { createApp } = require('./src/app');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'taskline.db');

const db = createDatabase(DB_PATH);
const app = createApp(db);
const server = http.createServer(app);

server.listen(PORT, HOST, () => {
  console.log(`Taskline running at http://localhost:${PORT}`);
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
