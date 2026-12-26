// Builds or starts the lab board on http://localhost:3000 with the limited database role. Only this computer can open it.
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const mode = process.argv[2] === 'build' ? ['build'] : ['start', '-H', '127.0.0.1', '-p', '3000'];
const url = new URL(process.env.SUPABASE_DB_URL);
url.username = url.username.replace(/^postgres/, 'urban_app');
url.password = process.env.URBAN_APP_DB_PASSWORD;
const { PATH, Path, SystemRoot, TEMP, TMP, HOME, USERPROFILE, APPDATA, LOCALAPPDATA } = process.env;
// The board gets only what it needs, not every secret in .env
const env = { PATH: PATH ?? Path, SystemRoot, TEMP, TMP, HOME, USERPROFILE, APPDATA, LOCALAPPDATA, NEXT_TELEMETRY_DISABLED: '1',
  LAB_DB_URL: url.href, LAB_DB_CA: fs.readFileSync(new URL('../supabase/ca.crt', import.meta.url), 'utf8') };
const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', ...mode], { cwd: fileURLToPath(new URL('../lab-board', import.meta.url)), env, stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 1));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
