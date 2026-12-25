// Creates .env from .env.example with random secrets. Never prints values, never overwrites.
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';

const text = fs.readFileSync('.env.example', 'utf8')
  .replace(/^([A-Z0-9_]*(?:PASSWORD|SECRET|KEY))=$/gm, (_, name) => `${name}=${randomBytes(24).toString('hex')}`);
try {
  fs.writeFileSync('.env', text, { flag: 'wx', mode: 0o600 });
  console.log('.env created');
} catch (e) {
  if (e.code !== 'EEXIST') throw e;
  console.log('.env already exists, left unchanged');
}
