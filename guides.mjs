const origin = 'https://turtle.qzz.io';
const discord = 'https://discord.gg/turtlecoc';
const emblem = '/assets/images/home-emblem-20261123.jpg';

const guides = new Map([
  ['/clan-finder', {
    label: 'Clan finder',
    title: 'Which TURTLE clan fits your Town Hall?',
    summary: 'Choose a Clash of Clans clan by Town Hall level and the way you want to play this month. Here are the starting points our clan finder uses.',
    sections: [
      ['TH1–17 · CWL feeder', 'Start with #2JPY2LPQ2. Tell the team whether you want to farm, return to regular wars or work toward your first league lineup. Your Town Hall sets the starting point, and your goals help the team plan what comes next.'],
      ['TH18 and up · Returning or farming', 'Ask about #2JJ9UG82C if you want a more relaxed pace. This is a good starting point if your builders are busy with heroes or you want to relearn an army before committing to wars.'],
      ['TH18 and up · War or competitive', 'Ask about the main clan, #8L28LJCC, for organized wars and competitive CWL. Include the days you can reliably play and the kind of attacks you want to practice.'],
      ['Check the current roster', 'Use the live finder to see your suggested clan and its roster. A match is a starting point. Confirm openings in an Introduction ticket on Discord before moving.'],
    ],
    action: ['/#landingDiscoveryTitle', 'Try the live clan finder'],
  }],
  ['/friendly-challenges', {
    label: 'Friendly challenges',
    title: 'Free friendly challenges in Clash of Clans',
    summary: 'Use TURTLE’s Friendly Challenge Hub to find a practice partner. Bring a specific problem, such as troops walking past the core, and test one change at a time.',
    sections: [
      ['Ask for a useful match', 'Include your Town Hall, army and the layout you struggle with. If you want to test a defense, offer your own base and ask someone to attack from the side you think is weakest.'],
      ['Run a three-attack drill', 'First, use your usual plan. Watch the replay until the first unit goes somewhere unexpected. On the second attempt, change only the funnel or entry point. Repeat the better plan a third time to see if it holds up.'],
      ['Review the first difference', 'Compare the replays at the same moment. Which building pulled your troops away? Did the second attempt leave more time for cleanup? Save the change you can repeat under war pressure.'],
    ],
    planner: true,
  }],
  ['/free-bases', {
    label: 'Free base layouts',
    title: 'How to request and test a free base',
    summary: 'TURTLE members can ask for free Clash of Clans base layouts in the community. Start with your Town Hall and what you want the base to protect.',
    sections: [
      ['Choose a job for the base', 'For farming, look at which storages an attacker can reach from one side. For war, look for an entry that gives away several key defenses together. For practice, ask for the kind of layout you find hardest to attack.'],
      ['Example request', '“I’m TH16 and looking for a war base. Air attacks keep getting through the center from 3 o’clock. Does anyone have a layout I could test against that approach?”'],
      ['Test before you commit', 'Ask two clanmates to try different entries in friendly challenges. If both attacks follow the same easy route, adjust one compartment or trap group and test again when the layout is available. Keep a note of what changed.'],
    ],
  }],
  ['/cwl', {
    label: 'Competitive CWL',
    title: 'How to move up in Clan War Leagues',
    summary: 'TURTLE tracks results and reliability across the clan family. A strong record can open opportunities in higher CWL lineups as you progress.',
    sections: [
      ['Before the season', 'Pick the account you want to play, share its player tag and discuss a realistic league with the team. Flag days you cannot play. Confirm your roster and daily assignment before attacking.'],
      ['Make reliability visible', 'Use every assigned attack. If you spot a risky entry, share your plan early enough for a clanmate to challenge it. Tell the team promptly if your availability changes.'],
      ['Between lineups', 'Ask about side wars if you are outside the active CWL lineup. Use those attacks to work on a repeatable plan against bases at your level.'],
      ['After the season', 'Bring one replay that went well and one that broke down. Ask what would make you ready for the next lineup. Your record moves with you, but a higher spot depends on performance and openings.'],
    ],
  }],
  ['/hero-down-wars', {
    label: 'Hero-down wars',
    title: 'Can you play clan wars while upgrading heroes?',
    summary: 'Yes. TURTLE offers hero-down wars so players can keep upgrading and still take part in organized Clan Wars. Check which lineup allows your missing heroes before opting in.',
    sections: [
      ['Before you opt in', 'List which heroes will be unavailable on battle day and when they return. Confirm that you can use both attacks. Ask separately about CWL because a regular war agreement does not reserve a league spot.'],
      ['Replace the missing role', 'Think through what your missing hero usually does. If that hero clears outside buildings, test an alternative funnel. If the hero handles cleanup, reserve troops for buildings at the edges. Practice with the same heroes you will actually have.'],
      ['A real cleanup decision', 'On November 9, 2026, BLAZIN Turtlez had 27 stars. The attacker’s mirror, #7, was already tripled. A 100% attack on #10 took the clan to 30. Check the board and confirm the target with your team before committing an attack.'],
    ],
    action: ['/#landingRhythmTitle', 'View the war story'],
  }],
  ['/returning-players', {
    label: 'Returning and casual players',
    title: 'Coming back to Clash of Clans at your own pace',
    summary: 'TURTLE has a laid-back path for returning players and farmers. You can stay in the same Discord community as your goals change.',
    sections: [
      ['Your first session', 'Check your Town Hall and hero availability. Pick returning or farming in the clan finder. In your introduction, say how often you want to play and whether you want to join wars right away.'],
      ['Your first practice', 'Choose an army you remember. Ask for a friendly challenge at your level and watch where your plan first breaks down. Try one adjustment before switching armies.'],
      ['Your first war back', 'Wait until you can finish both attacks. Ask for planning help or a hero-down option if needed. If farming is still your priority, stay involved through challenges and clan events instead.'],
    ],
  }],
  ['/giveaways', {
    label: 'Monthly prizes',
    title: 'Monthly Gold Pass giveaways and cash prizes',
    summary: 'TURTLE offers monthly Gold Pass giveaways and cash prizes for community participation. Check the current event announcement in Discord before taking part.',
    sections: [
      ['Check eligibility first', 'Look for the qualifying activity, eligible accounts, closing time and time zone. Ask the organizer if your activity counts before you spend time on an entry.'],
      ['Know how prizes are awarded', 'Check whether the event uses a draw or performance results, how many prizes are available and where winners will be announced. Participation does not guarantee a prize.'],
      ['Missing a detail?', 'Ask in the community: “Which event is open this month, what counts as an entry, and when do entries close?” Use the current announcement for amounts and deadlines.'],
    ],
  }],
  ['/faq', {
    label: 'Joining and Discord FAQ',
    title: 'How to join the TURTLE clan family',
    summary: 'Join the TURTLE Discord and open an Introduction ticket with your Clash of Clans player tag. The team will help you find a clan that fits.',
    sections: [
      ['What should I put in my Introduction ticket?', 'Try this: “My tag is #____. I’m TH18, returning after a break. I can play on weekends, my Queen is upgrading, and I’d like to start with friendly challenges. Which clan has room?”'],
      ['Do I need to be competitive?', 'No. The family includes farmers, casual players and competitive war attackers. Choose the pace you can maintain and ask about moving if your goals change.'],
      ['What does TURTLE expect from members?', 'Stay connected on Discord, use your assigned attacks and keep chat friendly. If plans change, tell the team early so they can adjust the lineup.'],
      ['Can I join a friend in another TURTLE clan?', 'Include the clan tag in your ticket and ask about openings. Everyone shares one Discord, so you can stay in touch even if you start in different clans.'],
    ],
  }],
]);

