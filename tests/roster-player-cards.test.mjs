import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const clientCode = fs.readFileSync(new URL("../cloudflarePages/client.js", import.meta.url), "utf8");
const stylesCode = fs.readFileSync(new URL("../cloudflarePages/styles.css", import.meta.url), "utf8");
const styleStart = stylesCode.indexOf("/* Public roster player cards: one identity row above the war details. */");
const styleEnd = stylesCode.indexOf("/* TURTLE public Home redesign", styleStart);
const playerCardStyles = stylesCode.slice(styleStart, styleEnd);

const loadRosterCardInternals = (window = {}, overrides = {}) => {
  const makeElement = (tagName) => ({
    tagName, children: [], attributes: {}, dataset: {}, listeners: {}, className: "",
    get childNodes() { return this.children; },
    get classList() {
      return {
        add: (name) => { this.className += " " + name; },
        toggle: (name, enabled) => {
          if (enabled) this.className += " " + name;
        },
      };
    },
    addEventListener(name, handler) { this.listeners[name] = handler; },
    setAttribute(name, value) { this.attributes[name] = value; },
    appendChild(child) { this.children.push(child); return child; },
  });
  const context = {
    window, console, setTimeout, clearTimeout,
    document: {
      createElement: makeElement,
      createElementNS: (_namespace, name) => makeElement(name),
      createDocumentFragment: () => makeElement("#fragment"),
    },
    ...overrides,
  };
  const marker = '    markBootTiming("shell-boot-start");';
  assert.ok(clientCode.includes(marker));
  vm.runInNewContext(clientCode.replace(marker, `
    window.rosterCardInternals = {
        buildRosterDisplayBundle, filterRostersByQuery, getPlayerCwlAttackDays, renderPlayerCwlAttackDays, renderRosterCard,
        getProfileWarAttackHistory, getProfileStarCountRanges, buildProfileAttackTrend,
        getPlayerContext(rosters, tag, rosterId) {
            lastRenderedData = { rosters };
            lastRenderedRosterDisplayById = buildRosterDisplayBundle(rosters).byRosterId;
            return findPlayerContext(tag, rosterId);
        },
        renderProfile(context, mode = "ready") {
            profileState.bodyEl = {};
            profileState.topbarThEl = {};
            profileState.topbarStatusEl = {};
            const response = mode === "loading" ? null : { player: context.player };
            renderProfileContent(context, response, mode);
            return profileState.topbarThEl.innerHTML + profileState.topbarStatusEl.innerHTML + profileState.bodyEl.innerHTML;
        },
    };
    return;
    ${marker}
  `), context);
  return window.rosterCardInternals;
};

const getNodes = (node) => [node, ...node.children.flatMap(getNodes)];

test("CWL prep and search show one alphabetical player list and one count in both frontends", () => {
  const roster = {
    id: "turtle",
    title: "Turtle",
    main: [{ tag: "#P0L", name: "Zulu" }, { tag: "#R0L", name: "Bravo" }],
    subs: [{ tag: "#Y0L", name: "Alpha" }],
    cwlPreparation: { enabled: true, rosterSize: 15 },
    benchSuggestions: { benchTags: ["#P0L"], swapInTags: ["#Y0L"] },
  };
  for (const adminMode of [false, true]) {
    const adminRoles = [];
    const { filterRostersByQuery, renderRosterCard } = loadRosterCardInternals({
      ROSTER_ADMIN_MODE: adminMode,
      ROSTER_PLAYER_ACTION_BUILDER: adminMode ? ({ role, index }) => { adminRoles.push([role, index]); } : undefined,
    });
    const nodes = getNodes(renderRosterCard(roster));
    assert.deepEqual(nodes.filter((node) => node.tagName === "h3").map((node) => node.textContent), ["Players"]);
    assert.deepEqual(nodes.filter((node) => node.className === "player-name").map((node) => node.textContent), ["Alpha", "Bravo", "Zulu"]);
    assert.deepEqual(nodes.filter((node) => node.className === "roster-head-metric__value").map((node) => node.textContent), ["3"]);
    assert.ok(nodes.every((node) => !/suggest-bench|suggest-in|roster-suggestion-banner/.test(node.className)));
    if (adminMode) assert.deepEqual(adminRoles, [["sub", 0], ["main", 1], ["main", 0]]);

    const [matchedRoster] = filterRostersByQuery([roster], "alpha").rosters;
    const matchedNodes = getNodes(renderRosterCard(matchedRoster, { showEmptySections: false }));
    assert.deepEqual(matchedNodes.filter((node) => node.className === "player-name").map((node) => node.textContent), ["Alpha"]);
    assert.deepEqual(matchedNodes.filter((node) => node.className === "roster-head-metric__value").map((node) => node.textContent), ["1"]);
  }
});

