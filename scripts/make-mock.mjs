// Creates two MOCK workbooks with a fixed seed. The problems in them are our guesses, not findings about the real file.
import fs from 'node:fs';
import writeXlsx from 'write-excel-file/node';

let seed = 20261225;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const first = ['נועה', 'איתי', 'תמר', 'עומר', 'יעל', 'גיא', 'מאיה', 'אורי', 'שירה', 'דניאל'];
const last = ['כהן', 'לוי', 'מזרחי', 'פרץ', 'ביטון', 'אברהם'];
const reps = ['דנה', 'נציג דמה א', 'נציג דמה ב'];
const date = () => new Date(Date.UTC(2026, Math.floor(rnd() * 11), 1 + Math.floor(rnd() * 28)));
const digits = (i) => `050${String(1000000 + i * 7919).slice(-7)}`;
const shapes = [(p) => p, (p) => `${p.slice(0, 3)}-${p.slice(3)}`, (p) => `+972 ${p.slice(1, 3)} ${p.slice(3)}`, (p) => Number(p)];
const dmy = (d) => `${d.getUTCDate()}/${d.getUTCMonth() + 1}/${d.getUTCFullYear()}`;

// 57 different people, then 3 deliberate repeats = 60 rows
const people = Array.from({ length: 57 }, (_, i) => ({
  name: `${first[i % 10]} ${last[Math.floor(i / 10)]}`, phone: digits(i), email: `mock${i + 1}@example.com`,
}));
const customers = people.map((p, i) => [`C-${i + 1}`, p.name, i % 5 === 0 ? `חברת דמה ${i + 1}` : null,
  shapes[i % 4](p.phone), i % 9 === 4 ? null : p.email, pick(reps), date()]);
customers[7][6] = dmy(customers[7][6]);             // date as text
customers[20][3] = null; customers[20][4] = null;   // no phone and no email
customers.push(
  ['C-58', people[2].name, null, shapes[1](people[2].phone), people[2].email, 'דנה', date()],   // same person, other phone format
  ['C-59', people[5].name, null, null, people[5].email.toUpperCase(), 'דנה', date()],           // same person, email only
  ['C-60', 'רוני דמה', null, people[9].phone, 'mock60@example.com', 'דנה', date()]);            // same phone, other name

const leads = Array.from({ length: 40 }, (_, i) => {
  const known = i % 8 === 0 ? people[i] : null;
  return [`L-${i + 1}`, known?.name ?? `ליד דמה ${i + 1}`, shapes[i % 4](known?.phone ?? digits(100 + i)),
    known?.email ?? `lead${i + 1}@example.com`, pick(['חדש', 'new', 'בטיפול', 'לא רלוונטי']), pick(reps), date()];
});
leads[11][4] = 'אולי';                              // unknown status

const deals = Array.from({ length: 50 }, (_, i) => {
  const p = people[(i * 3) % 57];
  const amount = 2800 + Math.floor(rnd() * 60) * 100;
  return [`O-${i + 1}`, p.name, shapes[(i + 1) % 4](p.phone), pick(['מחשב משרדי', 'מחשב גיימינג']),
    i % 6 === 0 ? `₪${amount.toLocaleString('en-US')}` : amount, pick(['פתוח', 'נסגר', 'סגור-זכייה', 'WON', 'אבוד']), pick(reps), date()];
});
deals[3][4] = null; deals[3][5] = 'נסגר';           // closed deal without an amount
deals[13][7] = '31/02/2026';                        // impossible date

const cell = (v) => v === null ? null : v instanceof Date ? { value: v, type: Date, format: 'dd/mm/yyyy' } : { value: v, type: typeof v === 'number' ? Number : String };
const save = (file, sheets) => writeXlsx(sheets.map(([sheet, head, rows]) => ({ sheet, data: [head, ...rows].map((r) => r.map(cell)) }))).toFile(file);

fs.mkdirSync('data/mock', { recursive: true });
await save('data/mock/urban-mock.xlsx', [
  ['לקוחות', ['מספר לקוח', 'שם', 'חברה', 'טלפון', 'מייל', 'נציג', 'תאריך הצטרפות'], customers],
  ['לידים', ['מספר ליד', 'שם', 'טלפון', 'מייל', 'סטטוס', 'נציג', 'תאריך'], leads],
  ['הזדמנויות', ['מספר', 'לקוח', 'טלפון', 'מוצר', 'סכום', 'סטטוס', 'נציג', 'תאריך פתיחה'], deals]]);
// Same data, other sheet and column names, one extra column. Must load by changing the mapping only.
await save('data/mock/urban-mock-renamed.xlsx', [
  ['Customers', ['Notes', 'ID', 'Full name', 'Company', 'Mobile', 'E-mail', 'Owner', 'Joined'], customers.map((r) => ['mock note', ...r])],
  ['Leads', ['ID', 'Contact', 'Mobile', 'E-mail', 'Stage', 'Owner', 'Created'], leads],
  ['Deals', ['ID', 'Client', 'Mobile', 'Product', 'Value', 'Stage', 'Owner', 'Opened'], deals]]);
console.log(`mock files written: ${customers.length} customers, ${leads.length} leads, ${deals.length} opportunities`);
