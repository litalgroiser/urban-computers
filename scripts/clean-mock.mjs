// Removes only the mock customers and deals, before the real workbook is loaded. Without --apply it only counts.
// Orders are never touched. A mock customer who has an order stays.
import { connect, transaction } from './lib/db.mjs';

const apply = process.argv.includes('--apply');
const db = await connect();
try {
  const deals = (await db.query("select id, kind from urban.opportunities where source = 'mock'")).rows;
  const customers = (await db.query("select id from urban.customers c where source = 'mock' and not exists (select 1 from urban.orders o where o.customer_id = c.id)")).rows;
  const kept = (await db.query("select count(*)::int as n from urban.customers c where source = 'mock' and exists (select 1 from urban.orders o where o.customer_id = c.id)")).rows[0].n;
  // The CRM first: if it fails in the middle, the ids are still in the database and the script can run again
  let inTheCrm = 0;
  if (!process.env.TARGET_DB_URL) {
    const { crm, inCrm } = await import('./lib/shop.mjs');
    const targets = [...deals.map((d) => [d.kind === 'lead' ? 'Lead' : 'Opportunity', d.id]), ...customers.map((c) => ['Contact', c.id])];
    for (let i = 0; i < targets.length; i += 5) {
      await Promise.all(targets.slice(i, i + 5).map(async ([entity, id]) => {
        for (const r of await inCrm(entity, id)) { inTheCrm++; if (apply) await crm('DELETE', `${entity}/${r.id}`); }
      }));
    }
  }
  if (apply) {
    await transaction(db, async () => {
      const ids = [...deals, ...customers].map((x) => x.id);
      await db.query("delete from urban.opportunities where source = 'mock'");
      await db.query('delete from urban.customers where id = any($1)', [customers.map((c) => c.id)]);
      await db.query("delete from urban.outbox where payload->>'id' = any($1)", [ids]);
      await db.query("delete from urban.import_batches b where source = 'mock' and not exists (select 1 from urban.customers c where c.import_batch_id = b.id)");
    });
  }
  console.log(JSON.stringify({ mode: apply ? 'removed' : 'count only, nothing removed', customers: customers.length, deals: deals.length, crm_records: inTheCrm, kept_because_of_orders: kept }));
} finally {
  await db.end();
}