test("CWL prep profiles show the roster name regardless of the internal player role", () => {
  const { renderProfile } = loadRosterCardInternals();
  const context = { trackingMode: "cwl", prepActive: true, rosterTitle: "Turtle", player: { tag: "#P0L", name: "Alpha" } };
  const main = renderProfile({ ...context, role: "main", player: { ...context.player, slot: 1 } });
  const sub = renderProfile({ ...context, role: "sub" });
  assert.equal(main, sub);
  assert.match(main, />Turtle</);
  assert.doesNotMatch(main, /Roster status|Suggestion status/);
});

test("live CWL separates registered starters, registered reserves, and clan-only members", () => {
  const player = (tag, name, th = 16) => ({ tag, name, th });
  const active = player("#P0L", "Active away");
  const reserve = player("#R0L", "Reserve away");
  const home = player("#Y0L", "Reserve home");
  const clanOnly = player("#G0L", "Clan only");
  const gone = player("#V0L", "Gone and unregistered");
  const roster = {
    id: "turtle", title: "Turtle", connectedClanTag: "#CLAN", main: [clanOnly], subs: [home], missing: [active, reserve, gone],
    cwlRosterMembership: {
      clanTag: "#CLAN",
      registration: { season: "2026-12", players: [active, reserve, home] },
      clanMembers: { players: [home, clanOnly] },
    },
    cwlStats: { season: "2026-12-02" },
    publicLineupProjection: { active: true, season: "2026-12-02", players: [active, clanOnly] },
    benchSuggestions: {
      pairs: [{ outTag: active.tag, inTag: home.tag, reasonText: "Rewards" }, { outTag: active.tag, inTag: clanOnly.tag }],
      benchTags: [active.tag], swapInTags: [home.tag, clanOnly.tag, reserve.tag],
      updatedAt: "2026-12-07T21:17:43Z", result: { needsRewardsCount: 14 },
    },
  };
  for (const adminMode of [false, true]) {
    const { buildRosterDisplayBundle, filterRostersByQuery, getPlayerContext, renderProfile, renderRosterCard } =
      loadRosterCardInternals({ ROSTER_ADMIN_MODE: adminMode });
    const shown = buildRosterDisplayBundle([roster]).rosters[0];
    assert.deepEqual(Array.from(shown.main, item => item.tag), [active.tag]);
    assert.deepEqual(Array.from(shown.subs, item => item.tag), [reserve.tag, home.tag]);
    assert.deepEqual(Array.from(shown.clanOnly, item => item.tag), [clanOnly.tag]);
    const nodes = getNodes(renderRosterCard(shown));
    assert.deepEqual(nodes.filter(node => node.tagName === "h3").map(node => node.textContent), ["In lineup", "Out of lineup", "In clan only"]);
    assert.deepEqual(nodes.filter(node => node.className === "roster-head-metric__value").map(node => node.textContent), ["1", "2", "1"]);
    assert.equal(nodes.filter(node => node.className.includes("suggest-bench")).length, 1);
    assert.equal(nodes.filter(node => node.className.includes("suggest-in")).length, 1);
    assert.equal(nodes.find(node => node.className === "roster-suggestion-banner__eyebrow")?.textContent,
      adminMode ? "Saved bench suggestions" : "1 swap pending");
    assert.equal(nodes.some(node => node.className === "roster-suggestion-banner__meta"), adminMode);
    assert.ok(nodes.some(node => node.textContent === "View swaps"));
    assert.ok(nodes.some(node => node.textContent === "Active away → Reserve home"));
    assert.equal(nodes.filter(node => node.className.includes("player-cwl--days")).length, 3);

    const search = filterRostersByQuery([shown], "clan only");
    assert.equal(search.matchedPlayers, 1);
    assert.deepEqual(Array.from(search.rosters[0].clanOnly, item => item.tag), [clanOnly.tag]);
    assert.match(renderProfile(getPlayerContext([roster], active.tag, roster.id)), /In lineup[\s\S]*Suggested out/);
    assert.match(renderProfile(getPlayerContext([roster], reserve.tag, roster.id)), /Out of lineup/);
    assert.match(renderProfile(getPlayerContext([roster], clanOnly.tag, roster.id)), /In clan only/);
    assert.equal(getPlayerContext([roster], gone.tag, roster.id), null);
    const betweenWars = buildRosterDisplayBundle([{ ...roster, publicLineupProjection: { active: false } }]).rosters[0];
    assert.equal(betweenWars.main.length, 0);
    assert.equal(betweenWars.subs.length, 3);
  }
});

