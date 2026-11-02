const mysql = require('mysql2/promise');
require('dotenv').config();
async function testConnection() {
  console.log(`Testing connection for user '${process.env.DB_USER}' to DB '${process.env.DB_NAME}'...`);
  try {
    const connection = await mysql.createConnection({
      host: process.env.DB_HOST || '127.0.0.1',
      user: process.env.DB_USER || 'root',
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME || 'airisdrop',
      port: process.env.DB_PORT || 3306
    });
    console.log('DB AUTH SUCCESS: Connection established cleanly!');
    const [rows] = await connection.execute('SHOW TABLES;');
    console.log('Tables found:', rows.map(r => Object.values(r)[0]));
    await connection.end();
  } catch (err) {
    console.error('DB AUTH FAILED:', err.message);
  }
}
testConnection();
