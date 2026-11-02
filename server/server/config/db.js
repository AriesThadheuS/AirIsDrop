'use strict';
// Auto-generated alias — do not add hardcoded credentials here
const dotenv = require('dotenv');
dotenv.config();
const mysql = require('mysql2/promise');

const pool = mysql.createPool({
  host:              process.env.DB_HOST     || 'localhost',
  user:              process.env.DB_USER     || 'root',
  password:          process.env.DB_PASSWORD,       // must be in .env — no fallback
  database:          process.env.DB_NAME     || 'airisdrop',
  port:              parseInt(process.env.DB_PORT || '3306', 10),
  waitForConnections: true,
  connectionLimit:   10,
  queueLimit:        0,
});

module.exports = pool;
