// Loads credentials and workflows into the local n8n and publishes them. Secrets go from .env through stdin and are never printed.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const env = (name) => { if (!process.env[name]) throw new Error(`${name} is missing in .env`); return process.env[name]; };
const n8n = (args, input) => {
  const r = spawnSync('docker', ['compose', 'exec', '-T', 'n8n', 'n8n', ...args], { input, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`n8n ${args[0]} failed: ${(r.stderr || r.stdout).slice(-600)}`);
};
const db = new URL(env('SUPABASE_DB_URL'));
const credentials = [
  { id: 'urbanPostgres000', name: 'Urban Postgres', type: 'postgres', data: { host: db.hostname, port: Number(db.port), database: db.pathname.slice(1),
    user: db.username.replace(/^postgres/, 'urban_app'), password: env('URBAN_APP_DB_PASSWORD'), maxConnections: 5,
    allowUnauthorizedCerts: false, ssl: 'require', caCertificate: fs.readFileSync('supabase/ca.crt', 'utf8') } },
  { id: 'urbanWooApi00000', name: 'Urban WooCommerce API', type: 'httpBasicAuth', data: { user: env('WC_API_KEY'), password: env('WC_API_SECRET') } },
  { id: 'urbanWebhookKey0', name: 'Urban webhook secret', type: 'crypto', data: { hmacSecret: env('WC_WEBHOOK_SECRET') } },
  { id: 'urbanMailpit0000', name: 'Urban Mailpit', type: 'smtp', data: { user: '', password: '', host: 'mail', port: 1025, secure: false, disableStartTls: true } },
];
n8n(['import:credentials', '--input=/dev/stdin'], JSON.stringify(credentials));
const files = fs.readdirSync('n8n/workflows').filter((f) => f.endsWith('.json')).sort();
const workflows = files.map((f) => JSON.parse(fs.readFileSync(`n8n/workflows/${f}`, 'utf8')));
n8n(['import:workflow', '--input=/dev/stdin'], JSON.stringify(workflows));
// The error workflow first, then the shared one, because the others point at them
for (const w of [...workflows].sort((a, b) => Number(b.name.startsWith('99')) - Number(a.name.startsWith('99')) || a.name.localeCompare(b.name)))
  n8n(['publish:workflow', `--id=${w.id}`]);
spawnSync('docker', ['compose', 'restart', '-t', '5', 'n8n'], { stdio: 'ignore' });
for (let i = 0; ; i++) {
  try { if ((await fetch('http://127.0.0.1:5678/healthz/readiness')).ok) break; } catch { /* still starting */ }
  if (i > 60) throw new Error('n8n did not come back');
  await new Promise((r) => setTimeout(r, 1000));
}
console.log(`n8n: ${credentials.length} credentials, ${workflows.length} workflows published`);
