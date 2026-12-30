// Clicks the real lab board in Edge, on test orders created in the shop. The board must be running (npm run lab).
// Removes only its own test data. --shot=<file> also saves a screenshot.
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
import { RUN, api, cleanDatabase } from './lib/shop.mjs';
import { connect } from './lib/db.mjs';

const BOARD = 'http://127.0.0.1:3000';
const shot = process.argv.find((a) => a.startsWith('--shot='))?.slice(7);
if (!(await fetch(BOARD).catch(() => null))?.ok) { console.error('The lab board is not running. Start it with: npm run lab'); process.exit(1); }

const db = await connect();
const created = [];
const wait = async (what, fn, seconds = 45) => {
  for (const end = Date.now() + seconds * 1000; ;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await new Promise((r) => setTimeout(r, 400));
  }
};
const products = Object.fromEntries((await api('GET', 'products?per_page=100')).map((p) => [p.sku, p]));
const order = async (skus, n) => {
  const o = await api('POST', 'orders', { status: 'processing', line_items: skus.map((s) => ({ product_id: products[s].id, quantity: 1 })),
    billing: { first_name: 'בדיקה', last_name: `מעבדה ${n}`, phone: `05298${String(Date.now() % 1000).padStart(3, '0')}0${n}`, email: `${RUN}@example.com` } });
  created.push(o);
  return o;
};
const one = async (sql, id) => (await db.query(sql, [id])).rows[0];
const buildOf = (id) => one('select b.* from urban.builds b join urban.orders o on o.id = b.order_id where o.woo_order_id = $1', id);

