// Places real orders in the local shop as a customer would, checks them, and deletes only its own orders.
import assert from 'node:assert/strict';

const SHOP = 'http://localhost:8080';
const RUN = `urban-test-${Date.now()}`;
const auth = `Basic ${Buffer.from(`${process.env.WC_API_KEY}:${process.env.WC_API_SECRET}`).toString('base64')}`;
const api = async (method, path, body) => {
  const r = await fetch(`${SHOP}/wp-json/wc/v3/${path}`, { method, body: body && JSON.stringify(body),
    headers: { authorization: auth, 'x-forwarded-proto': 'https', 'content-type': 'application/json' } });
  const data = await r.json();
  if (!r.ok) throw new Error(`API ${r.status} ${data.code}`);
  return data;
};

class Customer {
  cookies = new Map();
  async request(path, options = {}) {
    const r = await fetch(path.startsWith('http') ? path : SHOP + path, { redirect: 'manual', ...options,
      headers: { ...options.headers, cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') } });
    for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split(/=(.*)/s); this.cookies.set(k, v); }
    return r;
  }
  async html(path) { return (await this.request(path)).text(); }
  form(base, parts = {}, computers = 1) {
    const f = new URLSearchParams({ base, computers });
    for (const [k, v] of Object.entries(parts)) f.set(`parts[${k}]`, v);
    return f;
  }
  async quote(...a) { return (await this.request('/?wc-ajax=urban_quote', { method: 'POST', body: this.form(...a) })).json(); }
  async add(...a) {
    const nonce = (await this.html('/')).match(/name="urban_nonce" value="([^"]+)"/)[1];
    const f = this.form(...a); f.set('urban_nonce', nonce); f.set('urban_add', '1');
    const r = await this.request('/', { method: 'POST', body: f });
    return r.status === 302 ? { added: true } : { added: false, html: await r.text() };
  }
  async cart() {
    const r = await this.request('/wp-json/wc/store/v1/cart');
    this.nonce = r.headers.get('nonce') ?? this.nonce;
    return r.json();
  }
  store(path, body) {
    return this.request(`/wp-json/wc/store/v1/${path}`, { method: 'POST', body: JSON.stringify(body), headers: { nonce: this.nonce, 'content-type': 'application/json' } });
  }
  async checkout(outcome) {
    const nonce = (await this.html('/checkout/')).match(/name="woocommerce-process-checkout-nonce" value="([^"]+)"/)?.[1];
    if (!nonce) return { result: 'no checkout' };
    const body = new URLSearchParams({ 'woocommerce-process-checkout-nonce': nonce, billing_first_name: 'בדיקה', billing_last_name: 'אוטומטית',
      billing_country: 'IL', billing_address_1: 'רחוב הדמה 1', billing_city: 'תל אביב', billing_postcode: '6100000', billing_phone: '050-0000000',
      billing_email: `${RUN}@example.com`, payment_method: 'urban_test', urban_outcome: outcome });
    return (await this.request('/?wc-ajax=checkout', { method: 'POST', body })).json();
  }
}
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
      [['BASE-OFFICE', { 'INSTALL': 1, 'WIN-LIC': 1, 'WARRANTY-3Y': 1 }], 3920, []],
    ];
    for (const [input, total, codes] of cases) {
      const q = await c.quote(...input);
      assert.equal(q.total, total, JSON.stringify(input)); assert.deepEqual(q.errors.map((e) => e.code), codes);
    }
  });

  await test('valid order: separate lines, one build_ref, paid', async () => {
    const c = new Customer();
    assert.ok((await c.add('BASE-GAMING', { 'GPU-HIGH': 1, 'COOL-LIQ': 1, 'WARRANTY-3Y': 1 })).added);
    assert.equal((await c.checkout('approved')).result, 'success');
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
    const r = await c.store('checkout', { billing_address: { ...address, email: `${RUN}@example.com` }, shipping_address: address, payment_method: 'bacs' });
    assert.ok(r.status >= 400, `blocks checkout answered ${r.status}`);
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

  await test('declined, then a second try on the same order succeeds', async () => {
    const c = new Customer(); await c.add('BASE-OFFICE');
    const before = (await mine()).length;
    assert.equal((await c.checkout('declined')).result, 'failure');
    const first = newest(await mine()); assert.equal(first.status, 'failed'); assert.equal(first.date_paid, null);
    assert.equal((await c.checkout('approved')).result, 'success');
    const all = await mine(); const o = newest(all);
    assert.equal(all.length, before + 1); assert.equal(o.id, first.id); assert.equal(o.status, 'processing');
    assert.deepEqual(o.meta_data.find((m) => m.key === 'urban_payment_attempts').value.map((a) => a.status), ['declined', 'approved']);
  });

  await test('no answer from the provider stays pending', async () => {
    const c = new Customer(); await c.add('BASE-OFFICE');
    const r = await c.checkout('no_response'); assert.equal(r.result, 'success');
    const o = newest(await mine()); assert.equal(o.status, 'pending'); assert.equal(o.date_paid, null);
    assert.match(await c.html(r.redirect), /עוד לא קיבלנו אישור/);
  });

  await test('page is Hebrew, right to left, and products cannot be browsed', async () => {
    const html = await new Customer().html('/');
    assert.match(html, /<html[^>]*dir="rtl"[^>]*lang="he-IL"/); assert.match(html, /הרכבת מחשב/);
    assert.equal((await (await fetch(`${SHOP}/wp-json/wc/store/v1/products?catalog_visibility=visible`)).json()).length, 0);
  });
} finally {
  const orders = await mine();
  for (const o of orders) await api('DELETE', `orders/${o.id}?force=true`);
  console.log(`test orders deleted: ${orders.length}, left: ${(await mine()).length}`);
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
