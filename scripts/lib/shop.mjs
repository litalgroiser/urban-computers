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

export const crm = async (method, path) => {
  const r = await fetch(`http://127.0.0.1:8081/api/v1/${path}`, { method, headers: { 'Espo-Authorization': Buffer.from(`admin:${process.env.CRM_ADMIN_PASSWORD}`).toString('base64') } });
  if (!r.ok) throw new Error(`CRM ${r.status}`);
  return r.json();
};
export const inCrm = async (entity, urbanId) => (await crm('GET', `${entity}?where[0][type]=equals&where[0][attribute]=cUrbanId&where[0][value]=${urbanId}`)).list;

// Removes the given test orders of this run from Postgres and the CRM, after they were deleted in the shop.
export async function cleanDatabase(db, ids) {
  await new Promise((r) => setTimeout(r, 3000)); // let messages that are already on the way finish
  // Let the CRM sync finish with these records first. A record it is sending now would be created after the cleanup.
  for (let i = 0; i < 60; i++) {
    const { n } = (await db.query(`select count(*)::int as n from urban.outbox where sent_at is null and payload->>'id' in
      (select id::text from urban.orders where woo_order_id = any($1) union select customer_id::text from urban.orders where woo_order_id = any($1))`, [ids])).rows[0];
    if (n === 0) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  const orders = (await db.query('delete from urban.orders where is_test and woo_order_id = any($1) returning id', [ids])).rows;
  const customers = (await db.query(`delete from urban.customers c where c.source = 'shop' and c.email = $1
    and not exists (select 1 from urban.orders o where o.customer_id = c.id) returning id`, [`${RUN}@example.com`])).rows;
  const gone = [...orders, ...customers].map((x) => x.id);
  await db.query("delete from urban.outbox where payload->>'id' = any($1)", [gone]);
  await new Promise((r) => setTimeout(r, 3000)); // a CRM update may be on its way
  await Promise.all([...orders.flatMap((o) => [['Opportunity', o.id], ['Task', o.id]]), ...customers.map((c) => ['Contact', c.id])].map(async ([entity, id]) => {
    for (const x of await inCrm(entity, id)) await crm('DELETE', `${entity}/${x.id}`);
  }));
  return (await db.query('select count(*)::int as n from urban.orders where woo_order_id = any($1)', [ids])).rows[0].n;
}
