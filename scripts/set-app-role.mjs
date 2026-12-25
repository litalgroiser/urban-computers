// Gives the limited database role a login. The password is generated once into .env and never printed.
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { connect } from './lib/db.mjs';

let password = process.env.URBAN_APP_DB_PASSWORD;
if (!password) {
  password = randomBytes(24).toString('hex');
  const env = fs.readFileSync('.env', 'utf8');
  const line = `URBAN_APP_DB_PASSWORD=${password}`;
  fs.writeFileSync('.env', /^URBAN_APP_DB_PASSWORD=.*$/m.test(env)
    ? env.replace(/^URBAN_APP_DB_PASSWORD=.*$/m, line) : `${env.replace(/\n*$/, '\n')}${line}\n`);
}
const admin = await connect();
await admin.query(`alter role urban_app login password ${pg.escapeLiteral(password)}`);
await admin.end();

const url = new URL(process.env.SUPABASE_DB_URL);
url.username = url.username.replace(/^postgres/, 'urban_app');
url.password = password;
process.env.TARGET_DB_URL = url.href;
for (let i = 0; ; i++) {
  try {
    const app = await connect();
    const { rows: [r] } = await app.query(`select current_user as "user", (select count(*)::int from urban.components) as components,
      has_table_privilege('urban.component_prices', 'update') as can_change_prices, has_table_privilege('urban.orders', 'delete') as can_delete_orders`);
    console.log(r);
    await app.end();
    break;
  } catch (e) {
    if (i >= 4) throw e;
    await new Promise((r) => setTimeout(r, 3000)); // the pooler can take a moment to see a new password
  }
}
