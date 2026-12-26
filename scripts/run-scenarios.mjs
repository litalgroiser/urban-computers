// Runs the 15 scenarios on the live local system with real shop orders, and writes the results into docs/03-build.md.
// Every order it creates is marked as a test and removed at the end. n8n is stopped for a moment in scenario 12.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHmac } from 'node:crypto';
import { spawn } from 'node:child_process';
import { RUN, api, cleanDatabase, Customer, inCrm } from './lib/shop.mjs';
import { connect } from './lib/db.mjs';

const MAIL = 'http://127.0.0.1:8025/api/v1';
const DOC = 'docs/03-build.md';
const db = await connect();
const created = new Set();
const results = [];
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wait = async (what, fn, seconds = 60) => {
  for (const end = Date.now() + seconds * 1000; ;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await sleep(1000);
  }
};
const run = (cmd, ...a) => new Promise((done) => { const p = spawn(cmd, a); let out = ''; for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { out += d; }); p.on('close', (code) => done({ code, out })); });
const nis = (n) => `${Number(n).toLocaleString('he-IL')} ₪`;
const row = (id) => one(`select o.*, (select count(*)::int from urban.builds where order_id = o.id) as builds,
  (select string_agg(distinct code, ', ') from urban.order_issues where order_id = o.id and resolved_at is null) as issues from urban.orders o where woo_order_id = $1`, [id]);
