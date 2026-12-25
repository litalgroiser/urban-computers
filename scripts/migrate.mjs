// Applies every new file in supabase/migrations, in order, each in its own transaction.
import fs from 'node:fs';
import { connect, transaction } from './lib/db.mjs';

const dir = new URL('../supabase/migrations/', import.meta.url);
const db = await connect();
try {
  await db.query(`create schema if not exists urban;
    create table if not exists urban.schema_migrations (name text primary key, applied_at timestamptz not null default now())`);
  const done = new Set((await db.query('select name from urban.schema_migrations')).rows.map((r) => r.name));
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  let count = 0;
  for (const name of files.filter((f) => !done.has(f))) {
    await transaction(db, async () => {
      await db.query(fs.readFileSync(new URL(name, dir), 'utf8'));
      await db.query('insert into urban.schema_migrations (name) values ($1)', [name]);
    });
    console.log(`applied ${name}`);
    count++;
  }
  console.log(`migrations: ${count} applied, ${files.length - count} already there`);
} finally {
  await db.end();
}
