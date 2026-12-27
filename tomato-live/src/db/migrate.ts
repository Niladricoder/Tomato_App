import { runMigrations, closePool } from './pool.js';

async function main() {
  await runMigrations();
  console.log('Database migrations applied successfully.');
  await closePool();
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
