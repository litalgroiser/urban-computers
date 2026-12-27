// Loads credentials and workflows into the local n8n and publishes them. Secrets go from .env through stdin and are never printed.
import { spawn, spawnSync } from 'node:child_process';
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
  { id: 'urbanCrmApi00000', name: 'Urban CRM API', type: 'httpHeaderAuth', data: { name: 'X-Api-Key', value: env('CRM_API_TOKEN') } },
  { id: 'urbanMailpit0000', name: 'Urban Mailpit', type: 'smtp', data: { user: '', password: '', host: 'mail', port: 1025, secure: false, disableStartTls: true } },
];
// Optional: without this key everything works except 06-email-to-draft, which shows its "not available" page.
// n8n does not publish a workflow whose credential does not exist, so a placeholder is stored.
credentials.push({ id: 'urbanGeminiKey00', name: 'Urban Gemini key', type: 'httpHeaderAuth', data: { name: 'x-goog-api-key', value: process.env.GEMINI_API_KEY || 'missing' } });
if (!process.env.GEMINI_API_KEY) console.log('GEMINI_API_KEY is missing, so 06-email-to-draft cannot read mails yet');
n8n(['import:credentials', '--input=/dev/stdin'], JSON.stringify(credentials));
const files = fs.readdirSync('n8n/workflows').filter((f) => f.endsWith('.json')).sort();
const workflows = files.map((f) => JSON.parse(fs.readFileSync(`n8n/workflows/${f}`, 'utf8')));
// Every form page gets the shop look from n8n/form.css, with the logo and fonts inside it
const data = (type, file) => `data:${type};base64,${fs.readFileSync(file).toString('base64')}`;
const fonts = 'shop/plugins/urban-configurator/assets/fonts';
const marks = { LOGO: data('image/png', 'brand/logo.png'), ASSISTANT_HEBREW: data('font/woff2', `${fonts}/assistant-hebrew.woff2`),
  ASSISTANT_LATIN: data('font/woff2', `${fonts}/assistant-latin.woff2`), RUBIK_HEBREW: data('font/woff2', `${fonts}/rubik-hebrew.woff2`) };
const formCss = fs.readFileSync('n8n/form.css', 'utf8').replace(/__([A-Z_]+)__/g, (m, k) => marks[k] ?? m);
for (const n of workflows.flatMap((w) => w.nodes)) {
  if (['n8n-nodes-base.formTrigger', 'n8n-nodes-base.form'].includes(n.type)) n.parameters.options = { ...n.parameters.options, customCss: formCss };
}
n8n(['import:workflow', '--input=/dev/stdin'], JSON.stringify(workflows));
// n8n publishes a workflow only after everything it points at. Up to three at a time, because each command starts slowly.
const publish = (w) => new Promise((done, fail) => {
  const p = spawn('docker', ['compose', 'exec', '-T', 'n8n', 'n8n', 'publish:workflow', `--id=${w.id}`]);
  let out = '';
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { out += d; });
  p.on('close', (code) => (code === 0 ? done() : fail(new Error(`publishing ${w.name} failed: ${out.slice(-600)}`))));
});
const targets = (w) => [w.settings.errorWorkflow, ...w.nodes.map((n) => n.parameters.workflowId?.value)].filter(Boolean);
const published = new Set();
while (published.size < workflows.length) {
  const ready = workflows.filter((w) => !published.has(w.id) && targets(w).every((t) => published.has(t))).slice(0, 3);
  if (!ready.length) throw new Error('a workflow points at a missing or circular workflow');
  await Promise.all(ready.map(publish));
  ready.forEach((w) => published.add(w.id));
}
spawnSync('docker', ['compose', 'restart', '-t', '5', 'n8n'], { stdio: 'ignore' });
for (let i = 0; ; i++) {
  try { if ((await fetch('http://127.0.0.1:5678/healthz/readiness')).ok) break; } catch { /* still starting */ }
  if (i > 60) throw new Error('n8n did not come back');
  await new Promise((r) => setTimeout(r, 1000));
}
// The shop creates its webhooks paused. n8n is listening now, so they can be turned on.
const hooks = spawnSync('docker', ['compose', 'run', '--rm', '--no-deps', '-T', 'wp', 'urban', 'webhooks_status', 'active'], { encoding: 'utf8' });
if (hooks.status !== 0 || !hooks.stdout.includes('order.created=active')) throw new Error(`The shop webhooks were not turned on. Run npm run shop:setup first. ${hooks.stderr.slice(-300)}`);
console.log(`n8n: ${credentials.length} credentials, ${workflows.length} workflows published`);
