// Is everything ready for a demo? Reads only, changes nothing. Run the evening before and in the morning.
import { spawnSync } from 'node:child_process';
import { connect } from './lib/db.mjs';
import { SHOP, api, crm } from './lib/shop.mjs';

let bad = 0;
const check = async (name, fix, fn) => {
  try { const note = await fn(); console.log(`ok    ${name}${note ? `: ${note}` : ''}`); } catch (e) { bad++; console.log(`FAIL  ${name}: ${e.message.split('\n')[0]}\n      ${fix}`); }
};
const page = async (url) => { const r = await fetch(url, { signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error(`answered ${r.status}`); };
const need = (ok, message) => { if (!ok) throw new Error(message); };
const START = 'Open Docker Desktop, then run: docker compose up -d';

await check('database', 'Open the project in Supabase. A free project is paused after a week without use', async () => {
  const db = await connect();
  try {
    const { rows: [r] } = await db.query(`select (select count(*)::int from urban.orders) as orders, (select count(*)::int from urban.customers) as customers,
      (select count(*)::int from urban.outbox where sent_at is null and created_at < now() - interval '10 minutes') as stuck,
      (select count(*)::int from urban.events where kind = 'workflow_failed' and happened_at > now() - interval '24 hours') as failures`);
    need(r.customers > 0, 'there are no customers. Run: npm run mock');
    need(r.stuck === 0, `${r.stuck} updates are stuck on the way to the CRM`);
    return `${r.customers} customers, ${r.orders} orders, ${r.failures} workflow failures in the last 24 hours`;
  } finally { await db.end(); }
});
await check('shop', START, () => page(SHOP));
await check('shop API and products', 'npm run shop:setup', async () => { const n = (await api('GET', 'products?per_page=100')).length; need(n >= 13, `only ${n} products`); return `${n} products`; });
await check('shop webhooks are on', 'npm run n8n:setup', async () => {
  const hooks = (await api('GET', 'webhooks?per_page=100')).filter((w) => w.name.startsWith('urban ')); need(hooks.length === 2 && hooks.every((w) => w.status === 'active'), hooks.map((w) => `${w.topic}=${w.status}`).join(', ') || 'missing');
});
await check('n8n', START, () => page('http://127.0.0.1:5678/healthz/readiness'));
await check('n8n listens to orders', 'npm run n8n:setup', async () => { const r = await fetch('http://127.0.0.1:5678/webhook/woo-order', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } }); need(r.status === 401, `expected 401 for an unsigned message, got ${r.status}`); });
await check('email form', 'npm run n8n:setup', () => page('http://127.0.0.1:5678/form/email-to-draft'));
await check('CRM', `${START}, or npm run crm:setup`, async () => `${(await crm('GET', 'Contact?maxSize=1')).total} contacts`);
await check('mailbox', START, () => page('http://127.0.0.1:8025/readyz'));
await check('lab board', 'npm run lab', () => page('http://127.0.0.1:3000'));
await check('queue runner', START, async () => { const r = spawnSync('docker', ['compose', 'ps', '--status', 'running', '--services'], { encoding: 'utf8' }); const up = r.stdout.split(/\s+/); for (const s of ['shop-cron', 'crm-daemon']) need(up.includes(s), `${s} is not running`); });
if (process.env.GEMINI_API_KEY) {
  await check('AI model', 'The rest of the demo works without it. Check the key in AI Studio', async () => {
    const t = Date.now();
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', { method: 'POST', signal: AbortSignal.timeout(30000), headers: { 'x-goog-api-key': process.env.GEMINI_API_KEY, 'content-type': 'application/json', 'Api-Revision': '2026-05-20' }, body: JSON.stringify({ model: 'gemini-3.5-flash-lite', store: false, input: 'Say OK' }) });
    need(r.ok, `answered ${r.status}`); return `${Date.now() - t} ms`;
  });
} else console.log('skip  AI model: GEMINI_API_KEY is empty');
console.log(bad ? `\n${bad} problems` : '\nReady');
process.exit(bad ? 1 : 0);
