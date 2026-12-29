const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const expressPath = path.join(__dirname, 'node_modules', 'express');
if (!fs.existsSync(expressPath)) {
  execSync('npm install', { stdio: 'inherit', cwd: __dirname });
}

require('./server.js');
