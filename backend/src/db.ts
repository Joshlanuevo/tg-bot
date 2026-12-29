import mysql from 'mysql2/promise';
import { config } from './config.js';

const isLocalHost = ['127.0.0.1', 'localhost', '::1'].includes(config.db.host);

/**
 * MySQL 8.4 authenticates with caching_sha2_password, which needs the server's
 * RSA public key over a non-TLS link. Fetching that key unverified is only safe
 * when nothing can sit on the network path, so we allow it for a local dev
 * server and require TLS everywhere else.
 */
export const baseConnectionOptions: mysql.ConnectionOptions = {
  host: config.db.host,
  port: config.db.port,
  user: config.db.user,
  password: config.db.password,
  database: config.db.database,
  ...(config.isProd || !isLocalHost
    ? { ssl: { minVersion: 'TLSv1.2' } }
    : { allowPublicKeyRetrieval: true }),
};

export const pool = mysql.createPool({
  ...baseConnectionOptions,
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  namedPlaceholders: true,
});

export async function pingDb(): Promise<void> {
  const conn = await pool.getConnection();
  try {
    await conn.ping();
  } finally {
    conn.release();
  }
}
