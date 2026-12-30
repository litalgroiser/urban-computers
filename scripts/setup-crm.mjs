// Sets up EspoCRM: Urban fields and layouts, shekels, reps and a limited API user. Safe to run again. Prints no secrets.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { connect } from './lib/db.mjs';

const REPS = [['dana', 'דנה'], ['rep-a', 'נציג דמה א'], ['rep-b', 'נציג דמה ב']];
const auth = Buffer.from(`admin:${process.env.CRM_ADMIN_PASSWORD}`).toString('base64');
const crm = async (method, path, body) => {
  const r = await fetch(`http://127.0.0.1:8081/api/v1/${path}`, { method, body: body && JSON.stringify(body), headers: { 'Espo-Authorization': auth, 'content-type': 'application/json' } });
  if (!r.ok) throw new Error(`CRM ${method} ${path.split('?')[0]}: ${r.status} ${r.headers.get('x-status-reason') ?? ''}`);
  return r.json();
};
const run = (args, input) => {
  const r = spawnSync('docker', ['compose', 'exec', '-T', ...args], { input });
  if (r.status !== 0) throw new Error(`${args.join(' ')}: ${r.stderr}${r.stdout}`);
};
const findOrCreate = async (entity, field, value, body) =>
  (await crm('GET', `${entity}?maxSize=1&where[0][type]=equals&where[0][attribute]=${field}&where[0][value]=${encodeURIComponent(value)}`)).list[0]
  ?? crm('POST', entity, { [field]: value, ...body });

const tar = spawnSync('tar', ['-cf', '-', '-C', 'crm/custom', 'Resources'], { maxBuffer: 1e7 });
if (tar.status !== 0) throw new Error(`tar failed: ${tar.stderr}`);
run(['-u', 'www-data', 'crm', 'sh', '-c', 'mkdir -p custom/Espo/Custom && tar -xf - -C custom/Espo/Custom'], tar.stdout);
// The shop look: style, fonts and logo files go to client/custom, which the CRM serves as is
const look = spawnSync('tar', ['-cf', '-', '-C', 'crm/client', 'css', 'fonts', 'img'], { maxBuffer: 1e7 });
if (look.status !== 0) throw new Error(`tar failed: ${look.stderr}`);
run(['-u', 'www-data', 'crm', 'sh', '-c', 'mkdir -p client/custom && tar -xf - -C client/custom'], look.stdout);
// The address of the style file changes with its content. Without this, browsers keep showing the previous design
const version = createHash('sha256').update(fs.readFileSync('crm/client/css/urban.css')).digest('hex').slice(0, 10);
run(['-u', 'www-data', 'crm', 'sed', '-i', `s/urban\\.css/urban.css?v=${version}/`, 'custom/Espo/Custom/Resources/metadata/app/client.json']);
run(['-u', 'www-data', 'crm', 'php', 'command.php', 'rebuild']);

await crm('PUT', 'Settings', { currencyList: ['ILS'], defaultCurrency: 'ILS', currencyDecimalPlaces: null, baseCurrency: 'ILS', timeZone: 'Asia/Jerusalem', dateFormat: 'DD/MM/YYYY',
  timeFormat: 'HH:mm', phoneNumberPreferredCountryList: ['il'], applicationName: 'אורבן מחשבים' });
// The home page: the latest deals and customers of the whole company, instead of the personal activity of the user, which is empty here
const cell = (...names) => names.map((name) => ({ name, ...(name === 'name' && { link: true }) }));
const latest = (id, title, entityType, sortBy, x, rows) => ({
  place: { id, name: 'Records', x, y: 0, width: 2, height: 6 },
  options: { title, entityType, displayRecords: 10, sortBy, sortDirection: 'desc', autorefreshInterval: 1, expandedLayout: { rows } },
});
const home = [
  latest('urban-deals', 'עסקאות אחרונות', 'Opportunity', 'createdAt', 0, [cell('name'), cell('stage', 'amount', 'assignedUser')]),
  latest('urban-customers', 'לקוחות אחרונים', 'Contact', 'modifiedAt', 2, [cell('name'), cell('cUrbanStatus', 'cUrbanTotal', 'assignedUser')]),
];
await crm('PUT', 'Settings', { dashboardLayout: [{ name: 'אורבן מחשבים', layout: home.map((d) => d.place) }], dashletsOptions: Object.fromEntries(home.map((d) => [d.place.id, d.options])) });
// The logo on the login page and above the menu. Uploaded again only when the file changed
const logoFile = fs.readFileSync('crm/client/img/logo.png');
const { companyLogoId } = await crm('GET', 'Settings');
const current = companyLogoId ? await crm('GET', `Attachment/${companyLogoId}`).catch(() => null) : null;
if (current?.size !== logoFile.length) {
  const logo = await crm('POST', 'Attachment', { name: 'urban-logo.png', type: 'image/png', role: 'Attachment', relatedType: 'Settings', field: 'companyLogo',
    file: `data:image/png;base64,${logoFile.toString('base64')}` });
  await crm('PUT', 'Settings', { companyLogoId: logo.id, companyLogoName: logo.name });
}

const full = { create: 'yes', read: 'all', edit: 'all', delete: 'no', stream: 'no' };
// Reads users only so that it can assign a customer to a rep
const permissions = { assignmentPermission: 'all', userPermission: 'all',
  data: { Contact: full, Opportunity: full, Lead: full, Task: full, User: { read: 'all', edit: 'no' }, Account: false } };
const role = await findOrCreate('Role', 'name', 'Urban integration', permissions);
await crm('PUT', `Role/${role.id}`, permissions);
const reps = [];
for (const [userName, lastName] of REPS) {
  const user = await findOrCreate('User', 'userName', userName, { lastName, type: 'regular', isActive: true, password: `${randomBytes(18).toString('base64url')}aA1!`, sendAccessInfo: false });
  reps.push([lastName, user.id]);
}
let api = await findOrCreate('User', 'userName', 'urban-n8n', { lastName: 'n8n', type: 'api', isActive: true, authMethod: 'ApiKey', rolesIds: [role.id] });
api = await crm('GET', `User/${api.id}`);
if (!api.apiKey) throw new Error('EspoCRM did not return an API key');
const env = fs.readFileSync('.env', 'utf8');
const line = `CRM_API_TOKEN=${api.apiKey}`;
fs.writeFileSync('.env', /^CRM_API_TOKEN=.*$/m.test(env) ? env.replace(/^CRM_API_TOKEN=.*$/m, line) : `${env.replace(/\n*$/, '\n')}${line}\n`);

const test = await fetch('http://127.0.0.1:8081/api/v1/Contact?maxSize=1', { headers: { 'X-Api-Key': api.apiKey } });
const denied = await fetch('http://127.0.0.1:8081/api/v1/Role?maxSize=1', { headers: { 'X-Api-Key': api.apiKey } });
const db = await connect();
for (const r of reps) await db.query('insert into urban.reps values ($1,$2) on conflict (name) do update set crm_user_id = excluded.crm_user_id', r);
await db.end();
console.log(`crm: ${reps.length} reps, API user reads contacts: ${test.status}, reads roles: ${denied.status}`);
