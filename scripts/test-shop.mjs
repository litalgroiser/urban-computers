// Places real orders in the local shop as a customer would, checks them, and deletes only its own orders.
import assert from 'node:assert/strict';

import { SHOP, RUN, api, cleanDatabase, Customer } from './lib/shop.mjs';
import { connect } from './lib/db.mjs';

const mine = async () => (await api('GET', `orders?search=${RUN}&per_page=100&status=any`)).filter((o) => o.billing.email === `${RUN}@example.com`);
const sum = (cart) => Number(cart.totals.total_price) / 10 ** cart.totals.currency_minor_unit;
const newest = (o) => o.sort((a, b) => b.id - a.id)[0];

let failed = 0, passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}`); }
};

try {
  await test('prices and rules in the live quote', async () => {
    const c = new Customer();
    const cases = [
      [['BASE-OFFICE', { 'RAM-16': 1 }], 3150, []],
      [['BASE-OFFICE', { 'GPU-MID': 1 }], 4700, ['GPU_NEEDS_PSU']],
      [['BASE-OFFICE', { 'GPU-MID': 1, 'PSU-750': 1 }], 5150, []],
      [['BASE-OFFICE', { INSTALL: 1 }, 20], 61000, ['INSTALL_NEEDS_WINDOWS']],
      [['BASE-GAMING', { 'GPU-HIGH': 1, 'COOL-LIQ': 1, 'WARRANTY-3Y': 1 }], 9570, []],
      [['BASE-OFFICE', { 'RAM-16': 4 }], 4200, ['RAM_LIMIT']],
      [['BASE-OFFICE', { 'COOL-LIQ': 1 }], 3400, ['GAMING_ONLY']],
      [['BASE-GAMING', { 'GPU-MID': 1 }], 7800, ['ALREADY_INCLUDED']],
      [['BASE-OFFICE', { 'INSTALL': 1, 'WIN-LIC': 1, 'WARRANTY-3Y': 1 }], 4004, []],
    ];
    for (const [input, total, codes] of cases) {
      const q = await c.quote(...input);
      assert.equal(q.total, total, JSON.stringify(input)); assert.deepEqual(q.errors.map((e) => e.code), codes);
    }
  });

  await test('valid order: separate lines, one build_ref, paid', async () => {
    const c = new Customer();
    assert.ok((await c.add('BASE-GAMING', { 'GPU-HIGH': 1, 'COOL-LIQ': 1, 'WARRANTY-3Y': 1 })).added);
    const r = await c.checkout('approved'); assert.equal(r.result, 'success');
    assert.match(await c.html(r.redirect), /<h1[^>]*>\s*ההזמנה התקבלה/);
    const o = newest(await mine());
    assert.equal(o.status, 'processing'); assert.equal(o.total, '9570.00'); assert.ok(o.date_paid); assert.match(o.transaction_id, /^TEST-/);
    assert.deepEqual(o.line_items.map((l) => [l.sku, l.quantity, Number(l.price)]), [['BASE-GAMING', 1, 5900], ['GPU-HIGH', 1, 2200], ['COOL-LIQ', 1, 600], ['WARRANTY-3Y', 1, 870]]);
    assert.equal(new Set(o.line_items.map((l) => l.meta_data.find((m) => m.key === 'build_ref')?.value)).size, 1);
    assert.equal((await api('PUT', `orders/${o.id}`, { status: 'rule-hold' })).status, 'rule-hold');
  });

  await test('bypassing the browser is refused on the server', async () => {
    const c = new Customer();
    const r = await c.add('BASE-OFFICE', { 'GPU-MID': 1 });
    assert.equal(r.added, false); assert.match(r.html, /דורש/);
    for (const parts of [{ 'RAM-16': 4 }, { XYZ: 1 }, { 'RAM-16': -1 }, { 'SSD-1TB': 2 }]) assert.equal((await c.add('BASE-OFFICE', parts)).added, false, JSON.stringify(parts));
    assert.equal((await c.add('BASE-OFFICE', {}, 0)).added, false);
    const [gpu] = await api('GET', 'products?sku=GPU-MID');
    await c.html(`/?add-to-cart=${gpu.id}`);
    assert.equal((await c.cart()).items.length, 0);
  });

  await test('a loose part added through the blocks API cannot be ordered', async () => {
    const c = new Customer(); const before = (await mine()).length;
    const [gpu] = await api('GET', 'products?sku=GPU-MID');
    await c.cart(); await c.store('cart/add-item', { id: gpu.id, quantity: 1 });
    const address = { first_name: 'בדיקה', last_name: 'אוטומטית', address_1: 'רחוב הדמה 1', city: 'תל אביב', postcode: '6100000', country: 'IL', phone: '0500000000' };
    const r = await c.store('checkout', { billing_address: { ...address, email: `${RUN}@example.com` }, shipping_address: address, payment_method: 'urban_test', payment_data: [{ key: 'urban_outcome', value: 'approved' }] });
    const answer = await r.json();
    assert.ok(r.status >= 400, `blocks checkout answered ${r.status}`); assert.equal(answer.code, 'woocommerce_rest_cart_empty', 'the loose part is taken out of the cart, so there is nothing to order');
    assert.notEqual((await c.checkout('approved')).result, 'success');
    assert.equal((await mine()).filter((o) => o.status !== 'checkout-draft').length, before);
  });

  await test('quantity and removal apply to the whole computer', async () => {
    const c = new Customer();
    await c.add('BASE-OFFICE', { 'RAM-16': 2, 'WARRANTY-3Y': 1 }, 2);
    let cart = await c.cart(); assert.deepEqual(cart.items.map((i) => i.quantity), [2, 4, 2]); assert.equal(sum(cart), 7700);
    await c.store('cart/update-item', { key: cart.items[0].key, quantity: 3 });
    cart = await c.cart(); assert.deepEqual(cart.items.map((i) => i.quantity), [3, 6, 3]); assert.equal(sum(cart), 11550);
    await c.store('cart/update-item', { key: cart.items[1].key, quantity: 1 });
    cart = await c.cart(); assert.deepEqual(cart.items.map((i) => i.quantity), [3, 6, 3]);
    await c.store('cart/remove-item', { key: cart.items[1].key });
    assert.equal((await c.cart()).items.length, 0);
  });

  await test('an order without a phone number is refused', async () => {
    const c = new Customer(); await c.add('BASE-OFFICE');
    const before = (await mine()).length;
    const r = await c.checkout('approved', ''); assert.equal(r.result, 'failure'); assert.match(r.messages, /טלפון/);
    assert.equal((await mine()).length, before);
    assert.equal((await c.checkout('approved')).result, 'success');
  });

  await test('declined, then a second try on the same order succeeds', async () => {
    const c = new Customer(); await c.add('BASE-OFFICE');
    const before = (await mine()).length;
    const no = await c.checkout('insufficient_funds'); assert.equal(no.result, 'failure');
    assert.match(no.messages, /data-id="urban_declined"/); assert.match(no.messages, /אין מספיק מסגרת/);
    const first = newest(await mine()); assert.equal(first.status, 'failed'); assert.equal(first.date_paid, null);
    assert.equal((await c.checkout('approved')).result, 'success');
    const all = await mine(); const o = newest(all);
    assert.equal(all.length, before + 1); assert.equal(o.id, first.id); assert.equal(o.status, 'processing');
    assert.deepEqual(o.meta_data.find((m) => m.key === 'urban_payment_attempts').value.map((a) => a.status), ['declined', 'approved']);
  });

  await test('only demo cards, no card number is sent, and no bank transfer', async () => {
    const c = new Customer(); await c.add('BASE-OFFICE');
    const html = await c.html('/checkout/');
    const inputs = html.match(/<input id="urban_(number|holder|expiry|cvc)"[^>]*>/g); assert.equal(inputs.length, 4);
    for (const i of inputs) assert.doesNotMatch(i, / name=/);
    assert.match(html, /לטובת הבדיקה בלבד/); assert.doesNotMatch(html, /payment_method_bacs/);
    assert.equal((await c.checkout('4111111111111111')).result, 'failure');
  });

  await test('no answer from the card company: no order is saved, the cart stays, and the next try works', async () => {
    const before = (await mine()).length;
    const c = new Customer(); await c.add('BASE-OFFICE');
    const r = await c.checkout('no_response'); assert.equal(r.result, 'failure');
    assert.match(r.messages, /urban_no_answer/); assert.match(r.messages, /אין תשובה מחברת האשראי/);
    assert.equal((await mine()).length, before); assert.equal((await c.cart()).items.length, 1);
    assert.equal((await c.checkout('approved')).result, 'success');
    const orders = await mine(); assert.equal(orders.length, before + 1); assert.equal(newest(orders).status, 'processing');
  });

  await test('the mail to the customer: shipping once with the delivery time, no steps', async () => {
    const box = 'http://127.0.0.1:8025/api/v1';
    let mail;
    for (let i = 0; i < 20 && !mail; i++) {
      const { messages } = await (await fetch(`${box}/search?query=${encodeURIComponent(`to:${RUN}@example.com`)}`)).json();
      mail = messages.find((m) => m.Subject.includes('התקבלה'));
      if (!mail) await new Promise((r) => setTimeout(r, 1000));
    }
    assert.ok(mail, 'no mail');
    const text = (await (await fetch(`${box}/message/${mail.ID}`)).json()).HTML.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    assert.match(text, /משלוח: משלוח חינם המשלוח יגיע עד 7 ימי עסקים\./);
    assert.doesNotMatch(text, /הזמנת רכיבים|חינם!|הנה רשימת הפרטים/);
  });

  await test('page is Hebrew, right to left, and products cannot be browsed', async () => {
    const html = await new Customer().html('/');
    assert.match(html, /<html[^>]*dir="rtl"[^>]*lang="he-IL"/); assert.match(html, /הרכבת מחשב/);
    assert.equal((await (await fetch(`${SHOP}/wp-json/wc/store/v1/products?catalog_visibility=visible`)).json()).length, 0);
  });
} finally {
  const orders = await mine();
  for (const o of orders) await api('DELETE', `orders/${o.id}?force=true`);
  const db = await connect();
  const left = await cleanDatabase(db, orders.map((o) => o.id));
  await db.end();
  console.log(`test orders deleted: ${orders.length}, left in the shop: ${(await mine()).length}, in the database: ${left}`);
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
