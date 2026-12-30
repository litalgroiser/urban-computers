import 'server-only';
import { Pool } from 'pg';

// One small pool per process. The limited role and the certificate come from scripts/lab.mjs.
const globalDb = globalThis as unknown as { labPool?: Pool };
const pool = () => (globalDb.labPool ??= new Pool({
  connectionString: process.env.LAB_DB_URL,
  ssl: process.env.LAB_DB_CA ? { ca: process.env.LAB_DB_CA } : undefined,
  max: 3,
}));

export type Build = {
  build_id: string; seq: number; computers: string; status: string; base_name: string; order_number: string; woo_order_id: string;
  hold_reason: string | null; order_status: string; ordered_at: Date; customer: string | null; step_id: string | null; step: string | null;
  started_at: Date | null; max_hours: number | null; overdue: boolean | null; waiting_for: string; extras: string | null;
  parts: { id: string; name: string; qty: number; status: 'needed' | 'ordered' | 'arrived' }[];
  steps: { step: string; done: boolean }[];
};
export type HeldOrder = { woo_order_id: string; order_number: string; customer: string | null; ordered_at: Date; issues: string | null };

export type DoneBuild = {
  build_id: string; seq: number; computers: string; status: 'shipped' | 'closed'; base_name: string; order_number: string; woo_order_id: string; order_status: string;
  customer: string | null; ordered_at: Date; finished_at: Date | null; parts: Build['parts']; steps: { step: string; done_at: string | null }[];
};

export type Component = { code: string; name: string; ram_gb: number; included: string[] };

export async function readBoard() {
  const [builds, held, components, done] = await Promise.all([
    pool().query<Build>('select * from urban.lab_board order by ordered_at, order_number, base_name, seq'),
    pool().query<HeldOrder>('select * from urban.lab_held_orders order by ordered_at'),
    // Only for the pictures: which part is which, and what a base model already has inside
    pool().query<Component>(`select c.code, c.name, c.ram_gb, coalesce((select array_agg(r.component_code) from urban.component_rules r
      where r.rule = 'included_in_base' and r.target_code = c.code), '{}') as included from urban.components c`),
    pool().query<{ n: number }>("select count(*)::int as n from urban.builds where status in ('shipped','closed')"),
  ]);
  return { builds: builds.rows, held: held.rows, done: done.rows[0].n, components: new Map(components.rows.map((c) => [c.name, c])) };
}

/** Computers that left the lab: sent to the customer, or stopped after a refund or a cancellation. The latest first. */
export async function readHistory(limit: number) {
  return (await pool().query<DoneBuild>(`
    with b as (select b.*, count(*) over (partition by b.order_id, b.build_ref) as computers from urban.builds b)
    select b.id as build_id, b.seq, b.computers, b.status, base.name as base_name, o.order_number, o.woo_order_id, o.status as order_status,
           cu.full_name as customer, coalesce(o.paid_at, o.created_at) as ordered_at,
           case b.status when 'shipped' then (select max(s.done_at) from urban.build_steps s where s.build_id = b.id)
             else (select max(e.happened_at) from urban.events e where e.kind = 'build_closed' and e.details ->> 'build_id' = b.id::text) end as finished_at,
           (select jsonb_agg(jsonb_build_object('id', p.id, 'name', c.name, 'qty', p.qty, 'status', p.status) order by c.kind, c.name)
            from urban.build_parts p join urban.components c on c.code = p.code where p.build_id = b.id) as parts,
           (select jsonb_agg(jsonb_build_object('step', s.step, 'done_at', s.done_at) order by s.position) from urban.build_steps s where s.build_id = b.id) as steps
    from b join urban.orders o on o.id = b.order_id join urban.components base on base.code = b.base_code left join urban.customers cu on cu.id = o.customer_id
    where b.status in ('shipped','closed') order by finished_at desc nulls last, b.seq limit $1`, [limit])).rows;
}

export const query = (sql: string, params: unknown[]) => pool().query(sql, params);
