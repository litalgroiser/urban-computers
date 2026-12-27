// node scripts/profile.mjs <file.xlsx> [--mapping file.json]
// Describes a workbook before it is loaded: columns, types, gaps, repeats, and what the mapping does not cover.
// Prints values only for columns with a few repeating ones (such as a status), never names, phones or emails.
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import readXlsx from 'read-excel-file/node';

const { values: opt, positionals: [file] } = parseArgs({ allowPositionals: true, options: { mapping: { type: 'string', default: 'scripts/mapping.json' } } });
if (!file) { console.error('Usage: profile.mjs <file.xlsx> [--mapping file.json]'); process.exit(1); }
const mapping = JSON.parse(fs.readFileSync(opt.mapping, 'utf8'));
const typeOf = (v) => v instanceof Date ? 'date' : typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'boolean' : 'text';

for (const { sheet, data } of await readXlsx(file)) {
  const rows = data.slice(1).filter((r) => r.some((c) => c !== null && String(c).trim() !== ''));
  const m = Object.values(mapping.sheets).find((s) => s.sheet === sheet.trim());
  const columns = (data[0] ?? []).map((h, i) => String(h ?? `column ${i + 1}`).trim());
  console.log(`\n${sheet}: ${rows.length} rows${m ? '' : ' (not in the mapping)'}`);
  const mapped = m ? Object.values(m.fields).flatMap((f) => (f.type === 'join' ? f.parts.map((p) => p.column) : f.column)) : [];
  console.table(columns.map((name, i) => {
    const values = rows.map((r) => r[i]).filter((v) => v !== null && v !== undefined && String(v).trim() !== '');
    const count = {}; for (const v of values) { const k = String(v instanceof Date ? v.toISOString().slice(0, 10) : v).trim(); count[k] = (count[k] ?? 0) + 1; }
    const types = {}; for (const v of values) types[typeOf(v)] = (types[typeOf(v)] ?? 0) + 1;
    const distinct = Object.keys(count).length;
    return { column: name, mapped: mapped.includes(name) ? 'yes' : 'no', missing: rows.length - values.length, types: Object.entries(types).map(([t, n]) => `${t} ${n}`).join(', '),
      distinct, repeated: values.length - distinct, values: distinct <= 12 && distinct < values.length / 3 ? Object.entries(count).map(([v, n]) => `${v} (${n})`).join(', ') : '' };
  }));
  const gone = mapped.filter((c) => !columns.includes(c));
  if (gone.length) console.log(`In the mapping but not in the sheet: ${gone.join(', ')}`);
}