test("copies the displayed Discord name and reports clipboard results", async () => {
  const copiedNames = [];
  let permissionDenied = false;
  let reset;
  const { renderRosterCard } = loadRosterCardInternals({}, {
    navigator: { clipboard: { async writeText(value) {
      if (permissionDenied) throw new Error("Clipboard denied");
      copiedNames.push(value);
    } } },
    setTimeout(callback) { reset = callback; return 1; },
    clearTimeout() { reset = undefined; },
  });
  const nodes = getNodes(renderRosterCard({ id: "turtle", title: "Turtle", main: [
    { tag: "#P0L", name: "Dodgy", discord: "dodgysdd" },
    { tag: "#Y0L", name: "Other" },
  ] }));
  const buttons = nodes.filter(node => node.className === "player-discord-copy");
  assert.equal(buttons.length, 1);
  const [button] = buttons;
  const shownName = nodes.find(node => node.className === "player-discord-text").textContent;
  const status = nodes.find(node => node.className === "player-discord-copy__status");
  assert.equal(button.attributes["aria-label"], "Copy Discord name " + shownName);
  await button.listeners.click();
  assert.deepEqual(copiedNames, [shownName]);
  assert.equal(button.dataset.copyResult, "success");
  assert.equal(status.textContent, "Discord name copied.");
  reset();
  assert.equal(button.dataset.copyResult, undefined);

  permissionDenied = true;
  await button.listeners.click();
  assert.equal(button.dataset.copyResult, "error");
  assert.equal(status.textContent, "Could not copy Discord name.");
});