const browser = await puppeteer.launch({ executablePath: process.env.BROWSER_PATH ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
const openBoard = async () => { const p = await browser.newPage(); await p.setViewport({ width: 1280, height: 900 }); await p.goto(BOARD, { waitUntil: 'networkidle2' }); return p; };
const card = async (p, o) => { const el = await p.$(`article[data-order="${o.id}"]`); return el ? el.evaluate((e) => ({ text: e.innerText, section: e.closest('section').getAttribute('aria-labelledby'), buttons: [...e.querySelectorAll('button')].map((b) => b.innerText) })) : null; };
const click = (p, o, label) => p.evaluate((id, l) => {
  const b = [...document.querySelectorAll(`article[data-order="${id}"] button`)].find((x) => x.innerText === l);
  if (!b) throw new Error(`no button: ${l}`);
  b.click();
}, String(o.id), label);
const shows = (p, o, re) => wait(`card shows ${re}`, async () => { const c = await card(p, o); return c && re.test(c.text) && c; }, 15);

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}`); }
};
try {
  const [normal, frozen, held] = await Promise.all([order(['BASE-OFFICE', 'RAM-16', 'WIN-LIC', 'INSTALL'], 1), order(['BASE-OFFICE', 'RAM-16'], 2), order(['BASE-OFFICE', 'GPU-MID'], 3)]);
  await wait('orders reach the lab', async () => (await buildOf(normal.id)) && (await buildOf(frozen.id)) && (await one("select 1 from urban.orders where woo_order_id = $1 and hold_reason = 'rules'", held.id)));

  await Promise.all([
    test('a computer goes through every step by clicking, and a stale screen is refused with a reason', async () => {
      const p = await openBoard(), stale = await openBoard();
      let c = await card(p, normal); assert.equal(c.section, 'rest'); assert.match(c.text, /מחכה ל: המעבדה/); assert.match(c.text, /כולל:.*Windows/);
      await click(p, normal, 'סיום שלב: הזמנת רכיבים');
      c = await shows(p, normal, /מחכה ל: רכיבים:/); assert.ok(c.buttons.includes('כל הרכיבים הגיעו'));
      await click(p, normal, 'סיום שלב: הרכבה'); await wait('refusal about missing parts', () => p.$(`article[data-order="${normal.id}"] [role=alert]`), 15);
      assert.equal((await one('select count(*)::int as n from urban.build_steps where build_id = $1 and done_at is not null', (await buildOf(normal.id)).id)).n, 1);
      console.log(`     refusal: ${await p.$eval(`article[data-order="${normal.id}"] [role=alert]`, (e) => e.innerText)}`);
      await click(stale, normal, 'סיום שלב: הזמנת רכיבים'); await wait('refusal on the stale screen', () => stale.$(`article[data-order="${normal.id}"] [role=alert]`), 15);
      console.log(`     refusal: ${await stale.$eval(`article[data-order="${normal.id}"] [role=alert]`, (e) => e.innerText)}`);
      await click(p, normal, 'הגיע');
      // The part that is left keeps its own button, next to the one for all of them
      await wait('one part left', async () => (await card(p, normal)).buttons.filter((b) => b === 'הגיע').length === 1, 15);
      assert.ok((await card(p, normal)).buttons.includes('כל הרכיבים הגיעו'));
      await click(p, normal, 'הגיע'); await shows(p, normal, /מחכה ל: המעבדה/);
      for (const [now, next] of [['הרכבה', 'התקנה'], ['התקנה', 'בדיקה'], ['בדיקה', 'משלוח']]) {
        await click(p, normal, `סיום שלב: ${now}`);
        await wait(`next step ${next}`, async () => (await card(p, normal))?.buttons.includes(`סיום שלב: ${next}`), 15);
      }
      await click(p, normal, 'סיום שלב: משלוח'); await wait('the card is gone', async () => !(await card(p, normal)), 15);
      assert.equal((await buildOf(normal.id)).status, 'shipped');
    }),
    test('late work moves to the top, a partial refund freezes it, a full refund lets the lab close it', async () => {
      await db.query('update urban.build_steps set started_at = now() - interval \'30 hours\' where build_id = $1 and position = 1', [(await buildOf(frozen.id)).id]);
      const p = await openBoard();
      let c = await card(p, frozen); assert.equal(c.section, 'attention'); assert.match(c.text, /תקוע: 30 שעות בשלב/);
      const [base, ram] = ['BASE-OFFICE', 'RAM-16'].map((s) => frozen.line_items.find((l) => l.sku === s));
      await api('POST', `orders/${frozen.id}/refunds`, { amount: '350', api_refund: false, line_items: [{ id: ram.id, quantity: 1, refund_total: 350 }] });
      await wait('frozen in the database', async () => (await one("select 1 from urban.orders where woo_order_id = $1 and hold_reason = 'refund'", frozen.id)));
      await click(p, frozen, 'סיום שלב: הזמנת רכיבים'); await wait('refusal on a frozen order', () => p.$(`article[data-order="${frozen.id}"] [role=alert]`), 15);
      console.log(`     refusal: ${await p.$eval(`article[data-order="${frozen.id}"] [role=alert]`, (e) => e.innerText)}`);
      await p.reload({ waitUntil: 'networkidle2' }); c = await card(p, frozen);
      assert.match(c.text, /מוקפא/); assert.match(c.text, /אורית/); assert.equal(c.section, 'attention'); assert.equal(c.buttons.some((b) => b.startsWith('סיום שלב')), false);
      if (shot) await p.screenshot({ path: shot });
      await api('POST', `orders/${frozen.id}/refunds`, { amount: '2800', api_refund: false, line_items: [{ id: base.id, quantity: 1, refund_total: 2800 }] });
      await wait('refunded', async () => (await one("select 1 from urban.orders where woo_order_id = $1 and status = 'refunded'", frozen.id)));
      await p.reload({ waitUntil: 'networkidle2' }); await shows(p, frozen, /החזר מלא/);
      await click(p, frozen, 'העבודה נעצרה, להוריד מהלוח'); await wait('closed', async () => !(await card(p, frozen)), 15);
      assert.equal((await buildOf(frozen.id)).status, 'closed');
    }),
    test('an order that breaks a rule is shown before it reaches the lab, with the reason', async () => {
      const c = await card(await openBoard(), held); assert.equal(c.section, 'attention'); assert.match(c.text, /750W/); assert.deepEqual(c.buttons, []);
    }),
    test('every number is a filter that shows exactly what it counts, and it survives a refresh', async () => {
      const p = await openBoard();
      for (const show of ['stuck', 'held', 'order_parts', 'assemble', 'history']) {
        await p.goto(BOARD, { waitUntil: 'networkidle2' });
        await p.$eval(`a[href="/?show=${show}"]`, (e) => e.click()); await wait(`filter ${show}`, () => p.$('#chosen'), 15);
        for (const refresh of [false, true]) {
          if (refresh) await p.reload({ waitUntil: 'networkidle2' });
          const seen = await p.evaluate(() => { const a = document.querySelector(':is(.tiles,.line) a[aria-current]'); return { href: a.getAttribute('href'), n: Number(a.querySelector('b').innerText), cards: document.querySelectorAll('main article').length }; });
          assert.equal(seen.href, `/?show=${show}`); assert.equal(seen.cards, Math.min(seen.n, show === 'history' ? 60 : Infinity), show);
        }
      }
      await p.goto(`${BOARD}/?show=held`, { waitUntil: 'networkidle2' }); assert.ok(await card(p, held)); assert.equal(await card(p, normal), null);
      await p.goto(`${BOARD}/?show=nothing`, { waitUntil: 'networkidle2' }); assert.ok(await card(p, held)); // an unknown filter shows everything
    }),
    test('no overflow on a phone, no database details in the browser', async () => {
      const p = await openBoard(); assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false); await p.setViewport({ width: 390, height: 800 });
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      const scripts = await p.$$eval('script[src]', (s) => s.map((x) => x.src));
      const all = (await Promise.all([BOARD, ...scripts].map(async (u) => (await fetch(u)).text()))).join('\n');
      for (const secret of ['postgresql://', 'urban_app', 'LAB_DB_URL', 'supabase.com']) assert.equal(all.includes(secret), false, secret);
    }),
  ]);
} finally {
  await browser.close();
  for (const o of created) await api('DELETE', `orders/${o.id}?force=true`);
  console.log(`test orders removed: ${created.length}, left in the database: ${await cleanDatabase(db, created.map((o) => o.id))}`);
  await db.end();
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
