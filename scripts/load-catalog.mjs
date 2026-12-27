// Loads rules/catalog.json into Postgres. A changed price adds a history row and never edits the old one.
import fs from 'node:fs';
import { connect, transaction } from './lib/db.mjs';

const catalog = JSON.parse(fs.readFileSync(process.env.CATALOG_FILE || new URL('../rules/catalog.json', import.meta.url), 'utf8'));
const REQUIRES_ISSUE = { 'GPU-MID': 'GPU_NEEDS_PSU', INSTALL: 'INSTALL_NEEDS_WINDOWS' };

const components = [
  ...Object.entries(catalog.bases).map(([code, b]) => ({ code, ...b, kind: 'base' })),
  ...Object.entries(catalog.components).map(([code, c]) => ({ code, ...c })),
];
const rules = [
  ...Object.entries(catalog.components).flatMap(([code, c]) => [
    ...(c.requires ?? []).map((target) => [code, 'requires', target, REQUIRES_ISSUE[code] ?? 'MISSING_REQUIRED']),
    ...(c.onlyBase ? [[code, 'only_base', c.onlyBase, 'GAMING_ONLY']] : []),
  ]),
  ...Object.entries(catalog.bases).flatMap(([base, b]) =>
    b.includedCodes.map((code) => [code, 'included_in_base', base, 'ALREADY_INCLUDED'])),
];

const db = await connect();
try {
  const newPrices = await transaction(db, async () => {
    let changed = 0;
    for (const c of components) {
      await db.query(`insert into urban.components (code, name, kind, ram_gb, max_ram_gb, max_per_build, percent_of_computer)
        values ($1,$2,$3,$4,$5,$6,$7) on conflict (code) do update set name = excluded.name, kind = excluded.kind,
        ram_gb = excluded.ram_gb, max_ram_gb = excluded.max_ram_gb, max_per_build = excluded.max_per_build,
        percent_of_computer = excluded.percent_of_computer`,
      [c.code, c.name, c.kind, c.ramGb ?? 0, c.maxRamGb ?? null, c.maxPerBuild ?? null, c.percentOfComputer ?? null]);
      if (c.price === undefined) continue;
      const { rowCount } = await db.query(`insert into urban.component_prices (component_code, valid_from, price)
        select $1::text, case when exists (select 1 from urban.component_prices where component_code = $1) then now() else '-infinity' end, $2::numeric
        where $2::numeric is distinct from (select price from urban.component_prices where component_code = $1 order by valid_from desc limit 1)`,
      [c.code, c.price]);
      changed += rowCount;
    }
    await db.query('delete from urban.component_rules');
    for (const r of rules) await db.query('insert into urban.component_rules values ($1,$2,$3,$4)', r);
    return changed;
  });
  console.log(`catalog: ${components.length} components, ${rules.length} rules, ${newPrices} new prices`);
} finally {
  await db.end();
}
