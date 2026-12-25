// A shop customer and an API client, shared by the shop and flow tests.
export const SHOP = 'http://localhost:8080';
export const RUN = `urban-test-${Date.now()}`;
const auth = `Basic ${Buffer.from(`${process.env.WC_API_KEY}:${process.env.WC_API_SECRET}`).toString('base64')}`;
export const api = async (method, path, body) => {
  const r = await fetch(`${SHOP}/wp-json/wc/v3/${path}`, { method, body: body && JSON.stringify(body),
    headers: { authorization: auth, 'x-forwarded-proto': 'https', 'content-type': 'application/json' } });
  const data = await r.json();
  if (!r.ok) throw new Error(`API ${r.status} ${data.code}`);
  return data;
};

export class Customer {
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

// Removes the given test orders of this run from Postgres, after they were deleted in the shop.
export async function cleanDatabase(db, ids) {
  await new Promise((r) => setTimeout(r, 3000)); // let messages that are already on the way finish
  await db.query(`with gone as (delete from urban.orders where is_test and woo_order_id = any($1) returning id, customer_id),
    sent as (delete from urban.outbox where payload->>'order_id' in (select id::text from gone))
    select 1`, [ids]);
  await db.query(`delete from urban.customers c where c.source = 'shop' and c.email = $1
    and not exists (select 1 from urban.orders o where o.customer_id = c.id)`, [`${RUN}@example.com`]);
  return (await db.query('select count(*)::int as n from urban.orders where woo_order_id = any($1)', [ids])).rows[0].n;
}
