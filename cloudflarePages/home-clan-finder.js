const main = '#8L28LJCC';
const purple = '#2JJ9UG82C';
const feeder = '#2JPY2LPQ2';
const sideWars = '#2C0JQ2Y02';

// These describe the published rosters. A Town Hall shown on one is evidence
// of roster makeup, not an admission rule or an opening.
const paths = new Map([
  ['returning', [[sideWars, 'Side wars give you a way to ease back into attacks.']]],
  ['farming', [[sideWars, 'A side-war option for when you want a break from upgrades.']]],
  ['war', [
    [purple, 'A roster for regular clan wars.'],
    [feeder, 'The feeder roster plays wars and CWL.'],
    [main, 'The main clan plays organized, back-to-back wars.'],
    [sideWars, 'A roster for side wars outside the main CWL lineup.'],
  ]],
  ['competitive', [
    [main, 'The main roster focuses on competitive wars and CWL.'],
    [feeder, 'The CWL feeder is a starting point for league play.'],
  ]],
]);

export function findClanMatch(goal, hall, rosters) {
  if (!Number.isInteger(hall) || hall < 1 || !paths.has(goal)) return null;
  let closest = null;
  for (const [tag, reason] of paths.get(goal)) {
    // The main clan's current recruiting profile focuses on TH18 and TH19.
    if (tag === main && hall < 18) continue;
    const roster = rosters.find(item => item.tag === tag);
    if (!roster) continue;
    for (const level of roster.levels) {
      const distance = Math.abs(hall - level);
      if (distance > 1 || (closest && distance >= closest.distance)) continue;
      closest = { roster, level, distance, reason };
    }
  }
  return closest;
}

export function mountClanFinder(root) {
  const family = document.getElementById('landingClanFamilyGrid');
  const hall = root.querySelector('[data-finder-town-hall]');
  const title = root.querySelector('[data-finder-title]');
  const reason = root.querySelector('[data-finder-reason]');
  const actions = root.querySelector('[data-finder-actions]');
  const rosterLink = root.querySelector('[data-finder-roster-link]');
  const scene = root.querySelector('[data-finder-scene]');
  const readRosters = () => Array.from(family?.querySelectorAll('[data-finder-clan]') || [], row => ({
    tag: row.dataset.finderClan,
    name: row.querySelector('.landing-family-roster__title').textContent,
    anchor: row.dataset.finderAnchor,
    levels: row.dataset.finderLevels.split(',').map(Number).filter(level => Number.isInteger(level) && level > 0),
  }));

  let sceneStyle = '';
  let sceneLoad;
  const updateScene = style => {
    if (style === sceneStyle) return;
    sceneStyle = style;
    root.dataset.sceneStyle = style;
    if (style) {
      sceneLoad ??= import('./home-clan-scene.js?v=20261211-home-stories')
        .then(({ createClanScene }) => createClanScene(scene))
        .catch(() => null);
    }
    sceneLoad?.then(player => {
      if (style === sceneStyle) player?.show(style);
    });
  };

  const setCopy = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const update = () => {
    const goal = root.querySelector('input[name="landingPlaystyle"]:checked')?.value;
    const level = Number(hall.value);
    const complete = Boolean(goal && level);
    const match = complete ? findClanMatch(goal, level, readRosters()) : null;
    const hasRosterLink = /^roster-[a-z\d-]+$/.test(match?.roster.anchor || '');
    actions.hidden = !complete;
    rosterLink.hidden = !hasRosterLink;
    if (hasRosterLink) rosterLink.href = '#' + match.roster.anchor;
    else rosterLink.removeAttribute('href');
    updateScene(match ? goal : '');

    if (match) {
      setCopy(title, match.roster.name);
      setCopy(reason, `${match.reason} The roster includes TH${match.level}.`);
    } else if (complete && family?.querySelector('.landing-family-loading-grid')) {
      setCopy(title, 'Checking clan rosters');
      setCopy(reason, 'You can also open an Introduction ticket with your player tag.');
    } else if (complete) {
      setCopy(title, 'Find a fit on Discord');
      setCopy(reason, `Open an Introduction ticket with your player tag and goal so the team can help place your TH${level}.`);
    } else {
      setCopy(title, 'Your starting point');
      setCopy(reason, 'Choose a playstyle and Town Hall level to see a suggestion.');
    }
  };

  root.addEventListener('change', update);
  if (family && window.MutationObserver) new MutationObserver(update).observe(family, { childList: true });
  update();
}
