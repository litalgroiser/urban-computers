// Creates .env from .env.example, or fills secrets that are still missing. Never prints or replaces a value.
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';

// WooCommerce stores API secrets in 43 characters, so they need its own format
const PREFIX = { WC_API_KEY: 'ck_', WC_API_SECRET: 'cs_' };
const secret = (name) => (PREFIX[name] ? PREFIX[name] + randomBytes(20).toString('hex') : randomBytes(24).toString('hex'));

const example = fs.readFileSync('.env.example', 'utf8');
const exists = fs.existsSync('.env');
let env = exists ? fs.readFileSync('.env', 'utf8') : example;
// Comes from an outside provider, so it is never generated here
const EXTERNAL = ['GEMINI_API_KEY'];
const added = [];
for (const [, name] of example.matchAll(/^([A-Z0-9_]*(?:PASSWORD|SECRET|KEY))=$/gm)) {
  const line = new RegExp(`^${name}=(.*)$`, 'm');
  if (line.exec(env)?.[1].trim()) continue;
  if (EXTERNAL.includes(name)) {
    if (!line.test(env)) env = `${env.replace(/\n*$/, '\n')}${name}=\n`;
    continue;
  }
  const value = `${name}=${secret(name)}`;
  env = line.test(env) ? env.replace(line, value) : `${env.replace(/\n*$/, '\n')}${value}\n`;
  added.push(name);
}
fs.writeFileSync('.env', env, { mode: 0o600 });
console.log(`${exists ? '.env kept' : '.env created'}. Secrets added: ${added.join(', ') || 'none'}`);
