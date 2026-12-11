import assert from 'node:assert/strict';
import test from 'node:test';
import { findClanMatch } from '../cloudflarePages/home-clan-finder.js';

const rosters = [
  { tag: '#8L28LJCC', name: 'Main', levels: [17, 18, 19] },
  { tag: '#2JJ9UG82C', name: 'Purple', levels: [14, 17, 18, 19] },
  { tag: '#2JPY2LPQ2', name: 'Feeder', levels: [13, 17, 18, 19] },
  { tag: '#2C0JQ2Y02', name: 'Side Wars', levels: [6, 9, 12, 19] },
];

test('higher Town Halls go to Main for wars or Purple for returning and farming', () => {
  for (const hall of [18, 19]) {
    assert.equal(findClanMatch('competitive', hall, rosters).roster.name, 'Main');
    assert.equal(findClanMatch('war', hall, rosters).roster.name, 'Main');
    assert.equal(findClanMatch('returning', hall, rosters).roster.name, 'Purple');
    assert.equal(findClanMatch('farming', hall, rosters).roster.name, 'Purple');
  }
});

test('lower Town Halls get the feeder across all playstyles', () => {
  for (const goal of ['returning', 'farming', 'war', 'competitive']) {
    for (const hall of [1, 6, 12, 17]) {
      assert.equal(findClanMatch(goal, hall, rosters).roster.name, 'Feeder');
    }
  }
  assert.equal(findClanMatch('farming', 12, rosters).representsTownHall, false);
  assert.equal(findClanMatch('war', 17, rosters).representsTownHall, true);
});

test('a missing roster or invalid selection does not substitute Side Wars', () => {
  assert.equal(findClanMatch('returning', 19, rosters.filter(entry => entry.name !== 'Purple')), null);
  assert.equal(findClanMatch('farming', 12, rosters.filter(entry => entry.name !== 'Feeder')), null);
  assert.equal(findClanMatch('competitive', 18, []), null);
  assert.equal(findClanMatch('unknown', 19, rosters), null);
  assert.equal(findClanMatch('competitive', 0, rosters), null);
  assert.equal(findClanMatch('competitive', 18.5, rosters), null);
});
