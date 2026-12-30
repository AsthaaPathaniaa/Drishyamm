// Builds an empty database from the migrations and seeds, exactly as a new server does.
// It DROPS the database first, so it only ever touches one ending in "_test".
const { execFileSync } = require('node:child_process');
const path = require('node:path');

module.exports = async () => {
  require('./env');
  const { test: db } = require('../src/config/database');
  if (!/_test$/.test(db.database)) throw new Error(`Refusing to reset "${db.database}": not a test database.`);
  const mysql = require('mysql2/promise');
  const c = await mysql.createConnection({ host: db.host, port: db.port, user: db.username, password: db.password });
  await c.query(`DROP DATABASE IF EXISTS \`${db.database}\``);
  await c.query(`CREATE DATABASE \`${db.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await c.end();
  for (const step of ['db:migrate', 'db:seed:all']) {
    try {
      execFileSync('npx', ['--no-install', 'sequelize-cli', step], { cwd: path.join(__dirname, '..'), env: process.env, stdio: 'pipe' });
    } catch (e) {
      throw new Error(`${step} failed on an empty database:\n${e.stdout}${e.stderr}`);
    }
  }
};
