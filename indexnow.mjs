import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';

const root = new URL('./cloudflarePages/', import.meta.url);
const host = 'turtle.qzz.io';
const origin = 'https://' + host;
const mode = process.argv[2];
const files = readdirSync(root).filter(name => /^indexnow-[a-f0-9]{32}\.txt$/.test(name));
if (files.length > 1) throw Error('Multiple IndexNow verification files');
if (mode === 'prepare' && !files.length) {
  // IndexNow requires a public proof file. Keep it local to the deploying checkout.
  const key = 'indexnow-' + randomUUID().replaceAll('-', '');
  writeFileSync(new URL(key + '.txt', root), key, { flag: 'wx' });
} else if (mode === 'submit') {
  if (!files.length) throw Error('Prepare and deploy before submitting');
  const key = files[0].slice(0, -4);
  const proof = await fetch(origin + '/' + files[0], { redirect: 'error' });
  if (!proof.ok || (await proof.text()).trim() !== key) throw Error('IndexNow proof is not live');
  const sitemap = readFileSync(new URL('sitemap.xml', root), 'utf8');
  const urlList = Array.from(sitemap.matchAll(/<loc>([^<]+)<\/loc>/g), match => match[1]);
  if (!urlList.length || urlList.some(url => !url.startsWith(origin + '/'))) throw Error('Unexpected sitemap');
  const result = await fetch('https://api.indexnow.org/indexnow', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ host, key, urlList }),
  });
  console.log('IndexNow HTTP', result.status, 'for', urlList.length, 'URLs');
  if (![200, 202].includes(result.status)) process.exitCode = 1;
}
