// node scripts/import.mjs <file.xlsx> --source mock|excel [--mapping file.json] [--dry-run]
// The sales team's workbook is loaded with --mapping scripts/mapping-excel.json
// Every row is kept in staging_rows with its outcome. A dry run does the same work and rolls it back.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import readXlsx from 'read-excel-file/node';
import { connect } from './lib/db.mjs';

const { values: opt, positionals: [file] } = parseArgs({ allowPositionals: true, options: {
  source: { type: 'string' }, mapping: { type: 'string', default: 'scripts/mapping.json' }, 'dry-run': { type: 'boolean', default: false } } });
if (!file || !['mock', 'excel'].includes(opt.source)) {
  console.error('Usage: import.mjs <file.xlsx> --source mock|excel [--mapping file.json] [--dry-run]');
  process.exit(1);
}
const mapping = JSON.parse(fs.readFileSync(opt.mapping, 'utf8'));
const text = (v) => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim().replace(/\s+/g, ' '));

function toDate(v) {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const t = text(v);
  const iso = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  const dmy = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/); // day first, as written in Israel
  const [y, m, d] = iso ? iso.slice(1).map(Number) : dmy ? dmy.slice(1).map(Number).reverse() : [];
  const date = new Date(Date.UTC(y, m - 1, d));
  if (!y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) throw new Error(`invalid date: ${t}`);
  return date.toISOString().slice(0, 10);
}
function toAmount(v) {
  const n = typeof v === 'number' ? v : Number(text(v).replace(/₪|ש["״]ח|[,\s]/g, ''));
  if (!Number.isFinite(n) || n < 0) throw new Error(`invalid amount: ${v}`);
  return n;
}
function toStatus(v) {
  const s = mapping.statusValues[text(v).toLowerCase()];
  if (!s) throw new Error(`unknown status: ${v}`);
  return s;
}
// One text out of several columns, for example the parts of a computer
const join = (f, row) => f.parts.map((p) => { const v = text(row[p.column]); return v === null || p.skip?.includes(v) ? null : p.text.replace('{}', v); }).filter(Boolean).join(', ') || null;
const columnsOf = (m) => Object.values(m.fields).flatMap((f) => (f.type === 'join' ? f.parts.map((p) => p.column) : f.column));
const convert = { text, phone: text, email: text, date: toDate, amount: toAmount, status: toStatus };

// 1. Read the workbook and turn each row into one record, with every problem collected
const sheets = await readXlsx(file);
const rows = [];
const notes = [];
for (const [kind, m] of Object.entries(mapping.sheets)) {
  const found = sheets.find((s) => s.sheet.trim() === m.sheet);
  if (!found) throw new Error(`Sheet "${m.sheet}" is missing. Found: ${sheets.map((s) => s.sheet).join(', ')}`);
  const head = (found.data[0] ?? []).map((h, i) => text(h) ?? `column ${i + 1}`);
  const mapped = columnsOf(m);
  const missing = mapped.filter((c) => !head.includes(c));
  if (missing.length) throw new Error(`Sheet "${m.sheet}" has no column: ${missing.join(', ')}`);
  const extra = head.filter((h) => !mapped.includes(h));
  if (extra.length) notes.push(`"${m.sheet}": columns kept in staging only: ${extra.join(', ')}`);
  found.data.slice(1).forEach((cells, i) => {
    if (cells.every((c) => text(c) === null)) return;
    const r = { kind, sheet: m.sheet, row: i + 2, raw: Object.fromEntries(head.map((h, j) => [h, cells[j] ?? null])), problems: [] };
    for (const [name, f] of Object.entries(m.fields)) {
      if (f.type === 'join') { r[name] = join(f, r.raw); continue; }
      const v = cells[head.indexOf(f.column)];
      r[name] = null;
      if (text(v) === null) { if (f.required) r.problems.push(`missing ${name}`); continue; }
      try { r[name] = convert[f.type](v); } catch (e) { r.problems.push(e.message); }
    }
    rows.push(r);
  });
}
const mappedSheets = Object.values(mapping.sheets).map((m) => m.sheet);
const unread = sheets.map((s) => s.sheet).filter((s) => !mappedSheets.includes(s.trim()));
if (unread.length) notes.push(`sheets not in the mapping, not read: ${unread.join(', ')}`);

const db = await connect();
try {
  await db.query('begin');
  await db.query("select pg_advisory_xact_lock(hashtext('urban-import'))");

  // 2. Phone and email are normalized by the same SQL functions the orders use
  const { rows: norm } = await db.query(`select x.i, urban.normalize_phone(x.phone) as phone, urban.normalize_email(x.email) as email
    from jsonb_to_recordset($1::jsonb) as x(i int, phone text, email text)`,
  [JSON.stringify(rows.map((r, i) => ({ i, phone: r.phone, email: r.email })))]);
  for (const n of norm) {
    const r = rows[n.i];
    if (r.phone && !n.phone) r.problems.push(`invalid phone: ${r.phone}`);
    if (r.email && !n.email) r.problems.push(`invalid email: ${r.email}`);
    r.phone = n.phone; r.email = n.email;
  }

  const sha = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const batch = (await db.query(`insert into urban.import_batches (source, file_name, file_sha256) values ($1,$2,$3)
    on conflict (source, file_sha256) do update set file_name = excluded.file_name returning id`,
  [opt.source, path.basename(file), sha])).rows[0].id;

  // 3. Decide what happens to each row
  const people = (await db.query('select id, full_name as name, phone, email from urban.customers')).rows;
  const newPeople = [], matches = [], deals = [];
  const byKey = new Map(); // the customer or the lead that a number in the workbook belongs to
  const outcome = (r, value, reason = null) => { r.outcome = value; r.reason = reason; };
  const contact = (r) => people.filter((p) => (r.phone && p.phone === r.phone) || (r.email && p.email === r.email));

  for (const r of rows.filter((x) => x.kind === 'customers')) {
    if (!r.phone && !r.email) r.problems.push('no usable phone or email');
    if (r.problems.length) { outcome(r, 'pending', r.problems.join('; ')); continue; }
    const same = contact(r);
    const twin = same.find((p) => p.name === r.name);
    if (twin) { byKey.set(r.key, twin); outcome(r, 'merged', 'same name with the same phone or email'); continue; }
    const p = { id: randomUUID(), name: r.name, company: r.company, phone: r.phone, email: r.email, owner: r.owner, created: r.date };
    for (const other of same) {
      const [a, b] = [p.id, other.id].sort();
      matches.push({ a, b, reason: 'same phone or email, different name' });
    }
    people.push(p); newPeople.push(p); byKey.set(r.key, p);
    outcome(r, 'loaded', same.length ? 'needs a check: same phone or email as another customer' : null);
  }
  const seen = new Set();
  for (const r of rows.filter((x) => x.kind !== 'customers')) {
    if (r.status === 'won' && r.amount == null && r.kind === 'opportunities') r.problems.push('closed deal without an amount');
    const key = `${r.kind}:${r.key}`;
    if (r.key && seen.has(key)) r.problems.push(`repeated number: ${r.key}`);
    seen.add(key);
    const target = r.ref && byKey.get(r.ref);
    if (r.ref && !target) r.problems.push(`no loaded customer or lead with number ${r.ref}`);
    if (r.problems.length) { outcome(r, 'pending', r.problems.join('; ')); continue; }
    const same = r.ref ? [] : contact(r);
    const owner = target?.lead ? target.owner : target ?? same.find((p) => p.name === r.name) ?? (same.length === 1 && !r.name ? same[0] : null);
    if (target) { r.phone = target.phone; r.email = target.email; }
    if (r.kind === 'leads') byKey.set(r.key, { lead: true, owner, phone: r.phone, email: r.email });
    // The finance rule: a full refund opens the deal again. In the workbook it is written only in the notes.
    const reopen = mapping.sheets[r.kind].reopenWhenNoteHas;
    const reopened = Boolean(reopen && r.status === 'won' && r.note?.includes(reopen));
    if (reopened) r.status = 'in_progress';
    deals.push({ source_key: key, kind: r.kind === 'leads' ? 'lead' : 'opportunity', customer_id: owner?.id ?? null, contact_name: r.name,
      phone: r.phone, email: r.email, title: r.title ?? null, amount: r.amount ?? null, status: r.status, owner_rep: r.owner, opened_on: r.date, closed_on: r.closed ?? null, note: r.note ?? null });
    outcome(r, 'loaded', reopened ? 'opened again: the note says it was fully refunded' : !owner && same.length ? 'contact matches a customer with another name, not linked' : null);
  }

  // 4. Write everything in a few bulk statements
  await db.query(`insert into urban.customers (id, full_name, company, phone, email, owner_rep, source, import_batch_id, created_at)
    select x.id, x.name, x.company, x.phone, x.email, x.owner, $2, $3, coalesce(x.created, now())
    from jsonb_to_recordset($1::jsonb) as x(id uuid, name text, company text, phone text, email text, owner text, created timestamptz)`,
  [JSON.stringify(newPeople), opt.source, batch]);
  await db.query(`insert into urban.customer_matches (customer_a, customer_b, reason)
    select x.a, x.b, x.reason from jsonb_to_recordset($1::jsonb) as x(a uuid, b uuid, reason text) on conflict do nothing`, [JSON.stringify(matches)]);
  const saved = await db.query(`insert into urban.opportunities (source, source_key, kind, customer_id, contact_name, phone, email, title, amount, status, owner_rep, opened_on, closed_on, note, import_batch_id)
    select $2, x.source_key, x.kind, x.customer_id, x.contact_name, x.phone, x.email, x.title, x.amount, x.status, x.owner_rep, x.opened_on, x.closed_on, x.note, $3
    from jsonb_to_recordset($1::jsonb) as x(source_key text, kind text, customer_id uuid, contact_name text, phone text, email text, title text, amount numeric, status text, owner_rep text, opened_on date, closed_on date, note text)
    on conflict (source, source_key) do update set customer_id = excluded.customer_id, contact_name = excluded.contact_name, phone = excluded.phone,
      email = excluded.email, title = excluded.title, amount = excluded.amount, status = excluded.status, owner_rep = excluded.owner_rep,
      opened_on = excluded.opened_on, closed_on = excluded.closed_on, note = excluded.note, import_batch_id = excluded.import_batch_id
    returning (xmax = 0) as is_new`, [JSON.stringify(deals), opt.source, batch]);
  const count = (list, o) => list.filter((r) => r.outcome === o).length;
  const summary = { sheets: Object.fromEntries(Object.keys(mapping.sheets).map((k) => {
    const list = rows.filter((r) => r.kind === k);
    return [k, { read: list.length, loaded: count(list, 'loaded'), merged: count(list, 'merged'), pending: count(list, 'pending') }];
  })), new_customers: newPeople.length, new_opportunities: saved.rows.filter((r) => r.is_new).length, matches_to_check: matches.length };
  await db.query(`insert into urban.staging_rows (batch_id, sheet, row_number, raw, outcome, reason)
    select $2, x.sheet, x.row, x.raw, x.outcome, x.reason from jsonb_to_recordset($1::jsonb) as x(sheet text, row int, raw jsonb, outcome text, reason text)
    on conflict (batch_id, sheet, row_number) do update set raw = excluded.raw, outcome = excluded.outcome, reason = excluded.reason`,
  [JSON.stringify(rows.map(({ sheet, row, raw, outcome: o, reason }) => ({ sheet, row, raw, outcome: o, reason }))), batch]);
  await db.query('update urban.import_batches set summary = $2, loaded_at = now() where id = $1', [batch, summary]);
  await db.query(opt['dry-run'] ? 'rollback' : 'commit');

  console.log(JSON.stringify({ mode: opt['dry-run'] ? 'dry-run, nothing saved' : 'saved', source: opt.source, ...summary, notes,
    to_check: rows.filter((r) => r.outcome === 'loaded' && r.reason).map((r) => `${r.sheet} row ${r.row}: ${r.reason}`),
    pending: rows.filter((r) => r.outcome === 'pending').map((r) => `${r.sheet} row ${r.row}: ${r.reason}`) }, null, 2));
} catch (e) {
  await db.query('rollback').catch(() => {});
  throw e;
} finally {
  await db.end();
}
