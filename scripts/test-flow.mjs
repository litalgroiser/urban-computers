// End to end: shop -> n8n -> Supabase -> shop and mailbox. Removes only its own test data.
// --offline runs only one test: it stops n8n for a moment, to prove that a lost message is recovered.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { RUN, api, cleanDatabase, Customer } from './lib/shop.mjs';
import { connect } from './lib/db.mjs';

const MAIL = 'http://127.0.0.1:8025/api/v1';
const db = await connect();
const created = new Set();
const wait = async (what, fn, seconds = 45) => {
  for (const end = Date.now() + seconds * 1000; ;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
};
const row = async (id) => (await db.query(`select o.*, (select count(*)::int from urban.builds where order_id = o.id) as builds,
  (select count(*)::int from urban.payments where order_id = o.id) as payments from urban.orders o where woo_order_id = $1`, [id])).rows[0];
const mails = async (number) => (await (await fetch(`${MAIL}/search?query=${encodeURIComponent(`subject:"הזמנה ${number} נעצרה"`)}`)).json()).messages;
const products = Object.fromEntries((await api('GET', 'products?per_page=100')).map((p) => [p.sku, p]));
const items = (list) => list.map(([sku, quantity]) => ({ product_id: products[sku].id, quantity }));
let n = 0;
const billing = () => ({ first_name: 'בדיקה', last_name: `טלפונית ${++n}`, phone: `05299${String(Date.now() % 1000).padStart(3, '0')}${String(n).padStart(2, '0')}`, email: `${RUN}@example.com` });
const repOrder = async (list) => { const o = await api('POST', 'orders', { status: 'processing', billing: billing(), line_items: items(list) }); created.add(o.id); return o; };
const webOrder = async (c) => { const o = (await api('GET', `orders?search=${RUN}&per_page=50&status=any`)).filter((x) => x.billing.email === `${RUN}@example.com` && x.created_via === 'checkout' && !created.has(x.id))[0]; created.add(o.id); return o; };
const n8n = (...a) => spawnSync('docker', ['compose', ...a], { encoding: 'utf8' });

let passed = 0, failed = 0;
const test = async (name, fn) => {
  const t = Date.now();
  try { await fn(); passed++; console.log(`ok   ${name} (${Math.round((Date.now() - t) / 1000)}s)`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}`); }
};

try {
  if (!process.argv.includes('--offline')) await Promise.all([
    test('web order: declined, then approved, one computer in the lab', async () => {
      const c = new Customer(); await c.add('BASE-OFFICE', { 'RAM-16': 1 });
      await c.checkout('declined'); const o = await webOrder();
      const first = await wait('declined order in the database', async () => { const r = await row(o.id); return r?.payments === 1 && r; });
      assert.equal(first.builds, 0); assert.equal(first.deal_status, 'open');
      await c.checkout('approved');
      const r = await wait('released', async () => { const x = await row(o.id); return x?.builds === 1 && x; });
      assert.equal(r.total, '3150.00'); assert.equal(r.payments, 2); assert.equal(r.deal_status, 'won'); assert.equal(r.channel, 'web'); assert.equal(r.is_test, true);
    }),
    test('rep order breaks a rule: held, one message, released after the fix', async () => {
      const o = await repOrder([['BASE-OFFICE', 1], ['GPU-MID', 1]]); assert.equal(o.total, '4700.00');
      await wait('rule-hold in the shop', async () => (await api('GET', `orders/${o.id}`)).status === 'rule-hold');
      await wait('message', async () => (await mails(o.number)).length === 1);
      assert.equal((await row(o.id)).builds, 0);
      const body = await (await fetch(`${MAIL}/message/${(await mails(o.number))[0].ID}`)).json();
      assert.match(body.Text, /כרטיס מסך בינוני דורש ספק כוח 750W/);
      await api('PUT', `orders/${o.id}`, { line_items: items([['PSU-750', 1]]) });
      await wait('released', async () => (await row(o.id)).builds === 1);
      await wait('processing in the shop', async () => (await api('GET', `orders/${o.id}`)).status === 'processing');
      assert.equal((await row(o.id)).total, '5150.00'); assert.equal((await mails(o.number)).length, 1);
    }),
    test('20 computers without a license: one message, nothing in the lab', async () => {
      const o = await repOrder([['BASE-OFFICE', 20], ['INSTALL', 20]]); assert.equal(o.total, '61000.00');
      await wait('rule-hold in the shop', async () => (await api('GET', `orders/${o.id}`)).status === 'rule-hold');
      await wait('message', async () => (await mails(o.number)).length >= 1);
      await new Promise((r) => setTimeout(r, 8000)); // time for the follow-up webhook to arrive
      assert.equal((await mails(o.number)).length, 1); assert.equal((await row(o.id)).builds, 0);
    }),
    test('signature: forged message refused, same message twice gives one order', async () => {
      const send = (body, key) => fetch('http://127.0.0.1:5678/webhook/woo-order', { method: 'POST', body,
        headers: { 'content-type': 'application/json', 'x-wc-webhook-signature': createHmac('sha256', key).update(body).digest('base64') } });
      const o = await repOrder([['BASE-GAMING', 1]]); const body = JSON.stringify({ id: o.id, name: 'בדיקה' });
      assert.equal((await send(body, 'wrong')).status, 401);
      assert.equal((await fetch('http://127.0.0.1:5678/webhook/woo-order', { method: 'POST', body, headers: { 'content-type': 'application/json' } })).status, 401);
      const answers = await Promise.all([1, 2, 3].map(() => send(body, process.env.WC_WEBHOOK_SECRET)));
      assert.deepEqual(answers.map((r) => r.status), [200, 200, 200]);
      await wait('order', async () => (await row(o.id))?.builds === 1);
      await new Promise((r) => setTimeout(r, 4000));
      assert.equal((await db.query('select count(*)::int as n from urban.orders where woo_order_id = $1', [o.id])).rows[0].n, 1); assert.equal((await row(o.id)).builds, 1);
    }),
  ]);

  else await test('n8n is off during an order, the 15 minute check recovers it', async () => {
    n8n('stop', '-t', '5', 'n8n');
    let o;
    try { o = await repOrder([['BASE-OFFICE', 1]]); await new Promise((r) => setTimeout(r, 12000)); assert.equal(await row(o.id), undefined); }
    finally { n8n('start', 'n8n'); }
    await wait('n8n is back', async () => { try { return (await fetch('http://127.0.0.1:5678/healthz/readiness')).ok; } catch { return false; } });
    const r = n8n('exec', '-T', '-e', 'N8N_RUNNERS_BROKER_PORT=5690', 'n8n', 'n8n', 'execute', '--id=urbanReconcile02');
    if (r.status !== 0) throw new Error((r.stderr || r.stdout).slice(-500));
    await wait('recovered', async () => (await row(o.id))?.builds === 1, 15);
  });
} finally {
  for (const id of created) {
    const o = await api('GET', `orders/${id}`);
    const found = await mails(o.number);
    if (found.length) await fetch(`${MAIL}/messages`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ IDs: found.map((m) => m.ID) }) });
    await api('DELETE', `orders/${id}?force=true`);
  }
  const left = await cleanDatabase(db, [...created]);
  console.log(`test orders removed: ${created.size}, left in the database: ${left}`);
  await db.end();
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