const mails = async (subject) => (await (await fetch(`${MAIL}/search?query=${encodeURIComponent(`subject:"${subject}"`)}`)).json()).messages;
const products = Object.fromEntries((await api('GET', 'products?per_page=100')).map((p) => [p.sku, p]));
const items = (list) => list.map(([sku, quantity]) => ({ product_id: products[sku].id, quantity }));
let n = 0;
const person = () => ({ first_name: 'בדיקה', last_name: `תרחיש ${++n}`, phone: `05297${String(Date.now() % 1000).padStart(3, '0')}${String(n).padStart(2, '0')}`, email: `${RUN}@example.com` });
const order = async (list, who = person()) => { const o = await api('POST', 'orders', { status: 'processing', billing: who, line_items: items(list) }); created.add(o.id); return o; };
const webOrder = async (total) => { const o = (await api('GET', `orders?search=${RUN}&per_page=50&status=any`)).find((x) => x.billing.email === `${RUN}@example.com` && x.created_via === 'checkout' && Number(x.total) === total); created.add(o.id); return o; };
const held = (id) => wait('held', async () => { const r = await row(id); return r?.issues && r; });
const released = (id) => wait('released', async () => { const r = await row(id); return r?.builds > 0 && !r.issues && r; });
const refund = (o, amount, skus) => api('POST', `orders/${o.id}/refunds`, { amount: String(amount), api_refund: false, line_items: o.line_items.filter((l) => skus.includes(l.sku)).map((l) => ({ id: l.id, quantity: l.quantity, refund_total: Number(l.total) })) });
const scenario = async (no, name, expected, fn) => {
  const r = { no, name, expected };
  try { r.actual = await fn(); r.ok = true; } catch (e) { r.actual = e.message.split('\n')[0].slice(0, 160); r.ok = false; }
  results.push(r); console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${no} ${name}: ${r.actual}`);
  return r.ok;
};
const ready = async () => { try { return (await fetch('http://127.0.0.1:5678/healthz/readiness')).ok; } catch { return false; } };
await wait('n8n is ready', ready);

let first; // the order of scenario 1, used again by 8, 10 and 14
try {
  await Promise.all([
    scenario(1, 'משרדי + `RAM-16`', '3,150 ₪, עובר למעבדה', async () => {
      first = await order([['BASE-OFFICE', 1], ['RAM-16', 1]]); const r = await released(first.id);
      assert.equal(r.total, '3150.00'); assert.equal(r.builds, 1); return `${nis(r.total)}, מחשב אחד במעבדה`;
    }),
    (async () => {
      let o;
      await scenario(2, 'משרדי + `GPU-MID`', '4,700 ₪, מוקפא: `GPU_NEEDS_PSU`', async () => {
        o = await order([['BASE-OFFICE', 1], ['GPU-MID', 1]]); const r = await held(o.id);
        assert.equal(r.total, '4700.00'); assert.equal(r.issues, 'GPU_NEEDS_PSU'); assert.equal(r.builds, 0);
        await wait('rule-hold in the shop', async () => (await api('GET', `orders/${o.id}`)).status === 'rule-hold'); return `${nis(r.total)}, מוקפא: \`${r.issues}\``;
      });
      await scenario(3, 'תיקון תרחיש 2 בהוספת `PSU-750`', '5,150 ₪, משתחרר', async () => {
        o = await api('PUT', `orders/${o.id}`, { line_items: items([['PSU-750', 1]]) }); const r = await released(o.id);
        assert.equal(r.total, '5150.00'); assert.equal(r.hold_reason, null);
        await wait('processing in the shop', async () => (await api('GET', `orders/${o.id}`)).status === 'processing'); return `${nis(r.total)}, השתחרר, מחשב אחד במעבדה`;
      });
      await scenario(7, 'החזר מלא על תרחיש 3', 'העסקה נפתחת, המעבדה עוצרת', async () => {
        await refund(o, 5150, ['BASE-OFFICE', 'GPU-MID', 'PSU-750']);
        const r = await wait('refund', async () => { const x = await row(o.id); return x.deal_status === 'open' && x; }); assert.equal(r.hold_reason, 'refund');
        const step = await one('select s.id from urban.build_steps s join urban.builds b on b.id = s.build_id where b.order_id = $1 order by s.position limit 1', [r.id]);
        await assert.rejects(db.query('select urban.advance_step($1)', [step.id]), (e) => e.detail === 'ORDER_FROZEN');
        await wait('reopened in the CRM', async () => (await inCrm('Opportunity', r.id))[0]?.stage === 'Negotiation', 90); return 'העסקה נפתחה גם במסד וגם ב־CRM, והמעבדה סירבה לקדם';
      });
    })(),
    scenario(4, '20 משרדיים + `INSTALL` בלי רישיון', '61,000 ₪, מוקפא, הודעה אחת, אפס מחשבים במעבדה', async () => {
      const o = await order([['BASE-OFFICE', 20], ['INSTALL', 20]]); const r = await held(o.id); assert.equal(r.total, '61000.00');
      await wait('message', async () => (await mails(`הזמנה ${o.number} נעצרה`)).length > 0); await sleep(8000);
      const sent = (await mails(`הזמנה ${o.number} נעצרה`)).length; const { builds } = await row(o.id); assert.deepEqual([sent, builds], [1, 0]); return `${nis(r.total)}, מוקפא: \`${r.issues}\`, הודעות: ${sent}, מחשבים במעבדה: ${builds}`;
    }),
    scenario(5, 'גיימינג + `GPU-HIGH` + `COOL-LIQ` + אחריות', '9,570 ₪, תקין', async () => {
      const c = new Customer(); assert.equal((await c.add('BASE-GAMING', { 'GPU-HIGH': 1, 'COOL-LIQ': 1, 'WARRANTY-3Y': 1 })).added, true);
      await c.checkout('approved'); const o = await webOrder(9570); const r = await released(o.id); const w = await one("select unit_price from urban.order_lines where order_id = $1 and code = 'WARRANTY-3Y'", [r.id]);
      assert.equal(r.total, '9570.00'); assert.equal(w.unit_price, '870.00'); return `${nis(r.total)}, מתוכם אחריות ${nis(w.unit_price)}. תקין, מחשב אחד במעבדה`;
    }),
    scenario(6, 'משרדי + 4 יחידות `RAM-16`', 'מוקפא: `RAM_LIMIT`', async () => {
      const o = await order([['BASE-OFFICE', 1], ['RAM-16', 4]]); const r = await held(o.id); assert.equal(r.issues, 'RAM_LIMIT'); assert.equal(r.builds, 0); return `מוקפא: \`${r.issues}\``;
    }),
    scenario(8, 'החזר חלקי, על הזיכרון בלבד', 'המעבדה עוצרת עד שאורית מחליטה (שאלה 4)', async () => {
      const o = await order([['BASE-OFFICE', 1], ['RAM-16', 1]]); await released(o.id); await refund(o, 350, ['RAM-16']);
      const r = await wait('frozen', async () => { const x = await row(o.id); return x.hold_reason === 'refund' && x; }); assert.equal(r.deal_status, 'won');
      await wait('message', async () => (await mails(`בהזמנה ${o.number}`)).length === 1); return 'המעבדה עצרה, העסקה נשארה סגורה, ונשלחה הודעה אחת';
    }),
    scenario(9, 'אותו webhook פעמיים', 'הזמנה אחת', async () => {
      const o = await order([['BASE-GAMING', 1]]); const body = JSON.stringify({ id: o.id });
      const send = () => fetch('http://127.0.0.1:5678/webhook/woo-order', { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-wc-webhook-signature': createHmac('sha256', process.env.WC_WEBHOOK_SECRET).update(body).digest('base64') } });
      assert.deepEqual((await Promise.all([send(), send()])).map((x) => x.status), [200, 200]); await released(o.id); await sleep(5000);
      const c = await one('select count(*)::int as orders, (select count(*)::int from urban.builds b join urban.orders x on x.id = b.order_id where x.woo_order_id = $1) as builds from urban.orders where woo_order_id = $1', [o.id]);
      assert.deepEqual(c, { orders: 1, builds: 1 }); return 'הזמנה אחת ומחשב אחד';
    }),
    scenario(11, 'לקוח קיים, טלפון בפורמט אחר', 'מזוהה, ומשויך לדנה', async () => {
      const who = person(); const a = await order([['BASE-OFFICE', 1]], who); const x = await released(a.id);
      const b = await order([['BASE-GAMING', 1]], { ...who, phone: `+972 ${who.phone.slice(1, 3)}-${who.phone.slice(3)}` }); const y = await released(b.id); assert.equal(y.customer_id, x.customer_id);
      await wait('Dana in the CRM', async () => { const [c] = await inCrm('Contact', x.customer_id); return c?.assignedUserName === 'דנה' && c.cUrbanStatus === 'לקוח קיים'; }, 90); return 'אותו לקוח, ומשויך לדנה ב־CRM';
    }),
    scenario(13, 'תשלום נדחה, ואז ניסיון שני מצליח', 'אפס מחשבים אחרי הראשון, מחשב אחד אחרי השני', async () => {
      const c = new Customer(); await c.add('BASE-OFFICE', { 'SSD-1TB': 1 }); await c.checkout('declined'); const o = await webOrder(3100);
      const a = await wait('declined order', async () => { const r = await row(o.id); return r && (await one('select 1 from urban.payments where order_id = $1', [r.id])) && r; }); assert.equal(a.builds, 0);
      await c.checkout('approved'); const b = await released(o.id); assert.equal(b.builds, 1); return `${a.builds} מחשבים אחרי הדחייה, ${b.builds} אחרי האישור`;
    }),
    scenario(15, 'החלפת נתוני דמה באקסל אחר', 'רק נתוני הדמה מוחלפים, הזמנות נשארות', async () => {
      const r = await run(process.execPath, 'scripts/test-db.mjs'); assert.match(r.out, /ok {3}15 mock data is replaced/); assert.match(r.out, /ok {3}renamed workbook loads/);
      return 'הוחלפו רק נתוני הדמה, גם כששמות העמודות שונים. נבדק על מסד זמני ולא על Supabase';
    }),
  ]);
  // 10 and 14 change real rows inside a transaction that is always rolled back
  await scenario(10, '`RAM-16` עולה מ־350 ל־400', 'הדוח של אתמול לא משתנה', async () => {
    const id = (await row(first.id)).id;
    await db.query('begin');
    try {
      await db.query("update urban.orders set paid_at = now() - interval '1 day' where id = $1", [id]);
      const report = async () => (await one("select urban.morning_report((now() at time zone 'Asia/Jerusalem')::date - 1, true) as r")).r;
      const before = await report(); assert.ok(before.net >= 3150);
      await db.query("insert into urban.component_prices values ('RAM-16', now(), 400)"); assert.deepEqual(await report(), before); return `הדוח נשאר ${nis(before.net)} לפני ואחרי`;
    } finally { await db.query('rollback'); }
  });
  await scenario(14, 'תקלה יזומה באמצע `apply_refund`', 'שום טבלה לא השתנתה', async () => {
    const id = (await row(first.id)).id;
    const all = async () => (await one(`select to_jsonb(o) as o, (select jsonb_agg(to_jsonb(b) order by b.id) from urban.builds b where b.order_id = o.id) as b, (select count(*)::int from urban.refunds where order_id = o.id) as r,
      (select count(*)::int from urban.events where order_id = o.id) as e from urban.orders o where id = $1`, [id]));
    const before = await all();
    await assert.rejects(db.query('select urban.apply_refund(999999999,$1,350,now(),$2)', [first.id, '[{"woo_line_id":999999999,"qty":1,"amount":350}]']), /not in the order/);
    assert.deepEqual(await all(), before); return 'ההחזר כבר נרשם, ואז התקלה ביטלה הכול. ההזמנה, המחשב, ההחזרים והיומן זהים';
  });
  await scenario(12, 'n8n כבוי בזמן הזמנה', '`02-reconcile` משלימה אחרי ההפעלה', async () => {
    let o;
    await run('docker', 'compose', 'stop', '-t', '5', 'n8n');
    try { o = await order([['BASE-OFFICE', 1]]); await sleep(8000); assert.equal(await row(o.id), undefined); } finally { await run('docker', 'compose', 'start', 'n8n'); }
    await wait('n8n is back', ready, 90);
    const r = await run('docker', 'compose', 'exec', '-T', '-e', 'N8N_RUNNERS_BROKER_PORT=5690', 'n8n', 'n8n', 'execute', '--id=urbanReconcile02'); assert.equal(r.code, 0, r.out.slice(-300));
    const x = await released(o.id); return `ההזמנה לא נקלטה כש־n8n היה כבוי, והושלמה אחרי ההפעלה: ${x.builds} מחשב במעבדה`;
  });
} finally {
  // A checkout that failed in the middle may have left an order that is not in the list
  for (const o of await api('GET', `orders?search=${RUN}&per_page=50&status=any`)) if (o.billing.email === `${RUN}@example.com`) created.add(o.id);
  for (const id of created) {
    const o = await api('GET', `orders/${id}`); const found = await mails(`הזמנה ${o.number}`);
    if (found.length) await fetch(`${MAIL}/messages`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ IDs: found.map((m) => m.ID) }) });
    await api('DELETE', `orders/${id}?force=true`);
  }
  console.log(`test orders removed: ${created.size}, left in the database: ${await cleanDatabase(db, [...created])}`);
  await db.end();
}
results.sort((a, b) => a.no - b.no);
const passed = results.filter((r) => r.ok).length;
const stamp = new Date().toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', dateStyle: 'short', timeStyle: 'short' });
const table = `הרצה אחרונה: ${stamp}. עברו ${passed} מתוך ${results.length}.\n\n| # | תרחיש | צפוי | מה קרה | תוצאה |\n|---|---|---|---|---|\n${results.map((r) => `| ${r.no} | ${r.name} | ${r.expected} | ${r.actual.replace(/\|/g, '/')} | ${r.ok ? 'עבר' : '**נכשל**'} |`).join('\n')}`;
const [START, END] = ['<!-- scenarios:start -->', '<!-- scenarios:end -->'];
const doc = fs.readFileSync(DOC, 'utf8');
fs.writeFileSync(DOC, `${doc.slice(0, doc.indexOf(START) + START.length)}\n${table}\n${doc.slice(doc.indexOf(END))}`);
console.log(`${passed} passed, ${results.length - passed} failed. Written to ${DOC}`);
process.exit(passed === results.length ? 0 : 1);
