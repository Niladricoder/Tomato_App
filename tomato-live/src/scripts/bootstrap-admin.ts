import { getEnv } from '../config/env.js';
import { closePool, getPool } from '../db/pool.js';
import { hashPassword } from '../lib/password.js';

async function main(): Promise<void> {
  const env = getEnv();
  const email = env.ADMIN_BOOTSTRAP_EMAIL.trim().toLowerCase();
  const password = env.ADMIN_BOOTSTRAP_PASSWORD;
  if (!email || !password) {
    console.log('Admin bootstrap skipped: ADMIN_BOOTSTRAP_EMAIL and ADMIN_BOOTSTRAP_PASSWORD are unset.');
    return;
  }
  if (password.trim().length < 12 || password.length > 128) {
    throw new Error('ADMIN_BOOTSTRAP_PASSWORD must be between 12 and 128 characters.');
  }

  const pool = getPool();
  const existing = await pool.query<{ role: string }>(
    'SELECT role FROM users WHERE lower(email) = $1 LIMIT 1',
    [email],
  );
  if (existing.rows[0]) {
    if (existing.rows[0].role !== 'admin') {
      throw new Error('The bootstrap email already belongs to a non-admin account.');
    }
    console.log('Admin bootstrap skipped: an admin account with that email already exists.');
    return;
  }

  const passwordHash = await hashPassword(password);
  await pool.query(
    `INSERT INTO users (role, name, email, password_hash, must_change_password)
     VALUES ('admin', 'Administrator', $1, $2, true)`,
    [email, passwordHash],
  );
  console.log(`Initial admin account created for ${email}. Change its password after first login.`);
}

try {
  await main();
} catch (error: unknown) {
    console.error('Admin bootstrap failed:', error);
    process.exitCode = 1;
} finally {
  await closePool();
}
