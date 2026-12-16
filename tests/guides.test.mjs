import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import worker from '../cloudflarePages/_worker.js';
import { findClanMatch } from '../cloudflarePages/home-clan-finder.js';

const read = file => readFileSync(new URL('../cloudflarePages/' + file, import.meta.url), 'utf8');
const origin = 'https://turtle.qzz.io';
const urls = [...read('sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
const home = read('index.html');
const llms = read('llms.txt');

test('every public guide is linked, canonical and readable without JavaScript', async () => {
  assert.equal(new Set(urls).size, 9);
  assert.equal(urls[0], origin + '/');
  const titles = new Set();
  for (const url of urls.slice(1)) {
    const path = new URL(url).pathname;
    assert.ok(home.includes('href="' + path + '"'));
    assert.ok(llms.includes('](' + url + ')'));
    const response = await worker.fetch(new Request(url + '?ref=test'));
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/);
    const html = await response.text();
    assert.ok(html.includes('<link rel="canonical" href="' + url + '">'));
    assert.ok(html.includes('https://discord.gg/turtlecoc'));
    const schema = JSON.parse(html.match(/<script type="application\/ld\+json">(.+?)<\/script>/)[1]);
    assert.equal(schema.url, url);
    assert.ok(html.includes('<h1>' + schema.name + '</h1>'));
    assert.ok(html.includes('<p class="summary">' + schema.description + '</p>'));
    titles.add(schema.name);
    const head = await worker.fetch(new Request(url, { method: 'HEAD' }));
    assert.equal(head.body, null);
    const slash = await worker.fetch(new Request(url + '/'));
    assert.equal(slash.status, 308);
    assert.equal(slash.headers.get('location'), url);
  }
  assert.equal(titles.size, 8);
});

test('guide starting clans agree with the live finder', async () => {
  const html = await (await worker.fetch(new Request(origin + '/clan-finder'))).text();
  const rosters = [...html.matchAll(/#[A-Z0-9]{8,9}\b/g)].map(([tag]) => ({ tag, levels: [] }));
  assert.equal(rosters.length, 3);
  for (const goal of ['returning','farming','war','competitive']) {
    for (const hall of [1, 17, 18, 19]) {
      const index = hall < 18 ? 0 : ['returning','farming'].includes(goal) ? 1 : 2;
      assert.equal(findClanMatch(goal, hall, rosters).roster, rosters[index]);
    }
  }
});

test('other routes still go through the core Worker', async () => {
  const env = { ASSETS: { fetch: request => new Response(new URL(request.url).pathname) } };
  for (const [path, asset] of [['/', '/index.html'], ['/admin', '/console.html'], ['/faq-other', '/faq-other']]) {
    assert.equal(await (await worker.fetch(new Request(origin + path), env)).text(), asset);
  }
});
