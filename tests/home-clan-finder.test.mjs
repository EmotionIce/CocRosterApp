import assert from 'node:assert/strict';
import test from 'node:test';
import { findClanMatch } from '../cloudflarePages/home-clan-finder.js';

const rosters = [
  { tag: '#8L28LJCC', name: 'Main', levels: [17, 18, 19] },
  { tag: '#2JJ9UG82C', name: 'Purple', levels: [14, 17] },
  { tag: '#2JPY2LPQ2', name: 'Feeder', levels: [13, 17, 18, 19] },
  { tag: '#2C0JQ2Y02', name: 'Side Wars', levels: [6, 9, 12, 19] },
];

test('playstyle and Town Hall both affect the suggested roster', () => {
  assert.equal(findClanMatch('competitive', 19, rosters).roster.name, 'Main');
  assert.equal(findClanMatch('competitive', 17, rosters).roster.name, 'Feeder');
  assert.equal(findClanMatch('war', 17, rosters).roster.name, 'Purple');
  assert.equal(findClanMatch('war', 13, rosters).roster.name, 'Feeder');
  assert.equal(findClanMatch('returning', 19, rosters).roster.name, 'Side Wars');
  assert.equal(findClanMatch('farming', 12, rosters).roster.name, 'Side Wars');
});

test('nearby roster levels stay distinct from an exact match or no match', () => {
  const nearby = findClanMatch('farming', 10, rosters);
  assert.equal(nearby.level, 9);
  assert.equal(nearby.distance, 1);
  assert.equal(findClanMatch('farming', 3, rosters), null);
  assert.equal(findClanMatch('competitive', 18, []), null);
  assert.equal(findClanMatch('unknown', 19, rosters), null);
  assert.equal(findClanMatch('competitive', 0, rosters), null);
  assert.equal(findClanMatch('competitive', 18.5, rosters), null);
});