test("player profiles render a loading screen for both war modes", () => {
  const { renderProfile } = loadRosterCardInternals();
  const context = { rosterTitle: "Turtle", role: "main", player: { tag: "#P0L", name: "Alpha", slot: 1 } };
  const cwl = renderProfile({ ...context, trackingMode: "cwl" }, "loading");
  const regularWar = renderProfile({ ...context, trackingMode: "regularWar" }, "loading");
  for (const profile of [cwl, regularWar]) {
    assert.match(profile, /Loading player profile/);
    assert.match(profile, /Long-term performance/);
    assert.match(profile, />Turtle</);
  }
  assert.doesNotMatch(cwl, />In war #1</);
  assert.match(regularWar, />In war #1</);
});

test("the profile leads with performance, fractional stars and a bounded attack trend", () => {
  const { renderProfile, getProfileStarCountRanges } = loadRosterCardInternals();
  const player = { tag: "#P0L", name: "Alpha", troops: [{ name: "Archer", level: 5, maxLevel: 12 }], trophies: 1500 };
  const stats = { attacksMade: 12, countedAttacks: 12, starsTotal: 28, totalDestruction: 1092, threeStarCount: 6, starCounts: [0, 2, 4, 6] };
  const wars = Array.from({ length: 6 }, (_, i) => ({ warId: "war-" + i, endedAt: "2026-10-0" + (i + 1), stars: [i < 2 ? 1 : 2, 3] }));
  const warPerformance = { byTag: { [player.tag]: { overall: stats, regular: stats, recentAttacks: { regular: wars } } } };
  const html = renderProfile({ player, warPerformance });
  const sections = Array.from(html.matchAll(/profile-disclosure__title">([^<]+)/g), match => match[1]);
  assert.deepEqual(sections, ["Long-term performance", "Account stats", "Village progress"]);
  assert.doesNotMatch(html, /Quick snapshot|Current context|Participations/);
  assert.match(html, /profile-disclosure--performance is-open/);
  assert.match(html, /Avg stars[\s\S]*2\.33[\s\S]*--star-fill:33\.3%[\s\S]*91%/);
  for (const label of ["2 1-star attacks", "4 2-star attacks", "6 3-star attacks"]) assert.ok(html.includes(label));
  assert.match(html, /Avg stars · 12 attacks charted/);
  assert.match(html, /data-range-label="Attack 12" data-average="3.00"/);
  assert.doesNotMatch(html, /Rolling average|3-star rate|Last 10 attacks/);
  const legacy = { countedAttacks: 6, starsTotal: 11, threeStarCount: 2 };
  assert.deepEqual(Array.from(getProfileStarCountRanges(legacy, []), range => Array.from(range)), [[1, 3], [1, 2], [2, 2]]);
});

test("the trend includes every attack in ten independent, consecutive groups", () => {
  const { buildProfileAttackTrend } = loadRosterCardInternals();
  const attacks = Array.from({ length: 100 }, (_, i) => ({ count: 1, starsTotal: Math.floor(i / 10) % 4 }));
  const points = buildProfileAttackTrend(attacks);
  assert.deepEqual(Array.from(points, ({ first, last, average }) => [first, last, average]),
    Array.from({ length: 10 }, (_, i) => [i * 10 + 1, (i + 1) * 10, i % 4]));
  const uneven = buildProfileAttackTrend(attacks.concat([{ count: 3, starsTotal: 7 }]));
  assert.equal(uneven.length, 10);
  assert.equal(uneven.at(-1).last, 103);
  assert.equal(uneven.some(({ last }) => last === 101 || last === 102), false);
  assert.ok(Math.abs(uneven.reduce((sum, point) => sum + point.average * (point.last - point.first + 1), 0) - 137) < 1e-9);
  assert.deepEqual(Array.from(buildProfileAttackTrend(attacks.slice(0, 2)), point => point.last), [1, 2]);
});

test("legacy trend includes whole finalized war totals and excludes live results", () => {
  const { getProfileWarAttackHistory } = loadRosterCardInternals();
  const tag = "#P0L";
  const war = (date, stats, authoritative = true) => ({ finalizedAt: date, authoritative, statsByTag: { [tag]: stats } });
  const warPerformance = {
    regularWarHistoryByKey: {
      proven: war("2026-11-01", { countedAttacks: 2, starsTotal: 4, threeStarCount: 0 }),
      ambiguous: war("2026-11-02", { countedAttacks: 2, starsTotal: 2, threeStarCount: 0 }),
      provisional: war("2026-11-04", { countedAttacks: 1, starsTotal: 3 }, false),
    },
    processedCwlWarTags: { "#CW1": true },
  };
  const rosterCwlStats = { byTag: { [tag]: { attackResults: [
    { warId: "#CW1", stars: 0, missed: false, endedAt: "2026-11-03" },
    { warId: "#CW2", stars: 3, missed: false, endedAt: "2026-11-04" },
  ] } }, attackDays: [
    { warTag: "#CW1", state: "warEnded", starsByTag: { [tag]: 0 }, verifiedEndedAt: "2026-11-03" },
    { warTag: "#CW2", state: "inWar", starsByTag: { [tag]: 3 } },
  ] };
  const history = getProfileWarAttackHistory({ warPerformance, rosterCwlStats }, tag);
  assert.deepEqual(Array.from(history.overall, ({ count, starsTotal }) => [count, starsTotal]), [[1, 2], [1, 2], [2, 2], [1, 0]]);
  assert.deepEqual(Array.from(history.cwl, ({ count, starsTotal }) => [count, starsTotal]), [[1, 0]]);
});

test("the cross-clan trend uses earlier roster history and deduplicates the canonical war", () => {
  const { getProfileWarAttackHistory } = loadRosterCardInternals();
  const tag = "#P0L";
  const war = (day, count, total) => ({
    authoritative: true, finalizedAt: "2026-11-0" + day,
    statsByTag: { [tag]: { countedAttacks: count, starsTotal: total } },
  });
  const warPerformance = { stage: "cutover", byTag: { [tag]: { recentAttacks: { regular: [{ warId: "new", endedAt: "2026-11-03", stars: [3, 1] }] } } } };
  const history = getProfileWarAttackHistory({ warPerformance, warHistoryRosters: [
    { warPerformance: { regularWarHistoryByKey: { new: war(3, 2, 4) } } },
    { warPerformance: { regularWarHistoryByKey: { old: war(1, 2, 3) } } },
  ] }, tag);
  assert.deepEqual(Array.from(history.regular, ({ count, starsTotal }) => [count, starsTotal]), [[2, 3], [1, 3], [1, 1]]);
});

test("public cards use one projection marker and keep the source in the player profile", () => {
  const player = { name: "Dodgy", tag: "#P0L", projectedParticipant: true, canonicalRosterId: "side", canonicalRosterTitle: "Side Wars" };
  const roster = { id: "turtle", title: "Turtle", main: [player] };
  const { renderRosterCard, renderProfile } = loadRosterCardInternals();
  const nodes = getNodes(renderRosterCard(roster));
  assert.equal(nodes.find(node => node.className === "player-projection-marker")?.textContent, "Projected");
  assert.ok(!nodes.some(node => node.className === "player-attention-row"));
  assert.ok(!nodes.some(node => node.className === "player-projection-canonical-link"));
  assert.match(renderProfile({ player, role: "main" }), /href="#roster-side">Open source roster/);
  assert.match(renderProfile({ player, role: "main" }), /Read-only lineup entry\. Source roster: Side Wars\./);

  const adminNodes = getNodes(loadRosterCardInternals({ ROSTER_ADMIN_MODE: true }).renderRosterCard(roster));
  assert.ok(adminNodes.some(node => node.className === "player-attention-row"));
  assert.ok(adminNodes.some(node => node.className === "player-projection-canonical-link"));
});

test("the public matchup centers active and preparation countdowns", () => {
  const { renderRosterCard } = loadRosterCardInternals();
  const endTime = "20261207T234500.000Z";
  const regularStartTime = "2026-12-07T18:45:00Z";
  const cases = [
    [{ cwlStats: { currentWar: { state: "inWar", endTime } } }, "ends", endTime],
    [{ trackingMode: "regularWar", regularWar: { currentWar: { state: "preparation", startTime: regularStartTime } } }, "starts", regularStartTime],
  ];
  for (const [war, kind, targetAt] of cases) {
    const nodes = getNodes(renderRosterCard({ id: "turtle", title: "Turtle", ...war }));
    const center = nodes.find(node => node.className === "roster-war-versus");
    const clock = center.children.find(node => node.className.includes("roster-war-clock--matchup"));
    assert.equal(clock?.dataset.warCountdownKind, kind);
    assert.equal(clock?.dataset.warCountdownTargetAt, targetAt);
    assert.ok(!nodes.some(node => node.className.includes("roster-war-clock--full")));
    assert.equal(nodes.filter(node => node.tagName === "canvas" && node.className === "roster-war-team__halftone").length, 2);
  }

  const noClock = getNodes(renderRosterCard({ id: "turtle", title: "Turtle", cwlStats: { currentWar: { state: "inWar" } } }));
  assert.equal(noClock.find(node => node.className === "roster-war-versus__label")?.textContent, "VS");
});

test("roster rows and player profiles use the bundled Town Hall 19 icon", () => {
  const { renderRosterCard, renderProfile } = loadRosterCardInternals({ ROSTER_STATIC_BASE_URL: "https://roster.test" });
  const player = { tag: "#P0L", name: "Alpha", th: 19 };
  const unsupported = { tag: "#R0L", name: "Bravo", th: 20 };
  const nodes = getNodes(renderRosterCard({ id: "turtle", title: "Turtle", main: [player, unsupported] }));
  const icon = nodes.find((node) => node.className === "player-th-icon");
  assert.equal(icon?.src, "https://roster.test/assets/icons/th19.webp");
  assert.equal(icon?.alt, "Town Hall 19");
  assert.ok(nodes.some((node) => node.className === "player-th-fallback" && node.textContent === "TH20"));
  assert.ok(fs.existsSync(new URL("../cloudflarePages/assets/icons/th19.webp", import.meta.url)));
  assert.match(renderProfile({ player }), /assets\/icons\/th19\.webp" alt="Town Hall 19"/);
});

test("a two-star first day renders seven tiles, three stars each and six grey days", () => {
  const { renderPlayerCwlAttackDays } = loadRosterCardInternals();
  const strip = renderPlayerCwlAttackDays({ attackDays: [
    { roundIndex: 0, state: "warended", starsByTag: { "#P0L": 2 } },
  ] }, "#p0l");
  assert.equal(strip.children.length, 7);
  const first = strip.children[0];
  assert.equal(first.className, "player-cwl-day is-attacked");
  assert.equal(first.attributes["aria-label"], "Day 1: 2 of 3 stars");
  for (const tile of strip.children) {
    assert.equal(tile.children.length, 1);
    assert.equal(tile.children[0].children.length, 3);
  }
  assert.equal(first.children[0].children.filter((star) => star.attributes.class.includes("is-earned")).length, 2);
  assert.equal(strip.children.slice(1).filter((tile) => tile.className.endsWith("is-unavailable")).length, 6);
});

test("league day positions distinguish zero stars, missed attacks, bench, preparation and pending", () => {
  const { getPlayerCwlAttackDays } = loadRosterCardInternals();
  const days = getPlayerCwlAttackDays({ attackDays: [
    { roundIndex: 0, state: "warended", starsByTag: { "#P0L": 0 } },
    { roundIndex: 1, state: "warended", starsByTag: { "#P0L": -1 } },
    { roundIndex: 2, state: "warended", starsByTag: { "#Y0L": 3 } },
    { roundIndex: 4, state: "inwar", starsByTag: { "#P0L": -1 } },
    { roundIndex: 5, state: "preparation", starsByTag: { "#P0L": null } },
    { roundIndex: 6, state: "inwar", starsByTag: { "#P0L": 3 } },
    { roundIndex: 10, state: "warended", starsByTag: { "#P0L": 3 } },
  ] }, "#P0L");
  assert.deepEqual(Array.from(days, (day) => [day.day, day.state, day.stars]), [
    [1, "attacked", 0], [2, "missed", 0], [3, "benched", 0], [4, "unavailable", 0],
    [5, "pending", 0], [6, "upcoming", 0], [7, "attacked", 3],
  ]);
  assert.equal(getPlayerCwlAttackDays(null, "#P0L").length, 7);
  assert.doesNotMatch(clientCode, /cwlStats\.starsTotal \+ "\/8"/);
});

test("recovers missing lineup slots only from matching war results and authoritative lineup evidence", () => {
  const { getPlayerCwlAttackDays } = loadRosterCardInternals();
  const stats = {
    byTag: { "#P0L": { attackResults: [
      { warId: "#WAR1", missed: true, stars: 0 },
      { warId: "#WAR2", missed: false, stars: 0 },
      { warId: "#OTHER", missed: false, stars: 3 },
    ] } },
    attackDays: [
      { roundIndex: 0, warTag: "#WAR1", state: "warended", starsByTag: {} },
      { roundIndex: 1, warTag: "#WAR2", state: "warended", starsByTag: {} },
      { roundIndex: 2, warTag: "#WAR3", state: "inwar", starsByTag: {} },
      { roundIndex: 3, warTag: "#WAR4", state: "preparation", starsByTag: {} },
    ],
    reminderWar: { mode: "cwl", complete: true, authoritative: true, warId: "#WAR3", byTag: { "#P0L": { attacksRemaining: 1 } } },
  };
  assert.deepEqual(Array.from(getPlayerCwlAttackDays(stats, "#P0L").slice(0, 4), day => day.state), ["missed", "attacked", "pending", "benched"]);
  assert.equal(getPlayerCwlAttackDays(stats, "#P0L", true)[3].state, "upcoming");
  stats.reminderWar.authoritative = false;
  assert.equal(getPlayerCwlAttackDays(stats, "#P0L")[2].state, "benched");
});

test("public cards put the identity, Discord and plain form value above the icons and war stats", () => {
  const player = { name: "Dodgy", tag: "#P0L", th: 19, discord: "dodgysdd", projectedParticipant: true };
  const { renderRosterCard } = loadRosterCardInternals();
  for (const trackingMode of ["cwl", "regularWar"]) {
    const roster = { id: "turtle", title: "Turtle", trackingMode, main: [player] };
    const nodes = getNodes(renderRosterCard(roster));
    const card = nodes.find(node => node.className.includes("roster-player-card"));
    assert.deepEqual(card.children.map(node => node.className), ["player-card-header", "player-stats-row"]);
    const [header, stats] = card.children;
    assert.deepEqual(header.children.map(node => node.className), ["player-profile-button", "player-discord-line", "player-form-readout tone-neutral"]);
    assert.equal(header.children[0].tagName, "button");
    assert.equal(getNodes(header.children[0]).find(node => node.className === "player-projection-marker")?.textContent, "Projected");
    assert.ok(getNodes(header.children[1]).some(node => node.className === "player-discord-copy"));
    const warStats = trackingMode === "cwl" ? "player-cwl player-cwl--days" : "player-cwl player-cwl--attacks";
    assert.deepEqual(stats.children.map(node => node.className), ["player-th", "player-league", warStats]);
    assert.equal(stats.attributes["data-player-profile-area"], "");
  }
  const admin = loadRosterCardInternals({ ROSTER_ADMIN_MODE: true });
  const adminNodes = getNodes(admin.renderRosterCard({ id: "turtle", title: "Turtle", main: [player] }));
  assert.ok(adminNodes.some(node => node.className === "player-top"));
  assert.ok(adminNodes.some(node => node.className === "player-meta-row"));
  assert.ok(adminNodes.some(node => node.className === "player-form-badge tone-neutral"));
  assert.match(clientCode, /player-cwl--attacks/);
  assert.match(clientCode, /player-cwl-label/);
  assert.match(clientCode, /if \(score >= 90\) tone = "strong";\s*else if \(score >= 70\) tone = "good";\s*else if \(score >= 45\) tone = "fair";/);
});

test("ships a compact two-row public player card layout", () => {
  assert.ok(styleStart >= 0 && styleEnd > styleStart, "expected isolated public player-card styles");
  assert.match(playerCardStyles, /body:not\(\.admin-shell-page\) \.public-shell\[data-active-view="rosters"\]/);
  assert.match(playerCardStyles, /\.roster-card--anchored\{[\s\S]*border:0 !important[\s\S]*background:transparent !important/);
  assert.match(playerCardStyles, /\.player-card-header\{[^}]*display:flex/);
  assert.match(playerCardStyles, /\.player-stats-row\{[^}]*grid-template-columns:var\(--player-th-column\) var\(--player-league-column\) minmax\(0, 1fr\)/);
  assert.match(playerCardStyles, /\.player-card-header \.player-discord-line\{[^}]*color:#98bdf4;[^}]*font-size:var\(--player-meta-size\)/);
  assert.match(playerCardStyles, /\.player-form-readout\{[^}]*color:var\(--form-tone,[^}]*font-size:var\(--player-meta-size\)/);
  assert.doesNotMatch(playerCardStyles, /\.player-form-readout\{[^}]*(background|border):/);
});

test("keeps icons undistorted and responsive without blue card surfaces", () => {
  assert.match(playerCardStyles, /\.player-th-icon\{[\s\S]*object-fit:contain/);
  assert.match(playerCardStyles, /\.player-league-icon\{[\s\S]*object-fit:contain/);
  assert.match(playerCardStyles, /text-overflow:ellipsis/);
  assert.match(playerCardStyles, /@media \(max-width: 420px\)/);
  for (const tone of ["low", "fair", "good", "strong"]) {
    assert.match(playerCardStyles, new RegExp("\\.player-form-readout\\.tone-" + tone + "\\{\\s*--form-tone:"));
  }
  assert.doesNotMatch(playerCardStyles, /59,130,246|96,165,250|14,165,233|56,189,248|#(?:0ea5e9|3b82f6|60a5fa)/i);
});