const planner = `
<section class="planner">
  <h2>Build a practice request</h2>
  <label>Town Hall <input id="hall" type="number" min="1" max="19" value="16"></label>
  <label>Army <input id="army" maxlength="70" placeholder="e.g. Dragons"></label>
  <label>Practice goal <select id="goal">
    <option>keep troops moving into the core</option>
    <option>improve spell timing</option>
    <option>finish cleanup before time runs out</option>
    <option>attack with a hero upgrading</option>
  </select></label>
  <label>Message for Discord <textarea rows="5" readonly id="message"></textarea></label>
  <button type="button">Copy request</button> <span role="status"></span>
</section>
<script type="module" src="/practice.js"></script>`;

function render(path, guide) {
  const url = origin + path;
  const title = guide.title + ' | TURTLE';
  const [href, action] = guide.action || [discord, 'Join TURTLE on Discord'];
  const schema = {
    '@context': 'https://schema.org', '@type': 'WebPage', url,
    name: guide.title, description: guide.summary, inLanguage: 'en',
    isPartOf: { '@id': origin + '/#website' },
    publisher: { '@id': origin + '/#organization', '@type': 'Organization', name: 'TURTLE Clan Family' },
    breadcrumb: { '@type': 'BreadcrumbList', itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'TURTLE', item: origin + '/' },
      { '@type': 'ListItem', position: 2, name: guide.label, item: url },
    ] },
  };
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${guide.summary}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${guide.summary}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${origin + emblem}">
<meta name="twitter:card" content="summary">
<link rel="stylesheet" href="/guides.css">
<script type="application/ld+json">${JSON.stringify(schema)}</script>
</head>
<body class="guide">
<header><a href="/"><img src="${emblem}" width="44" height="44" alt=""> TURTLE</a><a href="${discord}">Join Discord ↗</a></header>
<main>
<p class="eyebrow">Clash of Clans / ${guide.label}</p>
<h1>${guide.title}</h1>
<p class="summary">${guide.summary}</p>
${guide.planner ? planner : ''}
${guide.sections.map(([heading, body]) => `<section><h2>${heading}</h2><p>${body}</p></section>`).join('\n')}
<a class="action" href="${href}">${action} →</a>
</main>
<footer>
<nav class="turtle-guides" aria-label="More TURTLE guides">
<h2>More from TURTLE</h2>
${Array.from(guides, ([route, item]) => route === path ? '' : `<a href="${route}">${item.label}</a>`).join('\n')}
</nav>
<p>TURTLE is an independent Clash of Clans community unaffiliated with Supercell.</p>
</footer>
</body></html>`;
}

export function guideResponse(request) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, '');
  const guide = guides.get(path);
  if (!guide) return null;
  if (!['GET', 'HEAD'].includes(request.method)) {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  if (path !== url.pathname) return Response.redirect(origin + path + url.search, 308);
  return new Response(request.method === 'HEAD' ? null : render(path, guide), {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300' },
  });
}
