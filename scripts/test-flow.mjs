// End to end: shop -> n8n -> Supabase -> shop and mailbox. Removes only its own test data.
// --offline runs two other tests: it stops n8n, and then the CRM, to prove that nothing is lost.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { spawn } from 'node:child_process';
import { RUN, api, cleanDatabase, Customer, inCrm } from './lib/shop.mjs';
import { connect } from './lib/db.mjs';

const MAIL = 'http://127.0.0.1:8025/api/v1';
const db = await connect();
const created = new Set();
const wait = async (what, fn, seconds = 45) => {
  for (const end = Date.now() + seconds * 1000; ;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) {
      const stuck = (await db.query(`select kind, attempts, last_error from urban.outbox where sent_at is null order by id desc limit 3`)).rows;
      throw new Error(`timeout: ${what}. CRM queue: ${JSON.stringify(stuck)}`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
};
const row = async (id) => (await db.query(`select o.*, (select count(*)::int from urban.builds where order_id = o.id) as builds,
  (select count(*)::int from urban.payments where order_id = o.id) as payments from urban.orders o where woo_order_id = $1`, [id])).rows[0];
const refundMails = async (number) => (await (await fetch(`${MAIL}/search?query=${encodeURIComponent(`subject:"בהזמנה ${number}"`)}`)).json()).messages;
const mails = async (number) => (await (await fetch(`${MAIL}/search?query=${encodeURIComponent(`subject:"הזמנה ${number} נעצרה"`)}`)).json()).messages;
const products = Object.fromEntries((await api('GET', 'products?per_page=100')).map((p) => [p.sku, p]));
const items = (list) => list.map(([sku, quantity]) => ({ product_id: products[sku].id, quantity }));
let n = 0;
const billing = () => ({ first_name: 'בדיקה', last_name: `טלפונית ${++n}`, phone: `05299${String(Date.now() % 1000).padStart(3, '0')}${String(n).padStart(2, '0')}`, email: `${RUN}@example.com` });
const repOrder = async (list, who = billing()) => { const o = await api('POST', 'orders', { status: 'processing', billing: who, line_items: items(list) }); created.add(o.id); return o; };
const webOrder = async (c) => { const o = (await api('GET', `orders?search=${RUN}&per_page=50&status=any`)).filter((x) => x.billing.email === `${RUN}@example.com` && x.created_via === 'checkout' && !created.has(x.id))[0]; created.add(o.id); return o; };
// Does not block the tests that run at the same time
const run = (...a) => new Promise((done) => { const p = spawn('docker', a); let err = ''; p.stderr.on('data', (d) => { err += d; }); p.on('close', (code) => done({ code, err })); });
const compose = (...a) => run('compose', ...a);

let passed = 0, failed = 0;
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7);
const test = async (name, fn) => {
  if (only && !name.includes(only)) return;
  const t = Date.now();
  try { await fn(); passed++; console.log(`ok   ${name} (${Math.round((Date.now() - t) / 1000)}s)`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}${e.cause ? `: ${e.cause.code} ${e.cause.message}` : ''}`); }
};

const n8nReady = async () => { try { return (await fetch('http://127.0.0.1:5678/healthz/readiness')).ok; } catch { return false; } };
const shopReady = async () => { try { return Boolean(await api('GET', 'orders?per_page=1')); } catch { return false; } };
await wait('n8n is ready', n8nReady);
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
    test('returning customer: found by another phone format, goes to Dana, card in the CRM', async () => {
      const who = billing(); const first = await repOrder([['BASE-OFFICE', 1]], who);
      const a = await wait('first order', async () => { const r = await row(first.id); return r?.builds === 1 && r; });
      const second = await repOrder([['BASE-GAMING', 1]], { ...who, phone: `+972 ${who.phone.slice(1, 3)}-${who.phone.slice(3)}` });
      const b = await wait('second order', async () => { const r = await row(second.id); return r?.builds === 1 && r; });
      assert.equal(b.customer_id, a.customer_id);
      const card = await wait('customer card', async () => { const [c] = await inCrm('Contact', a.customer_id); return c?.cUrbanTotal === 8700 && c; }, 75);
      assert.equal(card.cUrbanStatus, 'לקוח קיים'); assert.equal(card.assignedUserName, 'דנה'); assert.match(card.cUrbanWarning, /קנה לאחרונה/);
      const deal = await wait('second deal', async () => { const [d] = await inCrm('Opportunity', b.id); return d?.stage === 'Closed Won' && d; }, 75);
      assert.equal(deal.assignedUserName, 'דנה'); assert.equal(deal.amount, 5900);
    }),
    test('full refund: deal reopened in the CRM, lab frozen, one message', async () => {
      const o = await repOrder([['BASE-OFFICE', 1]]); await wait('released', async () => (await row(o.id))?.builds === 1);
      await api('POST', `orders/${o.id}/refunds`, { amount: '2800', reason: 'בדיקה', api_refund: false, line_items: [{ id: o.line_items[0].id, quantity: 1, refund_total: 2800 }] });
      const r = await wait('refund in the database', async () => { const x = await row(o.id); return x.deal_status === 'open' && x; });
      assert.equal(r.status, 'refunded'); assert.equal(r.hold_reason, 'refund');
      await wait('message', async () => (await refundMails(o.number)).length === 1);
      const deal = await wait('reopened deal', async () => { const [d] = await inCrm('Opportunity', r.id); return d?.stage === 'Negotiation' && d; }, 75);
      assert.match(deal.cUrbanNote, /נפתחה מחדש/); assert.equal((await refundMails(o.number)).length, 1);
    }),
    test('partial refund: lab waits, finance releases it, the part is gone', async () => {
      const o = await repOrder([['BASE-OFFICE', 1], ['RAM-16', 1]]); await wait('released', async () => (await row(o.id))?.builds === 1);
      const ram = o.line_items.find((l) => l.sku === 'RAM-16');
      await api('POST', `orders/${o.id}/refunds`, { amount: '350', api_refund: false, line_items: [{ id: ram.id, quantity: 1, refund_total: 350 }] });
      const held = await wait('frozen', async () => { const x = await row(o.id); return x.hold_reason === 'refund' && x; }); assert.equal(held.deal_status, 'won');
      await wait('message', async () => (await refundMails(o.number)).length === 1);
      // --no-deps: otherwise Compose may replace the running shop in the middle of the test, because C:\ and c:\ look like a changed configuration to it
      const action = await compose('run', '--rm', '--no-deps', '-T', 'wp', 'eval', `wp_set_current_user(1); $o = wc_get_order(${o.id}); if (!isset(apply_filters("woocommerce_order_actions", [], $o)["urban_resume_lab"])) { WP_CLI::error("no action"); } do_action("woocommerce_order_action_urban_resume_lab", $o);`);
      assert.equal(action.code, 0, action.err.slice(-300));
      await wait('resumed', async () => { const x = await row(o.id); return x.hold_reason === null && x.builds === 1; });
      const parts = (await db.query('select p.code from urban.build_parts p join urban.builds b on b.id = p.build_id where b.order_id = $1', [held.id])).rows.map((p) => p.code);
      assert.deepEqual(parts, ['BASE-OFFICE']);
    }),
    test('morning report: the mail to Ron shows the money, the refund and the frozen order of yesterday', async () => {
      const o = await repOrder([['BASE-OFFICE', 1], ['RAM-16', 1]]); await wait('released', async () => (await row(o.id))?.builds === 1);
      const ram = o.line_items.find((l) => l.sku === 'RAM-16');
      await api('POST', `orders/${o.id}/refunds`, { amount: '350', api_refund: false, line_items: [{ id: ram.id, quantity: 1, refund_total: 350 }] });
      const r = await wait('frozen', async () => { const x = await row(o.id); return x.hold_reason === 'refund' && x; });
      await new Promise((d) => setTimeout(d, 5000)); // let the last shop message pass
      const sent = async () => (await (await fetch(`${MAIL}/search?query=${encodeURIComponent('to:ron@urban.example')}`)).json()).messages;
      const old = new Set((await sent()).map((m) => m.ID));
      let body, expected;
      try {
        for (let tries = 1; ; tries++) {
          // For a moment this order looks real and one day old, because test orders are kept out of the report
          await db.query("update urban.orders set is_test = false, paid_at = now() - interval '1 day' where id = $1", [r.id]);
          await db.query("update urban.refunds set refunded_at = now() - interval '1 day' where order_id = $1", [r.id]);
          expected = (await db.query("select urban.morning_report((now() at time zone 'Asia/Jerusalem')::date - 1) as r")).rows[0].r;
          const ran = await compose('exec', '-T', '-e', 'N8N_RUNNERS_BROKER_PORT=5691', 'n8n', 'n8n', 'execute', '--id=urbanMorning0005'); assert.equal(ran.code, 0, ran.err.slice(-300));
          const [mail] = await wait('report mail', async () => { const m = (await sent()).filter((x) => !old.has(x.ID)); return m.length && m; });
          body = await (await fetch(`${MAIL}/message/${mail.ID}`)).json();
          await fetch(`${MAIL}/messages`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ IDs: [mail.ID] }) });
          if (!(await row(o.id)).is_test) break; // a late message from the shop makes it a test order again, and then this report proves nothing
          assert.ok(tries < 3, 'the shop kept sending messages about this order, so the report could not be checked');
        }
        const nis = (n) => `${Number(n).toLocaleString('he-IL')} ₪`;
        for (const part of [nis(expected.net), nis(expected.money_in), nis(expected.refunded), o.number, 'אורית', 'תוספת זיכרון 16GB']) assert.ok(body.HTML.includes(part), `missing in the mail: ${part}`);
        assert.ok(expected.money_in >= 3150 && expected.refunded >= 350);
      } finally { await db.query('update urban.orders set is_test = true where id = $1', [r.id]); }
    }),
  ]);

  else await test('n8n is off during an order, the 15 minute check recovers it', async () => {
    await compose('stop', '-t', '5', 'n8n');
    let o;
    try { await wait('the shop answers without n8n', shopReady); o = await repOrder([['BASE-OFFICE', 1]]); await new Promise((r) => setTimeout(r, 12000)); assert.equal(await row(o.id), undefined); }
    finally { await compose('start', 'n8n'); await wait('n8n is back', n8nReady, 90); } // also after a failure, because the next test needs n8n
    const r = await compose('exec', '-T', '-e', 'N8N_RUNNERS_BROKER_PORT=5690', 'n8n', 'n8n', 'execute', '--id=urbanReconcile02');
    assert.equal(r.code, 0, r.err.slice(-500));
    await wait('recovered', async () => (await row(o.id))?.builds === 1, 15);
  });
  if (process.argv.includes('--offline')) await test('the CRM is off: the order goes through, the CRM is updated later', async () => {
    await compose('stop', '-t', '5', 'crm');
    let r;
    try {
      await wait('the shop answers without the CRM', shopReady);
      const o = await repOrder([['BASE-OFFICE', 1]]);
      r = await wait('released without the CRM', async () => { const x = await row(o.id); return x?.builds === 1 && x; });
      await wait('failure is kept in the queue', async () => (await db.query("select 1 from urban.outbox where payload->>'id' = $1 and last_error is not null and sent_at is null", [r.customer_id])).rowCount === 1);
    } finally { await compose('start', 'crm'); }
    await wait('CRM is back', async () => { try { return (await inCrm('Contact', r.customer_id)).length === 0; } catch { return false; } });
    await db.query("update urban.outbox set next_try_at = now() where payload->>'id' = any($1)", [[r.id, r.customer_id]]); // do not wait for the retry pause
    await wait('deal in the CRM', async () => (await inCrm('Opportunity', r.id)).length === 1, 75);
  });
} finally {
  for (const id of created) await api('DELETE', `orders/${id}?force=true`);
  const left = await cleanDatabase(db, [...created]);
  console.log(`test orders removed: ${created.size}, left in the database: ${left}`);
  await db.end();
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
