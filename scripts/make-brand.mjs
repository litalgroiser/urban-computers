// Builds the logo images from brand/logo-mark.svg and copies the logo and fonts to every place that shows them.
// Run after changing the logo: npm run brand. The results are committed, so setup does not need a browser.
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const fonts = 'shop/plugins/urban-configurator/assets/fonts';
const mark = fs.readFileSync('brand/logo-mark.svg', 'utf8');
const font = (file) => `url(data:font/woff2;base64,${fs.readFileSync(`${fonts}/${file}`).toString('base64')})`;
const page = (ink, accent) => `<!doctype html><html dir="rtl"><style>
@font-face{font-family:Rubik;font-weight:300 900;src:${font('rubik-hebrew.woff2')} format("woff2")}
html,body{margin:0;background:transparent}
.logo{display:inline-flex;align-items:center;gap:14px;padding:6px 8px;font:900 46px/1 Rubik;letter-spacing:-.02em;color:${ink}}
.logo svg{width:64px;height:64px}.logo span{color:${accent}}
</style><body><div class="logo">${mark}<div>אורבן <span>מחשבים</span></div></div></body></html>`;

const browser = await puppeteer.launch({ executablePath: process.env.BROWSER_PATH ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
const tab = await browser.newPage();
await tab.setViewport({ width: 600, height: 200, deviceScaleFactor: 2 });
for (const [file, ink, accent] of [['brand/logo.png', '#0a0a0f', '#7c3aed'], ['brand/logo-light.png', '#ffffff', '#c4b5fd']]) {
  await tab.setContent(page(ink, accent), { waitUntil: 'load' });
  await tab.evaluate(() => document.fonts.ready);
  await (await tab.$('.logo')).screenshot({ path: file, omitBackground: true });
}
await browser.close();

const copy = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); };
copy('brand/logo-mark.svg', 'shop/plugins/urban-configurator/assets/brand/logo-mark.svg');
copy('brand/logo.png', 'shop/plugins/urban-configurator/assets/brand/logo.png');
copy('brand/logo-mark.svg', 'lab-board/app/icon.svg');
copy('brand/logo-mark.svg', 'lab-board/public/brand/logo-mark.svg');
copy('brand/logo.png', 'crm/client/img/logo.png');
copy('brand/logo-mark.svg', 'crm/client/img/logo-mark.svg');
for (const f of fs.readdirSync(fonts)) {
  copy(`${fonts}/${f}`, `lab-board/public/fonts/${f}`);
  copy(`${fonts}/${f}`, `crm/client/fonts/${f}`);
}
console.log('brand: logo images built and copied to the shop, the lab board and the CRM');
