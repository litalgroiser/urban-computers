// Runs migrations, catalog, import and rule tests on a throwaway local Postgres. Never touches Supabase.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import pg from 'pg';
import writeXlsx from 'write-excel-file/node';

const docker = (...a) => execFileSync('docker', a, { encoding: 'utf8' }).trim();
const id = docker('run', '-d', '--rm', '-e', 'POSTGRES_PASSWORD=test', '-p', '127.0.0.1::5432', 'postgres:17-alpine');
let failed = 0, passed = 0;
try {
  const url = `postgres://postgres:test@${docker('port', id, '5432/tcp')}/postgres`;
  const run = (script, args = [], env = {}) => execFileSync(process.execPath, [`scripts/${script}`, ...args],
    { encoding: 'utf8', env: { ...process.env, TARGET_DB_URL: url, ...env } });
  let db;
  for (let i = 0; ; i++) {
    db = new pg.Client({ connectionString: url });
    db.on('error', () => {});
    try { await db.connect(); break; } catch (e) { if (i > 60) throw e; await new Promise((r) => setTimeout(r, 500)); }
  }
  const q = async (sql, p) => (await db.query(sql, p)).rows;
  const test = async (name, fn) => {
    await db.query('begin');
    try { await fn(); passed++; console.log(`ok   ${name}`); }
    catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}`); }
    finally { await db.query('rollback'); }
  };
  let next = 1;
  // items: [code, qty, unit price]
  const order = async (items, { paid = true } = {}) => {
    const total = items.reduce((s, [, n, p]) => s + n * p, 0);
    const woo = next++;
    const [{ id: oid }] = await q(`insert into urban.orders (woo_order_id, status, total, paid_at, is_test, created_at)
      values ($1,$2,$3,$4,true,now()) returning id`, [woo, paid ? 'processing' : 'pending', total, paid ? new Date() : null]);
    for (const [code, n, p] of items) await line(oid, code, n, p);
    return { id: oid, woo, total };
  };
  const line = (oid, code, n, p) => q(`insert into urban.order_lines (order_id, woo_line_id, build_ref, code, qty, unit_price) values ($1,$2,'a',$3,$4,$5)`, [oid, next++, code, n, p]);
  const process_ = async (o) => (await q('select urban.process_order($1) as r', [o.id]))[0].r;
  const codes = (r) => r.issues.map((i) => i.code).sort();
  const builds = async (o) => Number((await q('select count(*) as n from urban.builds where order_id = $1', [o.id]))[0].n);
  const steps = (o) => q('select s.* from urban.build_steps s join urban.builds b on b.id = s.build_id where b.order_id = $1 order by b.seq, s.position', [o.id]);
  const refused = async (sql, p, detail) => {
    await db.query('savepoint s');
    await assert.rejects(db.query(sql, p), (e) => { if (detail) assert.equal(e.detail, detail); return true; });
    await db.query('rollback to s');
  };
  const advance = 'select urban.advance_step($1)';
  const OFFICE = ['BASE-OFFICE', 1, 2800], GAMING = ['BASE-GAMING', 1, 5900];

  run('migrate.mjs');
  assert.match(run('migrate.mjs'), /0 applied/);
  run('load-catalog.mjs');
  assert.match(run('load-catalog.mjs'), / 0 new prices/);
  console.log('ok   migrations and catalog can run twice');

  await test('1 office + RAM is released', async () => {
    const o = await order([OFFICE, ['RAM-16', 1, 350]]); assert.equal(o.total, 3150);
    assert.equal((await process_(o)).result, 'released'); assert.equal(await builds(o), 1);
    assert.deepEqual((await steps(o)).map((s) => s.step), ['order_parts', 'assemble', 'test', 'ship']);
    assert.equal((await process_(o)).builds_created, 0);
  });
  await test('2+3 GPU without PSU is held, then released after the fix', async () => {
    const o = await order([OFFICE, ['GPU-MID', 1, 1900]]); assert.equal(o.total, 4700);
    const r = await process_(o); assert.equal(r.result, 'held'); assert.deepEqual(codes(r), ['GPU_NEEDS_PSU']); assert.equal(await builds(o), 0);
    assert.equal((await process_(o)).new_issues, 0);
    await line(o.id, 'PSU-750', 1, 450);
    assert.equal((await process_(o)).result, 'released'); assert.equal(await builds(o), 1);
  });
  await test('4 twenty computers with install and no license', async () => {
    const o = await order([['BASE-OFFICE', 20, 2800], ['INSTALL', 20, 250]]); assert.equal(o.total, 61000);
    const r = await process_(o); assert.deepEqual(codes(r), ['INSTALL_NEEDS_WINDOWS']); assert.equal(await builds(o), 0);
    await line(o.id, 'WIN-LIC', 20, 590); await process_(o); assert.equal(await builds(o), 20);
    assert.equal((await steps(o)).length, 100);
  });
  await test('5 gaming with warranty is valid', async () => {
    const o = await order([GAMING, ['GPU-HIGH', 1, 2200], ['COOL-LIQ', 1, 600], ['WARRANTY-3Y', 1, 870]]); assert.equal(o.total, 9570);
    assert.equal((await process_(o)).result, 'released');
    // Installation and license count too, as in every deal of the sales workbook
    assert.equal((await process_(await order([OFFICE, ['INSTALL', 1, 250], ['WIN-LIC', 1, 590], ['WARRANTY-3Y', 1, 364]]))).result, 'released');
    assert.deepEqual(codes(await process_(await order([OFFICE, ['INSTALL', 1, 250], ['WIN-LIC', 1, 590], ['WARRANTY-3Y', 1, 280]]))), ['PRICE_MISMATCH']);
  });
  await test('6 RAM limits: office 3 yes 4 no, gaming 6 yes 7 no', async () => {
    for (const [base, n, ok] of [[OFFICE, 3, true], [OFFICE, 4, false], [GAMING, 6, true], [GAMING, 7, false]])
      assert.deepEqual(codes(await process_(await order([base, ['RAM-16', n, 350]]))), ok ? [] : ['RAM_LIMIT']);
  });
  await test('all issues are returned together', async () => {
    const r = await process_(await order([OFFICE, ['GPU-MID', 1, 1900], ['INSTALL', 1, 250], ['COOL-LIQ', 1, 600], ['RAM-16', 4, 300], ['XYZ', 1, 1]]));
    assert.deepEqual(codes(r), ['GAMING_ONLY', 'GPU_NEEDS_PSU', 'INSTALL_NEEDS_WINDOWS', 'PRICE_MISMATCH', 'RAM_LIMIT', 'UNKNOWN_COMPONENT']);
  });
  await test('included parts, base count, quantity and empty order', async () => {
    assert.deepEqual(codes(await process_(await order([GAMING, ['GPU-MID', 1, 1900]]))), ['ALREADY_INCLUDED']);
    assert.deepEqual(codes(await process_(await order([OFFICE, GAMING]))), ['BASE_COUNT']);
    assert.deepEqual(codes(await process_(await order([['RAM-16', 1, 350]]))), ['BASE_COUNT']);
    assert.deepEqual(codes(await process_(await order([['BASE-OFFICE', 2, 2800], ['SSD-1TB', 1, 300]]))), ['QTY_MISMATCH']);
    assert.deepEqual(codes(await process_(await order([]))), ['BASE_COUNT']);
  });
  await test('unpaid order does not reach the lab', async () => {
    const o = await order([OFFICE], { paid: false });
    assert.equal((await process_(o)).result, 'waiting_payment'); assert.equal(await builds(o), 0);
  });
  await test('advance_step refuses skipping, missing parts and repeats', async () => {
    const o = await order([OFFICE]); await process_(o); const s = await steps(o);
    await refused(advance, [s[1].id], 'STEP_SKIPPED');
    await q(advance, [s[0].id]); await refused(advance, [s[0].id], 'ALREADY_DONE');
    await refused(advance, [s[1].id], 'PARTS_MISSING');
    await q(`update urban.build_parts set status = 'arrived' where build_id = $1`, [s[0].build_id]);
    for (const x of s.slice(1)) await q(advance, [x.id]);
    assert.equal((await q('select status from urban.builds where order_id = $1', [o.id]))[0].status, 'shipped');
  });
  const refund = (o, rid, amount, lines = '[]') => q('select urban.apply_refund($1,$2,$3,now(),$4) as r', [rid, o.woo, amount, lines]);
  await test('7 full refund reopens the deal and freezes the lab, once', async () => {
    const o = await order([OFFICE]); await process_(o); const s = await steps(o);
    assert.equal((await refund(o, 1, o.total))[0].r.result, 'full'); assert.equal((await refund(o, 1, o.total))[0].r.result, 'duplicate');
    const [r] = await q('select status, deal_status, hold_reason from urban.orders where id = $1', [o.id]);
    assert.deepEqual(r, { status: 'refunded', deal_status: 'open', hold_reason: 'refund' });
    await refused(advance, [s[0].id], 'ORDER_FROZEN'); assert.equal((await process_(o)).result, 'refund_hold');
  });
  await test('14 failure inside apply_refund changes nothing', async () => {
    const o = await order([OFFICE]); await process_(o);
    await refused('select urban.apply_refund(2,$1,100,now(),$2)', [o.woo, '[{"woo_line_id":999999,"qty":1,"amount":100}]']);
    await refused('select urban.apply_refund(3,$1,99999,now())', [o.woo]);
    assert.equal((await q('select count(*)::int as n from urban.refunds where order_id = $1', [o.id]))[0].n, 0);
    assert.equal((await q('select hold_reason from urban.orders where id = $1', [o.id]))[0].hold_reason, null);
    // The very last step fails, after the refund, the deal and the lab were already changed
    const all = async () => (await q("select (select jsonb_agg(to_jsonb(x)) from urban.orders x) o, (select jsonb_agg(to_jsonb(x) order by id) from urban.builds x) b, (select count(*)::int from urban.refunds) r, (select count(*)::int from urban.events) e, (select jsonb_agg(to_jsonb(x) order by id) from urban.outbox x) q"))[0];
    await q("create function pg_temp.fail() returns trigger language plpgsql as $f$ begin raise exception 'planned failure'; end $f$");
    await q('create trigger planned before insert on urban.events for each row execute function pg_temp.fail()');
    const before = await all(); await refused('select urban.apply_refund(4,$1,$2,now())', [o.woo, o.total]); assert.deepEqual(await all(), before);
  });
  await test('10 a price rise does not affect an older order', async () => {
    const o = await order([OFFICE, ['RAM-16', 1, 350]]); await q(`update urban.orders set created_at = now() - interval '1 day' where id = $1`, [o.id]);
    await q(`insert into urban.component_prices values ('RAM-16', now(), 400)`);
    assert.equal((await process_(o)).result, 'released');
    assert.deepEqual(codes(await process_(await order([OFFICE, ['RAM-16', 1, 350]]))), ['PRICE_MISMATCH']);
  });
  await test('phone formats give one number', async () => {
    const [r] = await q(`select array(select distinct urban.normalize_phone(p) from unnest(array['050-1234567','+972 50 1234567','501234567','00972501234567']) p) as a,
      urban.normalize_phone('123') as bad, urban.normalize_phone('03-1234567') as land`);
    assert.deepEqual(r, { a: ['+972501234567'], bad: null, land: '+97231234567' });
  });
  await test('service role works through functions but cannot change prices', async () => {
    const o = await order([OFFICE]); await q('set local role urban_app');
    assert.equal((await process_(o)).result, 'released'); await refund(o, 9, o.total);
    await refused(`update urban.component_prices set price = 1`); await refused('delete from urban.orders'); await refused('select * from urban.schema_migrations');
    await q('reset role');
    assert.equal((await q(`select count(*)::int as n from pg_tables where schemaname = 'urban' and not rowsecurity`))[0].n, 0);
  });

  const woo = (id, items, more = {}) => ({ id, number: String(id), status: 'processing', created_via: 'checkout', total: String(items.reduce((s, i) => s + i[1] * i[2], 0)),
    date_created_gmt: '2026-12-20T10:00:00', date_modified_gmt: '2026-12-20T10:00:00', date_paid_gmt: '2026-12-20T10:00:00', meta_data: [],
    billing: { first_name: 'בדיקה', last_name: 'דמה', phone: '050-7654321', email: 'urban-test-1@example.com' },
    line_items: items.map(([sku, quantity, p], i) => ({ id: id * 100 + i, sku, quantity, total: String(quantity * p), meta_data: [{ key: 'build_ref', value: 'x' }] })), ...more });
  const ingest = async (o) => (await q('select urban.ingest_order($1::jsonb) as r', [JSON.stringify(o)]))[0].r;
  const n = async (t, w = 'true') => (await q(`select count(*)::int as n from urban.${t} where ${w}`))[0].n;
  await test('intake: same order twice, old message after new, draft', async () => {
    await q('set local role urban_app');
    const o = woo(5001, [OFFICE, ['RAM-16', 1, 350]]);
    assert.equal((await ingest(o)).result, 'released'); assert.equal((await ingest(o)).builds_created, 0);
    assert.equal((await ingest({ ...o, status: 'pending', date_modified_gmt: '2026-12-20T09:00:00' })).result, 'stale');
    assert.equal((await ingest(woo(5002, [OFFICE], { status: 'checkout-draft' }))).result, 'ignored');
    assert.deepEqual([await n('orders'), await n('builds'), await n('customers'), await n('order_lines')], [1, 1, 1, 2]);
  });
  await test('intake: hold, one notification, fix, release', async () => {
    const bad = woo(5003, [OFFICE, ['GPU-MID', 1, 1900]], { created_via: 'admin' });
    const a = await ingest(bad); assert.equal(a.set_woo_status, 'rule-hold'); assert.equal(a.notify, true);
    const b = await ingest({ ...bad, status: 'rule-hold' }); assert.equal(b.set_woo_status, null); assert.equal(b.notify, false);
    await q('select urban.mark_notified($1)', [a.order_id]);
    const c = await ingest({ ...woo(5003, [OFFICE, ['GPU-MID', 1, 1900], ['PSU-750', 1, 450]]), status: 'rule-hold' });
    assert.equal(c.result, 'released'); assert.equal(c.set_woo_status, 'processing'); assert.equal(await n('builds'), 1);
  });
  await test('intake: unpaid hold returns to its own status, a pending draft alerts nobody', async () => {
    const o = woo(5004, [OFFICE, ['INSTALL', 1, 250]], { status: 'on-hold', date_paid_gmt: null });
    assert.equal((await ingest(o)).set_woo_status, 'rule-hold');
    const r = await ingest({ ...woo(5004, [OFFICE]), status: 'rule-hold', date_paid_gmt: null });
    assert.equal(r.result, 'waiting_payment'); assert.equal(r.set_woo_status, 'on-hold'); assert.equal(await n('builds'), 0);
    const d = await ingest(woo(5005, [['RAM-16', 1, 350]], { status: 'pending', date_paid_gmt: null }));
    assert.equal(d.notify, false); assert.equal(d.set_woo_status, null);
  });
  await test('intake: cancelled order is frozen, payments are not doubled', async () => {
    const pay = { key: 'urban_payment_attempts', value: [{ transaction_id: 'T1', status: 'declined', amount: '2800', at: '2026-12-20T10:00:00Z' }, { transaction_id: 'T2', status: 'approved', amount: '2800', at: '2026-12-20T10:01:00Z' }] };
    const o = woo(5006, [OFFICE], { meta_data: [pay] }); const a = await ingest(o); await ingest(o); assert.equal(await n('payments'), 2);
    await ingest({ ...o, status: 'cancelled' });
    await refused(advance, [(await steps({ id: a.order_id }))[0].id], 'ORDER_FROZEN');
  });
  await test('intake: phone format joins a customer, another name does not', async () => {
    await ingest(woo(5007, [OFFICE])); await ingest(woo(5008, [OFFICE], { billing: { first_name: 'בדיקה', last_name: ' דמה', phone: '+972 50 7654321' } }));
    assert.equal(await n('customers'), 1);
    await ingest(woo(5009, [OFFICE], { billing: { first_name: 'שם', last_name: 'אחר', phone: '0507654321' } }));
    assert.equal(await n('customers'), 2); assert.equal(await n('customer_matches'), 1);
  });
  await test('intake: a returning customer completes a missing phone, and a known phone is never replaced', async () => {
    const who = (phone, email = 'urban-test-1@example.com') => ({ billing: { first_name: 'בדיקה', last_name: 'דמה', phone, email } });
    const phone = async () => (await q('select phone from urban.customers order by created_at limit 1'))[0].phone;
    await ingest(woo(5010, [OFFICE], who(''))); assert.equal(await phone(), null);
    await ingest(woo(5011, [OFFICE], who('050-7654321'))); assert.equal(await phone(), '+972507654321'); assert.equal(await n('customers'), 1);
    await ingest(woo(5012, [OFFICE], who('052-1111111'))); assert.equal(await phone(), '+972507654321'); assert.equal(await n('customers'), 1);
  });

  const refundJson = (id, amount, lines = []) => ({ id, amount: String(amount), reason: 'בדיקה', date_created_gmt: '2026-12-21T10:00:00',
    line_items: lines.map(([line, qty, total]) => ({ quantity: -qty, total: String(-total), meta_data: [{ key: '_refunded_item_id', value: String(line) }] })) });
  const ingestRefund = async (order, r) => (await q('select urban.ingest_refund($1,$2::jsonb) as r', [order, JSON.stringify(r)]))[0].r;
  const holdOf = async (o) => (await q('select hold_reason from urban.orders where id = $1', [o]))[0].hold_reason;
  await test('8 partial refund waits for finance, then the lab gets the smaller computer', async () => {
    await q('set local role urban_app');
    const o = woo(6001, [OFFICE, ['RAM-16', 1, 350]]); const a = await ingest(o);
    const withRefund = { ...o, refunds: [{ id: 71 }] };
    assert.equal((await ingest(withRefund)).new_refunds, true);
    const r = await ingestRefund(6001, refundJson(71, 350, [[600101, 1, 350]])); assert.equal(r.result, 'partial'); assert.match(r.items, /זיכרון/);
    assert.equal((await ingestRefund(6001, refundJson(71, 350, [[600101, 1, 350]]))).result, 'duplicate');
    assert.equal((await ingest(withRefund)).result, 'refund_hold'); await refused(advance, [(await steps({ id: a.order_id }))[0].id], 'ORDER_FROZEN');
    const b = await ingest({ ...withRefund, meta_data: [{ key: 'urban_resume_lab', value: '1' }] }); assert.equal(b.result, 'released');
    assert.deepEqual((await q('select code from urban.build_parts')).map((x) => x.code), ['BASE-OFFICE']);
    assert.equal((await q("select urban.crm_record('deal',$1) as r", [a.order_id]))[0].r.body.amount, 2800);
  });
  await test('refunding a required part is caught when the lab resumes', async () => {
    const o = woo(6002, [OFFICE, ['GPU-MID', 1, 1900], ['PSU-750', 1, 450]]); await ingest(o); await ingestRefund(6002, refundJson(72, 450, [[600202, 1, 450]]));
    const b = await ingest({ ...o, refunds: [{ id: 72 }], meta_data: [{ key: 'urban_resume_lab', value: '1' }] });
    assert.equal(b.result, 'held'); assert.deepEqual(codes(b), ['GPU_NEEDS_PSU']); assert.equal(b.notify, true);
  });
  await test('refund after shipping opens a return, not the lab', async () => {
    const o = woo(6003, [OFFICE]); const a = await ingest(o);
    await q("update urban.builds set status = 'shipped'"); const r = await ingestRefund(6003, refundJson(73, 2800, [[600300, 1, 2800]]));
    assert.equal(r.result, 'full'); assert.equal(r.to_return, 1);
    assert.equal((await q("select urban.crm_record('return_task',$1) as r", [a.order_id]))[0].r.entity, 'Task');
    const d = (await q("select urban.crm_record('deal',$1) as r", [a.order_id]))[0].r.body; assert.equal(d.stage, 'Negotiation'); assert.match(d.cUrbanNote, /נפתחה מחדש/);
  });
  await test('returning customer: card, warning and Dana', async () => {
    await q("insert into urban.reps values ('דנה','u-dana')");
    const a = await ingest(woo(6004, [OFFICE], { date_paid_gmt: new Date().toISOString().slice(0, 19) }));
    const [c] = await q('select id, owner_rep from urban.customers'); assert.equal(c.owner_rep, 'דנה');
    const card = (await q("select urban.crm_record('customer',$1) as r", [c.id]))[0].r.body;
    assert.equal(card.cUrbanStatus, 'לקוח קיים'); assert.match(card.cUrbanWarning, /קנה לאחרונה/); assert.match(card.cUrbanPurchases, /בסיס משרדי/); assert.equal(card.assignedUserId, 'u-dana');
    assert.equal((await q("select urban.crm_record('deal',$1) as r", [a.order_id]))[0].r.body.assignedUserId, null);
    const b = await ingest(woo(6005, [OFFICE], { billing: { first_name: 'בדיקה', last_name: 'דמה', phone: '+972-50-765-4321' } }));
    assert.equal(await n('customers'), 1); assert.equal((await q("select urban.crm_record('deal',$1) as r", [b.order_id]))[0].r.body.assignedUserId, 'u-dana');
  });
  await test('queue: customer first, retry after failure, a change while sending is sent again', async () => {
    await q('set local role urban_app');
    const next = () => q('select * from urban.outbox_next(10)'); const o = woo(6006, [OFFICE]); await ingest(o);
    let list = await next(); assert.deepEqual(list.map((x) => x.entity), ['Contact']); assert.equal((await next()).length, 0);
    const done = (x, id, e = null) => q('select urban.outbox_result($1,$2,$3,$4) as alert', [x.outbox_id, x.version, id, e]);
    for (let i = 1; i <= 5; i++) { assert.equal((await done(list[0], null, 'down'))[0].alert, i === 5); await q('update urban.outbox set next_try_at = now()'); if (i < 5) list = await next(); }
    list = await next(); await done(list[0], 'c1'); list = await next(); assert.deepEqual(list.map((x) => x.entity), ['Opportunity']);
    await ingest({ ...o, status: 'completed' }); await done(list[0], 'o1');
    list = await next(); assert.ok(list.some((x) => x.entity === 'Opportunity')); for (const x of list) await done(x, x.entity === 'Contact' ? 'c1' : 'o1');
    await ingest({ ...o, status: 'completed' }); assert.equal((await next()).length, 0);
  });

  await test('deal in the CRM: what was ordered, the status, the lab and the customer, and it follows the lab', async () => {
    await q('set local role urban_app');
    const o = woo(6010, [OFFICE, ['RAM-16', 2, 350]]); const a = await ingest(o);
    const deal = async () => (await q("select urban.crm_record('deal', $1) as r", [a.order_id]))[0].r.body;
    const version = async () => (await q("select version from urban.outbox where dedupe_key = 'deal:' || $1", [a.order_id]))[0].version;
    let d = await deal(); assert.equal(d.cUrbanOrderStatus, 'שולמה, במעבדה'); assert.equal(d.cUrbanItems, 'בסיס משרדי\u200f × 1\u200f | 2,800 ₪\nתוספת זיכרון 16GB\u200f × 2\u200f | 700 ₪');
    assert.equal(d.cUrbanLab, 'בסיס משרדי × 1: הזמנת רכיבים'); assert.equal(d.cUrbanCustomer, 'בדיקה דמה\n+972507654321\nurban-test-1@example.com');
    assert.equal(d.cUrbanBuyer, 'בדיקה דמה'); assert.equal(d.cUrbanSummary, 'בסיס משרדי, תוספת זיכרון 16GB\u200f × 2');
    const card = (await q("select urban.crm_record('customer', customer_id) as r from urban.orders where id = $1", [a.order_id]))[0].r.body;
    assert.equal(card.cUrbanCount, 1); assert.match(card.cUrbanLastDate, /^\d{4}-\d\d-\d\d$/); assert.match(card.cUrbanLastItems, /בסיס משרדי/);
    const before = await version(); await q(advance, [(await steps({ id: a.order_id }))[0].id]); assert.notEqual(await version(), before);
    d = await deal(); assert.equal(d.cUrbanLab, 'בסיס משרדי × 1: הרכבה, מחכה לרכיבים');
    await ingest(woo(6011, [OFFICE], { status: 'pending', date_paid_gmt: null }));
    const unpaid = (await q("select urban.crm_record('deal', id) as r from urban.orders where woo_order_id = 6011"))[0].r.body;
    assert.equal(unpaid.cUrbanOrderStatus, 'ממתינה לתשלום'); assert.equal(unpaid.cUrbanLab, null);
    const open = (await q("select urban.crm_record('customer', customer_id) as r from urban.orders where woo_order_id = 6011"))[0].r.body.cUrbanOpen;
    assert.match(open, /הזמנה .* \| ממתינה לתשלום \| 2,800 ₪/); assert.equal(open.split('\n').length, 1); // the paid order is not open
    // The address of the order reaches the customer card and the deal. An order without one does not erase it
    const street = { address_1: 'הרצל 5', city: 'חיפה', postcode: '3100000' };
    await ingest(woo(6012, [OFFICE], { shipping: street }));
    await ingest(woo(6013, [OFFICE], { shipping: { address_1: '', city: '' }, date_created_gmt: '2026-12-21T10:00:00' }));
    assert.equal((await q("select urban.crm_record('customer', customer_id) as r from urban.orders where woo_order_id = 6013"))[0].r.body.cUrbanAddress, 'הרצל 5, חיפה, 3100000');
    assert.match((await q("select urban.crm_record('deal', id) as r from urban.orders where woo_order_id = 6012"))[0].r.body.cUrbanCustomer, /\nהרצל 5, חיפה, 3100000$/);
    assert.equal('cUrbanAddress' in card, false);
  });

  await test('lab board: what waits for what, late work, arrival and closing', async () => {
    await q('set local role urban_app');
    const o = woo(7001, [OFFICE, ['RAM-16', 1, 350], ['WIN-LIC', 1, 590]]); const a = await ingest(o);
    const board = async () => (await q('select * from urban.lab_board'))[0];
    let b = await board(); assert.equal(b.step, 'order_parts'); assert.equal(b.overdue, false); assert.equal(b.extras, 'רישיון Windows');
    await refused('select urban.parts_arrived($1)', [b.build_id], 'NOT_ORDERED');
    await q(advance, [b.step_id]); b = await board(); assert.match(b.waiting_for, /רכיבים: .*זיכרון/);
    await q('select urban.parts_arrived($1,$2)', [b.build_id, b.parts[0].id]); await refused('select urban.parts_arrived($1,$2)', [b.build_id, b.parts[0].id], 'ALREADY_DONE');
    await q('select urban.parts_arrived($1)', [b.build_id]); b = await board(); assert.equal(b.waiting_for, 'המעבדה');
    await q("update urban.build_steps set started_at = now() - interval '25 hours' where id = $1", [b.step_id]); assert.equal((await board()).overdue, true);
    await refused('select urban.close_build($1)', [b.build_id], 'ORDER_ACTIVE');
    await ingestRefund(7001, refundJson(77, 3740)); b = await board(); assert.match(b.waiting_for, /החזר מלא/); assert.equal(b.overdue, false);
    await q('select urban.close_build($1)', [b.build_id]); assert.equal(await board(), undefined);
    await ingest(woo(7002, [OFFICE, ['INSTALL', 1, 250]])); assert.match((await q('select * from urban.lab_held_orders'))[0].issues, /Windows/); assert.ok(a);
  });

  await test('morning report: money of the day, refunds of the day, Israel midnight, frozen and stuck', async () => {
    await q('set local role urban_app');
    const paidAt = (t) => ({ date_paid_gmt: t, created_via: 'checkout' });
    const report = async (day) => (await q('select urban.morning_report($1, true) as r', [day]))[0].r;
    await ingest(woo(8001, [OFFICE, ['RAM-16', 1, 350]], paidAt('2026-12-20T21:59:00'))); // 23:59 in Israel
    await ingest(woo(8002, [GAMING, ['RAM-16', 2, 350]], paidAt('2026-12-20T22:01:00'))); // 00:01 the next day
    await ingest(woo(8003, [OFFICE, ['GPU-MID', 1, 1900]], paidAt('2026-12-20T12:00:00'))); // held, but the money came in
    await ingestRefund(8001, refundJson(81, 350, [[800101, 1, 350]])); // refunded on the 21st
    const a = await report('2026-12-20'), b = await report('2026-12-21');
    assert.deepEqual([a.money_in, a.orders, a.refunded, a.net, a.unassigned], [7850, 2, 0, 7850, 0]);
    assert.deepEqual([b.money_in, b.orders, b.refunded, b.net, b.unassigned], [6600, 1, 350, 6250, 0]);
    const ram = b.items.find((i) => i.code === 'RAM-16'); assert.deepEqual([ram.sold_qty, ram.sold, ram.refunded, ram.net], [2, 700, 350, 350]);
    assert.deepEqual(b.frozen.map((f) => f.order_number).sort(), ['8001', '8003']); assert.match(JSON.stringify(b.frozen), /750W/);
    await q("update urban.build_steps s set started_at = now() - interval '30 hours' from urban.builds b join urban.orders o on o.id = b.order_id where b.id = s.build_id and s.position = 1 and o.woo_order_id = 8002");
    assert.deepEqual((await report('2026-12-20')).stuck.map((s) => [s.order_number, s.hours]), [['8002', 30]]);
    await ingestRefund(8002, refundJson(82, 100)); assert.equal((await report('2026-12-21')).unassigned, -100); // a sum with no part
    assert.equal((await q("select urban.morning_report('2026-12-20') as r"))[0].r.orders, 0); // test orders stay out of the real report
    // The mail itself, using the code that runs in n8n
    const code = JSON.parse(fs.readFileSync('n8n/workflows/05-morning-report.json', 'utf8')).nodes.find((x) => x.name === 'Write the mail').parameters.jsCode;
    const c = await report('2026-12-21'); c.frozen[0].customer = '<img src=x>';
    const mail = new Function('$input', code)({ first: () => ({ json: { report: c } }) })[0].json;
    assert.match(mail.subject, /21\.12\.2026: 6,150 ₪/); assert.match(mail.html, /6,600 ₪/); assert.equal(mail.html.includes('<img'), false);
  });
  await test('10 a price rise does not change the report of yesterday', async () => {
    await ingest(woo(8101, [OFFICE, ['RAM-16', 1, 350]])); const get = async () => (await q("select urban.morning_report('2026-12-20', true) as r"))[0].r;
    const before = await get(); await q("insert into urban.component_prices values ('RAM-16', '2026-12-20', 400)"); assert.deepEqual(await get(), before); assert.equal(before.net, 3150);
  });
  await test('morning report: claimed once, a failed send is claimed again', async () => {
    await q('set local role urban_app'); const claim = async () => (await q('select * from urban.morning_report_claim()')).length;
    assert.equal(await claim(), 1); assert.equal(await claim(), 0);
    await q("update urban.morning_reports set claimed_at = now() - interval '1 hour'"); assert.equal(await claim(), 1);
    await q("update urban.morning_reports set sent_at = now(), claimed_at = now() - interval '1 hour'"); assert.equal(await claim(), 0);
  });

  await test('email draft: priced and checked by the real rules, and nothing is saved', async () => {
    await q('set local role urban_app');
    const check = async (...computers) => (await q('select urban.check_draft($1::jsonb) as r', [JSON.stringify({ computers })]))[0].r;
    const c = (base, quantity, ...parts) => ({ base, quantity, parts: parts.map(([code, n = 1]) => ({ code, quantity: n })) });
    const good = await check(c('BASE-GAMING', 1, ['GPU-HIGH'], ['COOL-LIQ'], ['WARRANTY-3Y'])); assert.deepEqual([good.total, good.issues], [9570, []]);
    const full = await check(c('BASE-OFFICE', 2, ['INSTALL'], ['WIN-LIC'], ['WARRANTY-3Y'])); assert.deepEqual([full.total, full.issues], [8008, []]);
    assert.deepEqual((await check(c('BASE-OFFICE', 3, ['WARRANTY-3Y'], ['RAM-16', 2]), c('BASE-GAMING', 1))).issues, []);
    assert.match((await check(c('BASE-OFFICE', 1, ['GPU-MID']))).issues.join(), /750W/); assert.match((await check(c('BASE-OFFICE', 1, ['HACK']))).issues.join(), /HACK/);
    assert.match((await check(c('BASE-OFFICE', 1, ['RAM-16', 4]))).issues.join(), /64GB/); assert.equal((await check()).issues.length, 1);
    assert.deepEqual([await n('orders'), await n('order_lines'), await n('outbox'), await n('events')], [0, 0, 0, 0]);
  });

  // Import: these commit, on the throwaway database only
  const counts = async () => (await q(`select (select count(*)::int from urban.customers) c, (select count(*)::int from urban.opportunities) o,
    (select count(*)::int from urban.staging_rows) s, (select count(*)::int from urban.customer_matches) m`))[0];
  const check = async (name, fn) => { try { await fn(); passed++; console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}`); } };
  run('make-mock.mjs');
  const load = (...a) => JSON.parse(run('import.mjs', a));
  const mock = ['data/mock/urban-mock.xlsx', '--source', 'mock'];
  await check('dry run saves nothing', async () => { load(...mock, '--dry-run'); assert.deepEqual(await counts(), { c: 0, o: 0, s: 0, m: 0 }); });
  await check('import keeps all 150 rows, and a second load adds none', async () => {
    const a = load(...mock); console.log(JSON.stringify(a, null, 1)); const before = await counts();
    assert.equal(before.s, 150); assert.equal(before.m, 1); assert.equal(before.c, a.new_customers);
    for (const s of Object.values(a.sheets)) assert.equal(s.read, s.loaded + s.merged + s.pending);
    const b = load(...mock); assert.equal(b.new_customers + b.new_opportunities, 0); assert.deepEqual(await counts(), before);
  });
  await check('renamed workbook loads by changing the mapping only', async () => {
    const before = await counts();
    const r = load('data/mock/urban-mock-renamed.xlsx', '--source', 'mock', '--mapping', 'tests/fixtures/mapping-renamed.json');
    assert.equal(r.new_customers + r.new_opportunities, 0); assert.match(r.notes.join(), /Notes/);
    const after = await counts(); assert.equal(after.c, before.c); assert.equal(after.o, before.o); assert.equal(after.s, before.s + 150);
  });
  await check('15 mock data is replaced by the workbook, orders and their customers stay', async () => {
    const o = woo(9001, [OFFICE]); await ingest(o); // a new shop customer
    const [m] = await q("select id from urban.customers where source = 'mock' limit 1"); await q('update urban.orders set customer_id = $1 where woo_order_id = 9001', [m.id]);
    const before = await counts(); const look = JSON.parse(run('clean-mock.mjs')); assert.match(look.mode, /nothing removed/); assert.deepEqual(await counts(), before);
    const done = JSON.parse(run('clean-mock.mjs', ['--apply'])); assert.equal(done.kept_because_of_orders, 1); assert.equal(await n('opportunities'), 0);
    assert.equal(await n('orders'), 1); assert.equal(await n('customers', "source = 'mock'"), 1); assert.equal(await n('order_lines'), 1);
    const r = load('data/mock/urban-mock-renamed.xlsx', '--source', 'excel', '--mapping', 'tests/fixtures/mapping-renamed.json');
    assert.equal(r.new_customers, before.c - 2); assert.equal(await n('opportunities', "source = 'excel'"), before.o); // all but the kept one and the shop one
    assert.match(run('profile.mjs', ['data/mock/urban-mock-renamed.xlsx', '--mapping', 'tests/fixtures/mapping-renamed.json']), /Notes/);
  });
  await check('the sales workbook: deals follow the customer number, a repeated customer is merged, a refund in the notes reopens the deal', async () => {
    const m = JSON.parse(fs.readFileSync('scripts/mapping-excel.json', 'utf8')).sheets, file = `${fs.mkdtempSync(path.join(os.tmpdir(), 'urban-'))}/sales.xlsx`;
    const heads = Object.values(m).map((x) => [x.sheet, Object.values(x.fields).flatMap((f) => (f.type === 'join' ? f.parts.map((p) => p.column) : f.column))]);
    const day = new Date('2026-10-02'), closed = new Date('2026-10-15');
    const deal = (key, ref, stage, amount, note) => [key, ref, 'חברה בדויה', 'משרדי', 64, 'בינוני', 'כן', '2TB', 'לא', 'כן', 'כן', 'לא', 3, amount, stage, 'מור', day, closed, note];
    const rows = [
      [['C-1', 'לקוחה בדויה', 'חברה בדויה', '0529000001', 'New.Customer@example.com', 'מור', day], ['C-2', 'לקוחה בדויה', null, '052 9000001', null, 'מור', day]],
      [['L-901', 'ליד בדוי', '0529000002', null, 'מחשב משרדי', 'חדש', null, day, 'רוצה 40 מחשבים']],
      [deal('O-901', 'C-2', 'נסגר – זכייה', '7,290 ש"ח', null), deal('O-902', 'C-1', 'נסגר – זכייה', 7260, 'בוצע החזר כספי מלא'), deal('O-903', 'L-901', 'הצעה נשלחה', 5000, null), deal('O-904', 'C-9', 'משא ומתן', 5000, null)]];
    const cell = (v) => (v === null ? null : v instanceof Date ? { value: v, type: Date, format: 'dd/mm/yyyy' } : { value: v, type: typeof v === 'number' ? Number : String });
    await writeXlsx(heads.map(([sheet, head], i) => ({ sheet, data: [head, ...rows[i]].map((r) => r.map(cell)) }))).toFile(file);
    const r = load(file, '--source', 'excel', '--mapping', 'scripts/mapping-excel.json');
    assert.deepEqual([r.new_customers, r.new_opportunities, r.sheets.customers.merged], [1, 4, 1]); assert.match(r.pending.join(), /C-9/); assert.equal(r.pending.length, 1);
    const got = Object.fromEntries((await q("select o.*, o.closed_on::text as closed, c.full_name from urban.opportunities o left join urban.customers c on c.id = o.customer_id where source_key ~ ':[OL]-90[1-4]$' and o.import_batch_id = (select id from urban.import_batches where file_name = 'sales.xlsx')")).map((x) => [x.source_key.split(':')[1], x]));
    assert.equal(got['O-901'].amount, '7290.00'); assert.equal(got['O-901'].full_name, 'לקוחה בדויה'); assert.equal(got['O-901'].closed, '2026-10-15');
    assert.equal(got['O-901'].title, 'מחשב משרדי, 64GB, כרטיס מסך בינוני, ספק 750W, אחסון נוסף 2TB, התקנה, רישיון Windows, כמות 3');
    assert.equal(got['O-902'].status, 'in_progress'); assert.equal(got['O-903'].customer_id, null); assert.equal(got['O-903'].phone, got['L-901'].phone);
    const [{ c, d, l }] = await q("select urban.crm_record('customer', $1) as c, urban.crm_record('opportunity', $2) as d, urban.crm_record('lead', $3) as l", [got['O-901'].customer_id, got['O-902'].id, got['L-901'].id]);
    assert.equal(c.body.cUrbanTotal, 7290); assert.match(c.body.cUrbanPurchases, /15\/10\/2026.*משרדי/); assert.match(d.body.cUrbanNote, /החזר כספי מלא/); assert.match(l.body.description, /40 מחשבים/);
    fs.rmSync(path.dirname(file), { recursive: true });
  });
  await db.end();
} catch (e) {
  failed++; console.error(e.stderr || e);
} finally {
  docker('stop', '-t', '1', id);
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
