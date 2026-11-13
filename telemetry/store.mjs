import pg from "pg";

/**
 * Runs go to one table. Each row keeps the validated payload and the day it arrived, nothing
 * else: no IP address, no headers, no time of day, so two rows cannot be linked to one machine.
 */
export async function createPostgresStore(connectionString) {
  const pool = new pg.Pool({ connectionString, max: 5 });
  await pool.query(`CREATE TABLE IF NOT EXISTS runs (
    id bigserial PRIMARY KEY,
    received_on date NOT NULL DEFAULT current_date,
    payload jsonb NOT NULL
  )`);
  return {
    async insert(payload) {
      await pool.query("INSERT INTO runs (payload) VALUES ($1)", [payload]);
    },
    async close() {
      await pool.end();
    },
  };
}
