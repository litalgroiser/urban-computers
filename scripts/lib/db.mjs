import pg from 'pg';

// TARGET_DB_URL lets tests point at a throwaway database. Otherwise Supabase from .env.
export async function connect() {
  const url = process.env.TARGET_DB_URL || process.env.SUPABASE_DB_URL;
  if (!url) throw new Error('SUPABASE_DB_URL is empty. Paste the Session pooler address into .env');
  const local = ['127.0.0.1', 'localhost'].includes(new URL(url).hostname);
  // Supabase signs with its own CA. Certificate verification is settled when the real project is connected.
  const client = new pg.Client({ connectionString: url, ssl: local ? false : { rejectUnauthorized: true } });
  await client.connect();
  return client;
}

export async function transaction(client, work) {
  await client.query('begin');
  try {
    const result = await work();
    await client.query('commit');
    return result;
  } catch (e) {
    await client.query('rollback');
    throw e;
  }
}
