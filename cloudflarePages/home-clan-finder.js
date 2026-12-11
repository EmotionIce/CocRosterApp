const main = '#8L28LJCC';
const purple = '#2JJ9UG82C';
const feeder = '#2JPY2LPQ2';
const higherTownHall = 18;

const higherTownHallPaths = new Map([
  ['returning', [purple, 'A starting point for higher Town Halls getting back into the game.']],
  ['farming', [purple, 'A fit for higher Town Halls focusing on farming and upgrades.']],
  ['war', [main, 'The main clan is for higher Town Halls focused on organized wars.']],
  ['competitive', [main, 'The main clan is for higher Town Halls focused on competitive wars and CWL.']],
]);
const lowerTownHallPath = [feeder, 'The CWL feeder is the starting point for lower Town Halls.'];

export function findClanMatch(goal, hall, rosters) {
  const path = higherTownHallPaths.get(goal);
  if (!Number.isInteger(hall) || hall < 1 || !path) return null;
  const [tag, reason] = hall >= higherTownHall ? path : lowerTownHallPath;
  const roster = rosters.find(item => item.tag === tag);
  if (!roster) return null;
  return { roster, reason, representsTownHall: roster.levels.includes(hall) };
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
      const rosterNote = match.representsTownHall ? ` The roster includes TH${level}.` : '';
      setCopy(reason, match.reason + rosterNote);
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
