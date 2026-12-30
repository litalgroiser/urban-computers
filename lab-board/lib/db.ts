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

export type Component = { code: string; name: string; ram_gb: number; included: string[] };

export async function readBoard() {
  const [builds, held, components] = await Promise.all([
    pool().query<Build>('select * from urban.lab_board order by ordered_at, order_number, base_name, seq'),
    pool().query<HeldOrder>('select * from urban.lab_held_orders order by ordered_at'),
    // Only for the pictures: which part is which, and what a base model already has inside
    pool().query<Component>(`select c.code, c.name, c.ram_gb, coalesce((select array_agg(r.component_code) from urban.component_rules r
      where r.rule = 'included_in_base' and r.target_code = c.code), '{}') as included from urban.components c`),
  ]);
  return { builds: builds.rows, held: held.rows, components: new Map(components.rows.map((c) => [c.name, c])) };
}

export const query = (sql: string, params: unknown[]) => pool().query(sql, params);
