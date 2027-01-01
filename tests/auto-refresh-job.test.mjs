import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const repoRoot = new URL("../", import.meta.url);
const appScriptFiles = [
  "script/config.js",
  "script/cocApi.js",
  "script/rosterDomain.js",
  "script/warDomain.js",
  "script/playerWarTracking.js",
  "script/firebaseStore.js",
  "script/metricsTracking.js",
  "script/donationRefresh.js",
  "script/rosterSchema.js",
  "script/refreshEngine.js",
  "script/rosterSync.js",
  "script/benchPlanner.js",
  "script/seasonEvents.js",
  "script/cwlLeagueSignups.js",
  "script/cloudflarePublishQueue.js",
  "script/publishAndTriggers.js",
  "script/authAndLocks.js",
  "script/adminApi.js",
  "script/entrypoints.js",
  "script/legacyCompat.js",
  "script/debugTools.js",
  "script/assets.js",
];

const loadBackend = () => {
  const code = appScriptFiles
    .map((file) => fs.readFileSync(new URL(file, repoRoot), "utf8"))
    .join("\n");
  const properties = new Map([["DISCORD_BOT_API_SECRET", "secret"]]);
  const triggers = [];
  const triggerRequests = [];
  let uuidCounter = 0;
  let triggerCounter = 0;
  let triggerCreateFailures = 0;
  const makeTrigger = (handler, requestedDelayMs = null) => ({
    id: "trigger-" + (++triggerCounter),
    handler,
    requestedDelayMs,
    getUniqueId() { return this.id; },
    getHandlerFunction() { return this.handler; },
  });
  const context = {
    Buffer,
    Date,
    Logger: { log() {} },
    Session: { getScriptTimeZone: () => "Etc/UTC" },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key) => properties.has(key) ? properties.get(key) : null,
        getProperties: () => Object.fromEntries(properties),
        setProperty: (key, value) => properties.set(key, String(value)),
        setProperties: (values) => {
          for (const [key, value] of Object.entries(values || {})) properties.set(key, String(value));
        },
        deleteProperty: (key) => properties.delete(key),
      }),
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => true,
        waitLock() {},
        releaseLock() {},
      }),
    },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger(trigger) {
        const index = triggers.indexOf(trigger);
        if (index >= 0) triggers.splice(index, 1);
      },
      newTrigger(handler) {
        return {
          timeBased() {
            let requestedDelayMs = null;
            const create = () => {
              triggerRequests.push({ handler, delayMs: requestedDelayMs });
              if (triggerCreateFailures > 0) {
                triggerCreateFailures--;
                throw new Error("simulated trigger creation failure");
              }
              const trigger = makeTrigger(handler, requestedDelayMs);
              triggers.push(trigger);
              return trigger;
            };
            return {
              after: (delayMsRaw) => {
                requestedDelayMs = Number(delayMsRaw);
                return { create };
              },
              at: () => ({ create }),
              everyMinutes: () => ({ create }),
              everyHours: () => ({ create }),
            };
          },
        };
      },
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: "SHA_256" },
      Charset: { UTF_8: "UTF-8" },
      computeDigest(_algorithm, value) {
        return Array.from(crypto.createHash("sha256").update(String(value), "utf8").digest())
          .map((byte) => byte > 127 ? byte - 256 : byte);
      },
      getUuid: () => "uuid" + String(++uuidCounter).padStart(8, "0") + "-test",
      sleep() {},
      newBlob(value) {
        const bytes = Array.isArray(value)
          ? Buffer.from(value)
          : Buffer.from(String(value ?? ""), "utf8");
        return {
          getBytes: () => Array.from(bytes),
          getDataAsString: () => bytes.toString("utf8"),
        };
      },
      base64EncodeWebSafe(bytes) {
        return Buffer.from(bytes || [])
          .toString("base64")
          .replace(/\+/g, "-")
          .replace(/\//g, "_");
      },
      base64DecodeWebSafe(value) {
        let text = String(value ?? "").replace(/-/g, "+").replace(/_/g, "/");
        while (text.length % 4) text += "=";
        return Array.from(Buffer.from(text, "base64"));
      },
      formatDate(dateRaw, _timezone, format) {
        const date = dateRaw instanceof Date ? dateRaw : new Date(dateRaw);
        const iso = date.toISOString();
        if (format === "yyyy-MM-dd") return iso.slice(0, 10);
        if (format === "yyyy-MM") return iso.slice(0, 7);
        if (format === "yyyyMMdd'T'HHmmss_SSS'Z'") {
          return iso
            .replace(/[-:]/g, "")
            .replace(".", "_");
        }
        return iso;
      },
    },
  };
  context.__properties = properties;
  context.__triggers = triggers;
  context.__triggerRequests = triggerRequests;
  context.__failNextTriggerCreates = (count = 1) => { triggerCreateFailures = Math.max(0, Number(count) || 0); };
  vm.createContext(context);
  vm.runInContext(code, context);
  return context;
};

const clone = (value) => JSON.parse(JSON.stringify(value));

const installCloudflareMirrorSuccess = (backend) => {
  backend.publishCloudflarePublicDataSnapshot_ = () => {
    const versionId = backend.readPublishedActiveVersionId_();
    return {
      ok: true,
      active: {
        ok: true,
        versionId,
        publicResult: { ok: true, putCount: 6 },
        botResult: { ok: true, putCount: 4 },
      },
      cwlLeagueSignups: { ok: true, putCount: 1 },
      seasonEvents: { ok: true, putCount: 3, deleteCount: 1 },
    };
  };
  backend.verifyCloudflarePublicActiveVersionId_ = (versionId) => ({
    ok: true,
    statusCode: 200,
    expectedVersionId: versionId,
    actualVersionId: versionId,
  });
};

const installMemoryFirebase = (backend, initial = {}) => {
  let db = clone(initial);
  let etagRevision = 1;
  const segmentsFor = (pathRaw) => String(pathRaw ?? "")
    .trim()
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .filter(Boolean);
  const getNode = (segments, create = false) => {
    let node = db;
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      if (!node[segment]) {
        if (!create) return undefined;
        node[segment] = {};
      }
      if (!create && i === segments.length - 1) return node[segment];
      if (typeof node[segment] !== "object" || Array.isArray(node[segment])) {
        if (!create) return undefined;
        node[segment] = {};
      }
      node = node[segment];
    }
    return node;
  };
  backend.firebaseRequestJson_ = (pathRaw, methodRaw = "GET", payloadRaw) => {
    const method = String(methodRaw || "GET").toUpperCase();
    const segments = segmentsFor(pathRaw);
    if (method === "GET") {
      const node = segments.length ? getNode(segments, false) : db;
      return node === undefined ? null : clone(node);
    }
    if (!segments.length) {
      if (method === "PUT") {
        db = clone(payloadRaw);
        return clone(db);
      }
      if (method === "PATCH") {
        Object.assign(db, clone(payloadRaw));
        return clone(db);
      }
      throw new Error("Unsupported root Firebase method");
    }
    const parent = getNode(segments.slice(0, -1), true);
    const key = segments.at(-1);
    if (method === "PUT") {
      parent[key] = clone(payloadRaw);
      return clone(parent[key]);
    }
    if (method === "PATCH") {
      if (!parent[key] || typeof parent[key] !== "object" || Array.isArray(parent[key])) parent[key] = {};
      Object.assign(parent[key], clone(payloadRaw));
      return clone(parent[key]);
    }
    if (method === "DELETE") {
      delete parent[key];
      return null;
    }
    throw new Error(`Unsupported Firebase method ${method}`);
  };
  backend.firebaseBatchGetJson_ = (pathsRaw) => {
    const paths = Array.isArray(pathsRaw) ? pathsRaw : [];
    const out = {};
    for (const pathRaw of paths) {
      const path = String(pathRaw || "").replace(/^\/+|\/+$/g, "");
      out[path] = backend.firebaseRequestJson_(path, "GET");
    }
    return out;
  };
  backend.firebaseRequestJsonWithEtag_ = (pathRaw, methodRaw = "GET", payloadRaw, optionsRaw = {}) => {
    const method = String(methodRaw || "GET").toUpperCase();
    if (method === "GET") return { value: backend.firebaseRequestJson_(pathRaw, "GET"), etag: `etag-${etagRevision}` };
    if (method === "PUT") {
      if (String(optionsRaw.ifMatch || "") !== `etag-${etagRevision}`) {
        const conflict = new Error("Firebase ETag conflict");
        conflict.code = "FIREBASE_ETAG_CONFLICT";
        throw conflict;
      }
      const value = backend.firebaseRequestJson_(pathRaw, "PUT", payloadRaw);
      etagRevision += 1;
      return { value, etag: `etag-${etagRevision}` };
    }
    throw new Error(`Unsupported Firebase ETag method ${method}`);
  };
  backend.__getFirebaseDb = () => db;
  backend.fetchCurrentRegularWar_ = (clanTag) => backend.buildNoCurrentRegularWarResult_(clanTag);
  return backend;
};

const buildRosterData = () => ({
  schemaVersion: 1,
  pageTitle: "Roster",
  rosterOrder: ["main", "second"],
  rosters: [
    {
      id: "main",
      title: "Main",
      connectedClanTag: "#CLAN",
      trackingMode: "cwl",
      main: [
        {
          slot: 1,
          name: "Player",
          discord: "player",
          th: 16,
          tag: "#PLAYER",
          notes: [],
          excludeAsSwapTarget: false,
          excludeAsSwapSource: false,
        },
      ],
      subs: [],
      missing: [],
    },
    {
      id: "second",
      title: "Second",
      connectedClanTag: "#CLAN2",
      trackingMode: "cwl",
      main: [],
      subs: [],
      missing: [],
    },
  ],
  playerMetrics: {
    schemaVersion: 1,
    updatedAt: "2026-05-19T00:00:00.000Z",
    byTag: {},
  },
});

const buildRosterPlayer = ({ tag = "#8CCVV", name = "Departed", discord = "", th = 15 } = {}) => ({
  slot: 1,
  name,
  discord,
  th,
  tag,
  notes: [],
  excludeAsSwapTarget: false,
  excludeAsSwapSource: false,
});

const playerTags = (playersRaw) => Array.from(playersRaw || [], (player) => player.tag);

const buildPrepOutRosterData = (options = {}) => {
  const tag = options.tag || "#8CCVV";
  const data = buildRosterData();
  data.rosters[0].connectedClanTag = "#2LUCULP";
  data.rosters[1].connectedClanTag = "#9PYLQG";
  data.rosters[0].main = [];
  data.rosters[0].subs = [buildRosterPlayer({ tag, name: options.name || "Departed", discord: options.discord || "" })];
  data.rosters[0].missing = [];
  data.rosters[0].cwlPreparation = {
    enabled: true,
    rosterSize: 15,
    lockStateByTag: { [tag]: options.lockState || "lockedOut" },
    assignedTagSet: { [tag]: true },
    excludedTagSet: {},
  };
  if (options.identity) {
    data.playerMetrics.byTag[tag] = {
      identity: Object.assign({ tag, name: options.name || "Departed" }, options.identity),
      trophyHistoryDaily: [],
      donationCycles: [],
    };
  }
  return data;
};

const setupQueueRun = (backend, sourceDataRaw, options = {}) => {
  const data = backend.validateRosterData_(sourceDataRaw || buildRosterData());
  const runId = options.runId || "run-1";
  const rosterIds = options.rosterIds || ["main"];
  const startedAt = options.startedAt || "2026-05-25T00:00:00.000Z";
  const sourceVersionId = options.sourceVersionId || "";
  const sourceFingerprint = backend.buildActiveRosterSourceFingerprintValidated_(data);
  const metricCopyKeys = options.metricCopyKeys || [];
  backend.writeAutoRefreshRunSourceShards_(runId, data, sourceFingerprint, { rosterIds, metricCopyKeyCount: metricCopyKeys.length }, null, sourceVersionId);
  const tasks = backend.buildAutoRefreshQueueTasks_(runId, rosterIds, { metricCopyKeys });
  const taskIds = backend.writeAutoRefreshQueueTasks_(runId, tasks);
  const current = backend.writeAutoRefreshQueueCurrent_({
    runId,
    kind: "auto-refresh-queue",
    status: options.status || "running",
    phase: "queued",
    startedAt,
    updatedAt: startedAt,
    sourceFingerprint,
    sourceVersionId,
    sourceLastUpdatedAt: String(data.lastUpdatedAt || ""),
    rosterIds,
    taskIds,
    taskCount: taskIds.length,
    currentTaskIndex: options.currentTaskIndex || 0,
    processedTasks: options.processedTasks || 0,
    processedRosters: options.processedRosters || 0,
    issueCount: options.issueCount || 0,
    issueSummary: "",
    taskSummary: null,
  });
  return { data, runId, rosterIds, sourceFingerprint, tasks, taskIds, current };
};

const firstRosterTask = (tasks) => tasks.find((task) => task.type === "roster");
const rosterTaskById = (tasks, rosterId) => tasks.find((task) => task.type === "roster" && task.rosterId === rosterId);

const disableQueueCwlPreflights = (backend) => {
  backend.runAutoRefreshCwlCoordinatorPreflightBeforeRoster_ = () => null;
  backend.runAutoRefreshFinalCwlCoordinatorPreflightBeforeFinalize_ = () => null;
};

const setupSyntheticQueueRun = (backend, specs, options = {}) => {
  backend.buildAutoRefreshQueueTasks_ = (runIdRaw) => {
    const runId = String(runIdRaw || "run-1");
    return specs.map((specRaw, index) => {
      const spec = specRaw && typeof specRaw === "object" ? specRaw : {};
      return Object.assign({
        taskId: `synthetic-${index}-${String(spec.type || "task")}`,
        runId,
        type: String(spec.type || "metricCopy"),
        status: "pending",
        rosterId: String(spec.rosterId || ""),
        index,
        attempts: 0,
        startedAt: "",
        updatedAt: "",
        completedAt: "",
        error: "",
        summary: "",
      }, spec, { runId, index });
    });
  };
  return setupQueueRun(backend, buildRosterData(), options);
};

const setupMetricCopyRun = (backend, metricKeys, options = {}) => {
  const runId = options.runId || "run-1";
  const sourceVersionId = options.sourceVersionId || "source-1";
  const rosterIds = options.rosterIds || ["main"];
  const tasks = backend.buildAutoRefreshQueueTasks_(runId, rosterIds, {
    metricCopyKeys: metricKeys,
    metricCopyTaskTagLimit: options.chunkLimit || 100,
  });
  const taskIds = backend.writeAutoRefreshQueueTasks_(runId, tasks);
  const current = backend.writeAutoRefreshQueueCurrent_({
    runId,
    kind: "auto-refresh-queue",
    status: options.status || "running",
    phase: "processing",
    sourceVersionId,
    rosterIds,
    taskIds,
    taskCount: taskIds.length,
    currentTaskIndex: options.currentTaskIndex || 0,
    processedTasks: options.processedTasks || 0,
    processedRosters: 0,
    issueCount: 0,
    issueSummary: "",
    taskSummary: null,
  });
  return { runId, sourceVersionId, tasks, taskIds, current };
};

const installMetricRangeResponse = (backend, sourceByKey) => {
  const parentPath = "activeVersions/source-1/playerMetrics/byTag";
  const originalFirebaseRequestJson = backend.firebaseRequestJson_;
  const rangeRequests = [];
  backend.firebaseRequestJson_ = (pathRaw, methodRaw = "GET", payloadRaw, queryParamsRaw) => {
    const method = String(methodRaw || "GET").toUpperCase();
    const query = queryParamsRaw && typeof queryParamsRaw === "object" ? queryParamsRaw : {};
    if (method === "GET" && String(pathRaw || "").replace(/^\/+|\/+$/g, "") === parentPath && query.orderBy) {
      rangeRequests.push({ path: String(pathRaw || ""), method, query: Object.assign({}, query) });
      return clone(sourceByKey);
    }
    return originalFirebaseRequestJson(pathRaw, methodRaw, payloadRaw, queryParamsRaw);
  };
  return { originalFirebaseRequestJson, rangeRequests };
};

const buildMetricSourceMap = (backend, encodedKeys) => {
  const sourceByKey = {};
  const keys = Array.isArray(encodedKeys) ? encodedKeys : [];
  for (let i = 0; i < keys.length; i++) {
    sourceByKey[keys[i]] = backend.encodeFirebaseObjectKeysRecursive_({
      identity: { tag: "#METRIC" + String(i), name: "Metric " + String(i) },
      latestSnapshot: { tag: "#METRIC" + String(i), trophies: 1000 + i },
      trophyHistoryDaily: [],
      donationCycles: [],
    });
  }
  return sourceByKey;
};

const buildOneRoundCwlLeagueGroup = (options = {}) => ({
  state: options.state || "inWar",
  season: options.season || "2026-07",
  clans: [{ tag: options.clanTag || "#CLAN", warLeague: { name: options.leagueName || "Champion I" } }, { tag: options.opponentTag || "#OPP" }],
  rounds: [{ warTags: [options.warTag || "#WAR1"] }],
});

const buildOneRoundCwlWar = (options = {}) => ({
  state: options.state || "inWar",
  startTime: options.startTime || "2026-07-04T20:00:00.000Z",
  endTime: options.endTime || "2026-07-05T20:00:00.000Z",
  clan: {
    tag: options.clanTag || "#CLAN",
    name: options.clanName || "Tracked Clan",
    stars: options.clanStars == null ? 17 : options.clanStars,
    members: [{
      tag: options.playerTag || "#PLAYER",
      name: options.playerName || "Player",
      attacks: [{
        defenderTag: options.defenderTag || "#BASE",
        stars: options.stars == null ? 3 : options.stars,
        destructionPercentage: options.destruction == null ? 100 : options.destruction,
      }],
    }],
  },
  opponent: {
    tag: options.opponentTag || "#OPP",
    name: options.opponentName || "Opponent Clan",
    stars: options.opponentStars == null ? 14 : options.opponentStars,
    members: [{ tag: options.defenderTag || "#BASE", name: "Base", attacks: [] }],
  },
});

const buildCurrentCwlEventDb = () => ({
  events: {
    seasonEvents: {
      currentCwl: { eventId: "cwl-active", type: "cwl" },
      byId: {
        "cwl-active": {
          eventId: "cwl-active",
          type: "cwl",
          status: "open",
          visibility: "public",
          signupsOpen: true,
          startsAt: "",
          endsAt: "",
          cwlTrackingState: "active",
          cwl: { groups: {} },
          participantsByDiscordId: {
            "100": {
              discordId: "100",
              status: "signed_up",
              accounts: [{ tag: "#PLAYER", name: "Player" }],
            },
          },
        },
      },
    },
  },
});

test("regular-war stars and attacks are oriented to the tracked clan and survive roster validation", () => {
  const backend = loadBackend();
  const mapped = backend.mapCurrentRegularWarFromApiData_("#2LUCULP", {
    state: "inWar",
    teamSize: 15,
    attacksPerMember: 2,
    startTime: "2026-07-15T18:00:00.000Z",
    endTime: "2026-07-16T18:00:00.000Z",
    clan: { tag: "#9PYLQG", name: "Other", stars: 18, attacks: 6, members: [] },
    opponent: { tag: "#2LUCULP", name: "Tracked", stars: 21, attacks: 8, members: [] },
  });
  assert.deepEqual(
    {
      clanTag: mapped.currentWarMeta.clanTag,
      clanStars: mapped.currentWarMeta.clanStars,
      opponentTag: mapped.currentWarMeta.opponentTag,
      opponentStars: mapped.currentWarMeta.opponentStars,
      starStandingAvailable: mapped.currentWarMeta.starStandingAvailable,
    },
    { clanTag: "#2LUCULP", clanStars: 21, opponentTag: "#9PYLQG", opponentStars: 18, starStandingAvailable: true },
  );

  const data = buildRosterData();
  data.rosters[0].trackingMode = "regularWar";
  data.rosters[0].connectedClanTag = "#2LUCULP";
  data.rosters[0].regularWar = {
    lastRefreshedAt: "2026-07-15T20:00:00.000Z",
    currentWar: mapped.currentWarMeta,
    byTag: {},
    membershipByTag: {},
  };
  const currentWar = backend.validateRosterData_(data).rosters[0].regularWar.currentWar;
  assert.equal(currentWar.clanStars, 21);
  assert.equal(currentWar.opponentStars, 18);
  assert.deepEqual({ ...currentWar.attackStanding }, { attacksAllowed: 30, clanAttacks: 8, opponentAttacks: 6 });
  assert.equal(currentWar.starStandingAvailable, true);
  assert.equal(currentWar.endTime, "2026-07-16T18:00:00.000Z");
});

test("a new regular war supersedes a missing result and retains its verified final attendance", () => {
  const backend = loadBackend();
  const clanTag = "#2LUCULP";
  const tag = "#P0LYGQ";
  const data = buildRosterData();
  Object.assign(data.rosters[0], {
    trackingMode: "regularWar",
    connectedClanTag: clanTag,
    main: [Object.assign({}, data.rosters[0].main[0], { tag })],
    warPerformance: {
      regularWarLifecycle: {
        activeWarKey: clanTag + "|#9PYLQG|2026-07-10T18:00:00.000Z",
        activeWarEndTime: "2026-07-12T17:00:00.000Z",
        finalizationDueAt: "2026-07-12T17:02:00.000Z",
        finalizationStatus: "retrying",
        finalizationAttemptCount: 2,
      },
    },
  });
  const war = {
    state: "preparation",
    teamSize: 1,
    attacksPerMember: 2,
    preparationStartTime: "2026-07-12T18:00:00.000Z",
    startTime: "2026-07-13T17:00:00.000Z",
    endTime: "2026-07-14T17:00:00.000Z",
    clan: { tag: clanTag, attacks: 0, members: [{ tag, townHallLevel: 16 }] },
    opponent: { tag: "#9PYLQG", attacks: 0, members: [{ tag: "#P0LYGR", townHallLevel: 16 }] },
  };
  const refresh = (input, currentWar) => backend.refreshRegularWarStatsCore_(input, "main", {
    prefetchedCurrentRegularWarByClanTag: { [clanTag]: backend.mapCurrentRegularWarFromApiData_(clanTag, currentWar) },
    prefetchedRegularWarLogByClanTag: { [clanTag]: [] },
    allowRegularWarHistoryRepair: false,
    allowRegularWarProvisionalFallback: false,
  }).rosterData;
  const prepared = refresh(data, war);
  const tracking = prepared.rosters[0].warPerformance.regularWarLifecycle;
  const warKey = backend.getStableRegularWarKey_(war, clanTag);
  assert.equal(tracking.activeWarKey, warKey);
  assert.equal(tracking.finalizationDueAt, "2026-07-14T17:02:00.000Z");
  assert.equal(tracking.finalizationAttemptCount, 0);
  assert.equal(Object.keys(prepared.rosters[0].warPerformance.regularWarHistoryByKey).length, 0);

  war.state = "warEnded";
  war.clan.attacks = 1;
  war.clan.members[0].attacks = [{ order: 1, defenderTag: "#P0LYGR", stars: 2, destructionPercentage: 80 }];
  const finished = refresh(prepared, war);
  const result = finished.rosters[0].warPerformance.regularWarHistoryByKey[warKey];
  assert.equal(result.moderationTiming.preparationStartTime, war.preparationStartTime);
  assert.equal(result.moderationTiming.endTime, war.endTime);
  assert.equal(result.statsByTag[tag].attacksMissed, 1);
  assert.equal(refresh(finished, { state: "notInWar" }).rosters[0].warPerformance.regularWarLifecycle.finalizationStatus, "finalized");
});

test("direct CWL refresh stores the daily war star standing from prefetched data", () => {
  const backend = loadBackend();
  const rawData = buildRosterData();
  rawData.rosters[0].connectedClanTag = "#2LUCULP";
  const data = backend.validateRosterData_(rawData);
  const leaguegroup = buildOneRoundCwlLeagueGroup({ clanTag: "#2LUCULP", opponentTag: "#9PYLQG" });
  const war = buildOneRoundCwlWar({
    clanTag: "#2LUCULP",
    opponentTag: "#9PYLQG",
    clanStars: 16,
    opponentStars: 13,
  });
  const refreshed = backend.refreshCwlStatsCore_(data, "main", {
    autoRefreshSnapshotMode: true,
    prefetchedLeaguegroupRawByClanTag: { "#2LUCULP": leaguegroup },
    prefetchedCwlWarRawByTag: { "#WAR1": war },
  });
  const currentWar = refreshed.rosterData.rosters[0].cwlStats.currentWar;
  assert.deepEqual(
    {
      state: currentWar.state,
      clanTag: currentWar.clanTag,
      clanStars: currentWar.clanStars,
      opponentTag: currentWar.opponentTag,
      opponentStars: currentWar.opponentStars,
      endTime: currentWar.endTime,
      starStandingAvailable: currentWar.starStandingAvailable,
    },
    {
      state: "inwar",
      clanTag: "#2LUCULP",
      clanStars: 16,
      opponentTag: "#9PYLQG",
      opponentStars: 13,
      endTime: "2026-07-05T20:00:00.000Z",
      starStandingAvailable: true,
    },
  );
});

test("direct CWL refresh retains a preparation-day matchup from prefetched data", () => {
  const backend = loadBackend();
  const rawData = buildRosterData();
  rawData.rosters[0].connectedClanTag = "#2LUCULP";
  const data = backend.validateRosterData_(rawData);
  const leaguegroup = buildOneRoundCwlLeagueGroup({
    state: "preparation",
    clanTag: "#2LUCULP",
    opponentTag: "#9PYLQG",
  });
  const war = buildOneRoundCwlWar({
    state: "preparation",
    clanTag: "#2LUCULP",
    clanName: "Turtle",
    opponentTag: "#9PYLQG",
    opponentName: "Rivals",
    clanStars: 0,
    opponentStars: 0,
    startTime: "2026-08-02T08:00:00.000Z",
  });
  const refreshed = backend.refreshCwlStatsCore_(data, "main", {
    autoRefreshSnapshotMode: true,
    prefetchedLeaguegroupRawByClanTag: { "#2LUCULP": leaguegroup },
    prefetchedCwlWarRawByTag: { "#WAR1": war },
  });
  const currentWar = refreshed.rosterData.rosters[0].cwlStats.currentWar;
  assert.deepEqual(
    {
      state: currentWar.state,
      clanName: currentWar.clanName,
      opponentName: currentWar.opponentName,
      clanStars: currentWar.clanStars,
      opponentStars: currentWar.opponentStars,
      startTime: currentWar.startTime,
      starStandingAvailable: currentWar.starStandingAvailable,
    },
    {
      state: "preparation",
      clanName: "Turtle",
      opponentName: "Rivals",
      clanStars: 0,
      opponentStars: 0,
      startTime: "2026-08-02T08:00:00.000Z",
      starStandingAvailable: true,
    },
  );
});

test("CWL daily tiles retain real round indexes across other clans' wars and missing rounds", () => {
  const backend = loadBackend();
  const rawData = buildRosterData();
  rawData.rosters[0].connectedClanTag = "#2LUCULP";
  const data = backend.validateRosterData_(rawData);
  const leaguegroup = buildOneRoundCwlLeagueGroup({ clanTag: "#2LUCULP", opponentTag: "#9PYLQG" });
  leaguegroup.rounds = [{ warTags: ["#OTHER", "#WAR1"] }, { warTags: ["#0"] }, { warTags: ["#WAR3"] }];
  const war = buildOneRoundCwlWar({ clanTag: "#2LUCULP", opponentTag: "#9PYLQG", stars: 0 });
  const preparation = buildOneRoundCwlWar({ state: "preparation", clanTag: "#2LUCULP", opponentTag: "#9PYLQG" });
  const refreshed = backend.refreshCwlStatsCore_(data, "main", {
    autoRefreshSnapshotMode: true,
    prefetchedLeaguegroupRawByClanTag: { "#2LUCULP": leaguegroup },
    prefetchedCwlWarRawByTag: {
      "#OTHER": buildOneRoundCwlWar({ clanTag: "#ELSEWHERE" }), "#WAR1": war, "#WAR3": preparation,
    },
  });
  const stats = refreshed.rosterData.rosters[0].cwlStats;
  assert.equal(stats.currentWar.roundIndex, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(stats.attackDays)), [
    { roundIndex: 0, warTag: "#WAR1", state: "inwar", starsByTag: { "#PLAYER": 0 } },
    { roundIndex: 2, warTag: "#WAR3", state: "preparation", starsByTag: { "#PLAYER": -1 } },
  ]);
  const sanitized = backend.sanitizeRosterCwlStats_({ ...stats, attackDays: [
    ...stats.attackDays, { roundIndex: 7, warTag: "#BAD", state: "inwar", starsByTag: { "#PLAYER": 3 } },
  ] }, { "#PLAYER": true });
  assert.equal(sanitized.attackDays.length, 2);
  assert.equal(sanitized.attackDays[0].starsByTag["#PLAYER"], 0);
});

test("CWL lineup slots survive Firebase null deletion for pending and missed attacks", () => {
  const backend = loadBackend();
  const retained = { "#PLAYER": true, "#PENDING": true, "#ZERO": true };
  const aggregate = { "#PLAYER": { attacksMade: 1, starsTotal: 2 }, "#PENDING": {}, "#ZERO": { attacksMade: 1, starsTotal: 0 } };
  const active = backend.buildCwlAttackDay_(3, "#WAR4", "inwar", aggregate, retained);
  const ended = backend.buildCwlAttackDay_(2, "#WAR3", "warended", aggregate, retained);
  const legacy = { roundIndex: 1, warTag: "#WAR2", state: "warended", starsByTag: { "#PENDING": null } };
  const beforeWrite = backend.sanitizeRosterCwlStats_({ attackDays: [legacy, ended, active] }, retained);
  const persisted = JSON.parse(JSON.stringify(beforeWrite), (_key, value) => value === null ? undefined : value);
  const afterRead = backend.sanitizeRosterCwlStats_(persisted, retained);
  for (const day of afterRead.attackDays) assert.equal(day.starsByTag["#PENDING"], -1);
  assert.equal(afterRead.attackDays[2].starsByTag["#PLAYER"], 2);
  assert.equal(afterRead.attackDays[2].starsByTag["#ZERO"], 0);
  assert.equal(Object.hasOwn(afterRead.attackDays[2].starsByTag, "#BENCHED"), false);
});

test("CWL refresh keeps game registration separate from clan presence and canonical missing records", () => {
  const backend = loadBackend();
  const rawData = buildRosterData();
  const clanTag = "#2LUCULP";
  const active = { tag: "#PLAYER", name: "Active away", townHallLevel: 16 };
  const reserve = { tag: "#LEFT", name: "Reserve away", townHallLevel: 15 };
  const outsider = { tag: "#NEW", name: "Clan only", townHallLevel: 16 };
  rawData.rosters[0].connectedClanTag = clanTag;
  const data = backend.syncClanRosterPoolCore_(backend.validateRosterData_(rawData), "main", {
    ownershipSnapshot: { membersByRosterId: { main: [outsider] } },
  }).rosterData;
  assert.deepEqual(playerTags(data.rosters[0].missing), [active.tag]);

  const leaguegroup = buildOneRoundCwlLeagueGroup({ clanTag, season: "2026-12-02" });
  leaguegroup.clans[0].members = [active, reserve];
  data.rosters[0].cwlStats = { season: leaguegroup.season };
  const lineup = backend.syncClanTodayLineupCore_(data, "main", {
    autoRefreshSnapshotMode: true,
    prefetchedLeaguegroupRawByClanTag: { [clanTag]: leaguegroup },
    prefetchedCwlWarRawByTag: { "#WAR1": buildOneRoundCwlWar({ clanTag }) },
  });
  assert.equal(lineup.ok, true);
  const roster = lineup.rosterData.rosters[0];
  assert.deepEqual(playerTags(roster.cwlRosterMembership.clanMembers.players), [outsider.tag]);
  assert.deepEqual(playerTags(roster.cwlRosterMembership.registration.players), [active.tag, reserve.tag]);
  assert.equal(roster.cwlRosterMembership.registration.season, "2026-12");
  assert.equal(roster.publicLineupProjection.season, "2026-12");
  assert.deepEqual(playerTags(roster.main), [active.tag]);
  assert.deepEqual(playerTags(roster.subs), [outsider.tag], "the clan-only member remains available to the app's player management");
  const tracked = backend.buildRosterStatsTrackedTagSet_(roster);
  assert.equal(tracked[reserve.tag], true, "registered players retain CWL stats without a canonical row");
  const planner = backend.buildCwlPlanningSnapshot_(roster, { season: "2026-12" }, backend.getBenchPlannerConfig_());
  assert.deepEqual(playerTags(planner.players), [active.tag]);

  const failed = backend.syncClanTodayLineupCore_(lineup.rosterData, "main", {
    autoRefreshSnapshotMode: true,
    prefetchedLeaguegroupErrorByClanTag: { [clanTag]: new Error("temporary API failure") },
  });
  assert.equal(failed.ok, false);
  assert.deepEqual(playerTags(failed.rosterData.rosters[0].cwlRosterMembership.registration.players), [active.tag, reserve.tag]);
  assert.equal(failed.rosterData.rosters[0].publicLineupProjection.stale, true);
  const changedClan = clone(failed.rosterData);
  changedClan.rosters[0].connectedClanTag = "#9PYLQG";
  assert.equal(backend.validateRosterData_(changedClan).rosters[0].cwlRosterMembership, undefined);
});

test("direct CWL fallback finalization carries its season into canonical follow-up history exactly once", () => {
  const backend = loadBackend();
  const rawData = buildRosterData();
  rawData.rosters[0].connectedClanTag = "#2LUCULP";
  const data = backend.validateRosterData_(rawData);
  const leaguegroup = buildOneRoundCwlLeagueGroup({
    state: "ended",
    season: "2026-09",
    clanTag: "#2LUCULP",
    opponentTag: "#9PYLQG",
  });
  const war = buildOneRoundCwlWar({
    state: "warEnded",
    clanTag: "#2LUCULP",
    opponentTag: "#9PYLQG",
    playerTag: "#PLAYER",
    stars: 2,
    destruction: 81,
    startTime: "2026-09-03T20:00:00.000Z",
    endTime: "2026-09-04T20:00:00.000Z",
  });
  const refreshOptions = {
    autoRefreshSnapshotMode: true,
    prefetchedLeaguegroupRawByClanTag: { "#2LUCULP": leaguegroup },
    prefetchedCwlWarRawByTag: { "#WAR1": war },
  };

  const eventCandidates = [];
  const previousSink = backend.beginPlayerWarEventCandidateCapture_(eventCandidates);
  let refreshed;
  try {
    refreshed = backend.refreshCwlStatsCore_(data, "main", refreshOptions);
  } finally {
    backend.endPlayerWarEventCandidateCapture_(previousSink);
  }

  assert.equal(refreshed.result.finalizedCwlWars, 1);
  assert.equal(eventCandidates.length, 1);
  assert.equal(eventCandidates[0].season, "2026-09");
  assert.equal(eventCandidates[0].rosterId, "main");

  const finalized = backend.finalizePlayerWarEventCandidates_(
    backend.createEmptyPlayerWarPerformanceStore_(),
    eventCandidates,
    {
      persist: false,
      existingRecordsByEventId: {},
      nowIso: "2026-09-04T20:03:00.000Z",
      stage: "cutover",
    },
  );
  const season = finalized.store.byTag["#PLAYER"].cwlSeasonContext.bySeason["2026-09"];
  assert.equal(finalized.acceptedCount, 1);
  assert.equal(JSON.stringify(season.finalizedEventIds), JSON.stringify([eventCandidates[0].eventId]));
  assert.equal(season.stats.countedAttacks, 1);
  assert.equal(season.stats.starsTotal, 2);

  const replayCandidates = [];
  const replayPreviousSink = backend.beginPlayerWarEventCandidateCapture_(replayCandidates);
  let replayed;
  try {
    replayed = backend.refreshCwlStatsCore_(refreshed.rosterData, "main", refreshOptions);
  } finally {
    backend.endPlayerWarEventCandidateCapture_(replayPreviousSink);
  }
  assert.equal(replayed.result.finalizedCwlWars, 0);
  assert.equal(replayCandidates.length, 0);
});

test("settled CWL coordinator data reaches canonical season history used by follow-up", () => {
  const backend = installMemoryFirebase(loadBackend(), buildCurrentCwlEventDb());
  const rawData = buildRosterData();
  rawData.rosterOrder = ["main"];
  rawData.rosters = [rawData.rosters[0]];
  rawData.rosters[0].connectedClanTag = "#2LUCULP";
  const data = backend.validateRosterData_(rawData);
  const leaguegroup = buildOneRoundCwlLeagueGroup({
    state: "inWar",
    season: "2026-09",
    clanTag: "#2LUCULP",
    opponentTag: "#9PYLQG",
  });
  leaguegroup.clans[0].members = [{ tag: "#PLAYER", name: "Player", townHallLevel: 16 }];
  const war = buildOneRoundCwlWar({
    state: "warEnded",
    clanTag: "#2LUCULP",
    opponentTag: "#9PYLQG",
    playerTag: "#PLAYER",
    stars: 2,
    destruction: 81,
    startTime: "2026-09-03T20:00:00.000Z",
    endTime: "2026-09-04T20:00:00.000Z",
  });
  const coordinatorOptions = (nowIso) => ({
    nowIso,
    includeTargetEvidence: false,
    prefetchedLeaguegroupRawByClanTag: { "#2LUCULP": leaguegroup },
    prefetchedCwlWarRawByTag: { "#WAR1": war },
  });

  const confirming = backend.buildCwlCoordinatorResult_(
    data,
    coordinatorOptions("2026-09-04T20:00:00.000Z"),
  );
  assert.equal(confirming.viewsByClanTag["#2LUCULP"].contributions[0].status, "confirming");
  const settled = backend.buildCwlCoordinatorResult_(
    data,
    coordinatorOptions("2026-09-04T20:03:00.000Z"),
  );
  assert.equal(settled.viewsByClanTag["#2LUCULP"].contributions[0].status, "settled");
  const lineup = backend.syncClanTodayLineupCore_(data, "main", { cwlCoordinatorResult: settled });
  assert.equal(lineup.rosterData.rosters[0].cwlRosterMembership.registration.season, "2026-09");
  assert.deepEqual(playerTags(lineup.rosterData.rosters[0].cwlRosterMembership.registration.players), ["#PLAYER"]);

  const eventCandidates = [];
  const previousSink = backend.beginPlayerWarEventCandidateCapture_(eventCandidates);
  try {
    const refreshed = backend.refreshCwlStatsCore_(data, "main", { cwlCoordinatorResult: settled });
    assert.deepEqual(JSON.parse(JSON.stringify(refreshed.rosterData.rosters[0].cwlStats.attackDays)), [
      { roundIndex: 0, warTag: "#WAR1", state: "warended", starsByTag: { "#PLAYER": 2 } },
    ]);
  } finally {
    backend.endPlayerWarEventCandidateCapture_(previousSink);
  }
  assert.equal(eventCandidates.length, 1);
  assert.equal(eventCandidates[0].season, "2026-09");

  const finalized = backend.finalizePlayerWarEventCandidates_(
    backend.createEmptyPlayerWarPerformanceStore_(),
    eventCandidates,
    {
      persist: false,
      existingRecordsByEventId: {},
      nowIso: "2026-09-04T20:04:00.000Z",
      stage: "cutover",
    },
  );
  const followupSeason = finalized.store.byTag["#PLAYER"].cwlSeasonContext.bySeason["2026-09"];
  assert.equal(followupSeason.stats.possibleAttacks, 1);
  assert.equal(followupSeason.stats.usedAttacks, 1);
  assert.equal(followupSeason.stats.starsTotal, 2);
  assert.equal(followupSeason.lastEventAt.length > 0, true);
});

test("regular-war mode captures settled coordinator CWL history without changing its mode or panels", () => {
  const backend = loadBackend();
  const rawData = buildRosterData();
  rawData.rosterOrder = ["main"];
  rawData.rosters = [rawData.rosters[0]];
  rawData.rosters[0].connectedClanTag = "#2LUCULP";
  rawData.rosters[0].trackingMode = "regularWar";
  const data = backend.validateRosterData_(rawData);
  const beforeCwlStats = JSON.stringify(data.rosters[0].cwlStats || null);
  const war = buildOneRoundCwlWar({
    state: "warEnded",
    clanTag: "#2LUCULP",
    opponentTag: "#9PYLQG",
    playerTag: "#PLAYER",
    stars: 2,
    destruction: 81,
    startTime: "2026-09-03T20:00:00.000Z",
    endTime: "2026-09-04T20:00:00.000Z",
  });
  const historyStatsByTag = backend.computeCwlWarStatsFromWar_(war, "#2LUCULP", { "#PLAYER": true });
  const cwlCoordinatorClanView = {
    clanTag: "#2LUCULP",
    eventId: "cwl-2026-09",
    season: "2026-09",
    aggregateByTag: {},
    contributions: [
      {
        warTag: "#CONFIRMING",
        status: "confirming",
        historyStatsByTag,
        startTime: "2026-09-02T20:00:00.000Z",
        endTime: "2026-09-03T20:00:00.000Z",
      },
      {
        warTag: "#WAR1",
        status: "settled",
        historyStatsByTag,
        startTime: "2026-09-03T20:00:00.000Z",
        endTime: "2026-09-04T20:00:00.000Z",
      },
    ],
  };
  const refreshOptions = {
    autoRefreshSnapshotMode: true,
    allowRegularWarHistoryRepair: false,
    prefetchedCurrentRegularWarByClanTag: {
      "#2LUCULP": backend.buildNoCurrentRegularWarResult_("#2LUCULP"),
    },
    cwlCoordinatorClanView,
  };

  const eventCandidates = [];
  const previousSink = backend.beginPlayerWarEventCandidateCapture_(eventCandidates);
  let refreshed;
  try {
    refreshed = backend.refreshRegularWarStatsCore_(data, "main", refreshOptions);
  } finally {
    backend.endPlayerWarEventCandidateCapture_(previousSink);
  }

  const roster = refreshed.rosterData.rosters[0];
  assert.equal(refreshed.result.mode, "regularWar");
  assert.equal(refreshed.result.cwlHistoryFinalizedWars, 1);
  assert.equal(roster.trackingMode, "regularWar");
  assert.equal(roster.regularWar.currentWar.state, "notinwar");
  assert.equal(JSON.stringify(roster.cwlStats || null), beforeCwlStats);
  assert.equal(roster.warPerformance.processedCwlWarTags["#WAR1"], true);
  assert.equal(roster.warPerformance.processedCwlWarTags["#CONFIRMING"], undefined);
  assert.equal(eventCandidates.length, 1);
  assert.equal(eventCandidates[0].season, "2026-09");
  assert.equal(eventCandidates[0].rosterId, "main");

  const finalized = backend.finalizePlayerWarEventCandidates_(
    backend.createEmptyPlayerWarPerformanceStore_(),
    eventCandidates,
    {
      persist: false,
      existingRecordsByEventId: {},
      nowIso: "2026-09-04T20:04:00.000Z",
      stage: "cutover",
    },
  );
  const followupSeason = finalized.store.byTag["#PLAYER"].cwlSeasonContext.bySeason["2026-09"];
  assert.equal(followupSeason.stats.possibleAttacks, 1);
  assert.equal(followupSeason.stats.usedAttacks, 1);
  assert.equal(followupSeason.stats.starsTotal, 2);

  const replayCandidates = [];
  const replayPreviousSink = backend.beginPlayerWarEventCandidateCapture_(replayCandidates);
  let replayed;
  try {
    replayed = backend.refreshRegularWarStatsCore_(refreshed.rosterData, "main", refreshOptions);
  } finally {
    backend.endPlayerWarEventCandidateCapture_(replayPreviousSink);
  }
  assert.equal(replayed.result.cwlHistoryFinalizedWars, 0);
  assert.equal(replayCandidates.length, 0);
});

const installPublishedActiveVersion = (backend, dataRaw) => {
  const data = backend.validateRosterData_(dataRaw || buildRosterData());
  return backend.writeActiveRosterVersionShards_("source-1", data, {
    source: "test",
    runId: "source-1",
    publishedAt: "2026-07-04T00:00:00.000Z",
    sourceFingerprint: "fingerprint-source-1",
    publish: true,
  });
};

const installCwlFetch = (backend, getWarRaw, options = {}) => {
  const paths = [];
  backend.cocFetchAllByPathEntries_ = (entriesRaw) => {
    const entries = Array.isArray(entriesRaw) ? entriesRaw : [];
    const dataByKey = {};
    const errorByKey = {};
    const leaguegroup = options.leaguegroup || buildOneRoundCwlLeagueGroup(options);
    const getWar = typeof getWarRaw === "function" ? getWarRaw : () => (getWarRaw || buildOneRoundCwlWar(options));
    for (const entry of entries) {
      paths.push(entry.path);
      if (entry.path.includes("/currentwar/leaguegroup")) {
        if (options.groupError) errorByKey[entry.key] = Object.assign(new Error("group failed"), { statusCode: 500 });
        else dataByKey[entry.key] = leaguegroup;
      } else if (entry.path.includes("/clans/") && !entry.path.includes("/currentwar")) {
        dataByKey[entry.key] = { tag: entry.key, warLeague: { name: entry.key === "#CLAN" ? "Champion I" : "Master I" } };
      } else if (entry.path.includes("/clanwarleagues/wars/")) {
        if (options.warError) errorByKey[entry.key] = Object.assign(new Error("war failed"), { statusCode: 500 });
        else dataByKey[entry.key] = getWar(entry.key);
      } else if (entry.path.endsWith("/members")) {
        dataByKey[entry.key] = { items: [] };
      } else if (entry.path.endsWith("/currentwar")) {
        errorByKey[entry.key] = Object.assign(new Error("not in war"), { statusCode: 404 });
      }
    }
    return { dataByKey, errorByKey, requestCount: entries.length, batchCount: entries.length ? 1 : 0 };
  };
  return paths;
};

test("auto-refresh task builder preserves CWL work by default and omits it only when explicitly disabled", () => {
  const backend = loadBackend();
  const defaultTypes = Array.from(
    backend.buildAutoRefreshQueueTasks_("run-default", ["main", "second"]),
    (task) => task.type,
  );
  const regularWarTypes = Array.from(
    backend.buildAutoRefreshQueueTasks_("run-regular", ["main", "second"], { includeCwlSideTasks: false }),
    (task) => task.type,
  );

  assert.deepEqual(defaultTypes, ["cwlCoordinator", "roster", "roster", "cwlFinalCoordinator", "finalize"]);
  assert.deepEqual(regularWarTypes, ["roster", "roster", "finalize"]);
  assert.equal(backend.hasAutoRefreshCwlTrackingRoster_([{ trackingMode: "regularWar" }, { trackingMode: "cwl" }]), true);
  assert.equal(backend.hasAutoRefreshCwlTrackingRoster_([{ trackingMode: "regularWar" }]), false);
  assert.equal(backend.normalizeAutoRefreshQueueCurrent_({ runId: "pre-rollout", kind: "auto-refresh-queue" }).cwlSideWorkEnabled, true);
});

test("queue worker drains several lightweight tasks in one invocation with diagnostics", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { runId, tasks } = setupSyntheticQueueRun(backend, [
    { type: "metricCopy" },
    { type: "metricCopy" },
    { type: "metricCopy" },
    { type: "cwlFinalCoordinator" },
  ]);
  disableQueueCwlPreflights(backend);
  const completed = [];
  backend.executeAutoRefreshMetricCopyTask_ = (_current, task) => {
    completed.push(task.taskId);
    return { copiedCount: 1 };
  };

  const result = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });
  const current = backend.readAutoRefreshQueueCurrent_();

  assert.deepEqual(completed, tasks.slice(0, 3).map((task) => task.taskId));
  assert.equal(result.inProgress, true);
  assert.equal(result.reason, "cwlBoundary");
  assert.equal(result.tasksCompleted, 3);
  assert.equal(result.elapsedMs >= 0, true);
  assert.equal(result.remainingMs > 0, true);
  assert.equal(result.exitReason, "cwlBoundary");
  assert.equal(current.currentTaskIndex, 3);
  assert.equal(backend.readAutoRefreshTask_(runId, tasks[0].taskId).status, "completed");
  assert.equal(backend.readAutoRefreshTask_(runId, tasks[2].taskId).status, "completed");
  assert.equal(backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshWorkerTick").length, 2);
  assert.notEqual(backend.__properties.get("AUTO_REFRESH_JOB_TRIGGER_ID"), backend.__properties.get("AUTO_REFRESH_JOB_WATCHDOG_TRIGGER_ID"));
});

test("queue worker continues from a coordinator task into a roster task when budget permits", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { tasks } = setupSyntheticQueueRun(backend, [
    { type: "cwlCoordinator" },
    { type: "roster", rosterId: "main" },
    { type: "cwlFinalCoordinator" },
  ], { rosterIds: ["main"] });
  disableQueueCwlPreflights(backend);
  const completed = [];
  backend.executeAutoRefreshCwlCoordinatorTask_ = (_current, task) => {
    completed.push(task.taskId);
    return { captured: true };
  };
  backend.executeAutoRefreshRosterTask_ = (_current, task) => {
    completed.push(task.taskId);
    return { issueCount: 0 };
  };

  const result = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });

  assert.deepEqual(completed, [tasks[0].taskId, tasks[1].taskId]);
  assert.equal(result.reason, "cwlBoundary");
  assert.equal(result.tasksCompleted, 2);
  assert.equal(result.processedRosters, 1);
});

test("queue worker drains multiple fast roster tasks before the CWL boundary", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { tasks } = setupSyntheticQueueRun(backend, [
    { type: "roster", rosterId: "main" },
    { type: "roster", rosterId: "second" },
    { type: "roster", rosterId: "third" },
    { type: "cwlFinalCoordinator" },
  ], { rosterIds: ["main", "second", "third"] });
  disableQueueCwlPreflights(backend);
  const completed = [];
  backend.executeAutoRefreshRosterTask_ = (_current, task) => {
    completed.push(task.rosterId);
    return { issueCount: 0 };
  };

  const result = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });

  assert.deepEqual(completed, ["main", "second", "third"]);
  assert.equal(result.reason, "cwlBoundary");
  assert.equal(result.tasksCompleted, 3);
  assert.equal(result.processedRosters, 3);
});

test("queue worker refuses the next task when its start reserve is unavailable", () => {
  const backend = installMemoryFirebase(loadBackend());
  setupSyntheticQueueRun(backend, [{ type: "metricCopy" }]);
  disableQueueCwlPreflights(backend);
  let calls = 0;
  backend.executeAutoRefreshMetricCopyTask_ = () => {
    calls++;
    return {};
  };

  const result = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() - 269000 });

  assert.equal(calls, 0);
  assert.equal(result.reason, "beforeTaskBudget");
  assert.equal(result.tasksCompleted, 0);
  assert.equal(result.exitReason, "beforeTaskBudget");
  assert.equal(backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshWorkerTick").length, 1);
});

test("queue worker retains a roster task when its next phase reserve is unavailable", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { runId, tasks } = setupSyntheticQueueRun(backend, [
    { type: "metricCopy" },
    { type: "roster", rosterId: "main" },
    { type: "metricCopy" },
  ], { rosterIds: ["main"] });
  disableQueueCwlPreflights(backend);
  backend.executeAutoRefreshMetricCopyTask_ = () => ({});

  const result = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() - 170000 });
  const current = backend.readAutoRefreshQueueCurrent_();

  assert.equal(result.inProgress, true);
  assert.equal(result.tasksCompleted, 1);
  assert.equal(result.reason, "beforePrimarySnapshotBudget");
  assert.equal(current.currentTaskIndex, 1);
  assert.equal(backend.readAutoRefreshTask_(runId, tasks[1].taskId).status, "pending");
  assert.equal(backend.readAutoRefreshTask_(runId, tasks[2].taskId).status, "pending");
  assert.equal(backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshWorkerTick").length, 2);
});

test("queue worker preserves continuation after a deferred task", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { runId, tasks } = setupSyntheticQueueRun(backend, [
    { type: "metricCopy" },
    { type: "metricCopy" },
    { type: "metricCopy" },
  ]);
  disableQueueCwlPreflights(backend);
  const calls = [];
  backend.executeAutoRefreshMetricCopyTask_ = (_current, task) => {
    calls.push(task.taskId);
    return calls.length === 2 ? { deferred: true, reason: "after-input-chunk" } : {};
  };

  const result = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });
  const current = backend.readAutoRefreshQueueCurrent_();

  assert.deepEqual(calls, [tasks[0].taskId, tasks[1].taskId]);
  assert.equal(result.reason, "after-input-chunk");
  assert.equal(result.tasksCompleted, 1);
  assert.equal(current.currentTaskIndex, 1);
  assert.equal(backend.readAutoRefreshTask_(runId, tasks[1].taskId).status, "pending");
  assert.equal(backend.readAutoRefreshTask_(runId, tasks[2].taskId).status, "pending");
  assert.equal(backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshWorkerTick").length, 2);
});

test("a Firebase timeout resumes the failed metric chunk without discarding completed tasks", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { runId, tasks } = setupSyntheticQueueRun(backend, [
    { type: "metricCopy" }, { type: "metricCopy" }, { type: "cwlCoordinator" },
  ]);
  disableQueueCwlPreflights(backend);
  const calls = [];
  backend.executeAutoRefreshMetricCopyTask_ = (_current, task) => {
    calls.push(task.taskId);
    if (calls.length === 2) {
      const error = new Error("Zeitüberschreitung: Firebase metric range");
      error.code = "FIREBASE_TRANSPORT";
      throw error;
    }
    return {};
  };
  const deferred = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });
  const retained = backend.readAutoRefreshQueueCurrent_();
  assert.equal(deferred.reason, "firebaseTransient");
  assert.equal(retained.runId, runId);
  assert.equal(retained.currentTaskIndex, 1);
  assert.equal(backend.readAutoRefreshTask_(runId, tasks[0].taskId).status, "completed");
  assert.equal(backend.readAutoRefreshTask_(runId, tasks[1].taskId).status, "pending");
  assert.equal(backend.readAutoRefreshLastJobState_(), null);
  assert.equal(backend.__triggers.filter(trigger => trigger.getHandlerFunction() === "autoRefreshWorkerTick").length, 2);

  const resumed = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });
  assert.equal(resumed.reason, "cwlBoundary");
  assert.deepEqual(calls, [tasks[0].taskId, tasks[1].taskId, tasks[1].taskId]);
  assert.equal(backend.readAutoRefreshTask_(runId, tasks[1].taskId).status, "completed");
});

test("transient Firebase classification excludes invalid data and authorization failures", () => {
  const backend = loadBackend();
  for (const code of ["FIREBASE_TRANSPORT", "FIREBASE_BATCH_DEFERRED"]) {
    assert.equal(backend.isAutoRefreshRetryableFirebaseError_({ code }), true);
  }
  for (const status of [0, 408, 429, 500, 503]) {
    assert.equal(backend.isAutoRefreshRetryableFirebaseError_({ code: "FIREBASE_HTTP", firebaseStatusCode: status }), true);
  }
  for (const status of [400, 401, 403, 404, 422]) {
    assert.equal(backend.isAutoRefreshRetryableFirebaseError_({ code: "FIREBASE_HTTP", firebaseStatusCode: status }), false);
  }
  assert.equal(backend.isAutoRefreshRetryableFirebaseError_(new Error("invalid metric range response")), false);
  assert.equal(backend.isAutoRefreshRetryableFirebaseError_({ code: "FIREBASE_TRANSPORT", message: "Bandwidth quota exceeded" }), false);
  assert.equal(backend.isAutoRefreshRetryableFirebaseError_({ code: "FIREBASE_TRANSPORT", message: "Service invoked too many times for one day: urlfetch" }), false);
});

test("a transient Firebase error escaping a worker checkpoint retains the run with local recovery", () => {
  const backend = installMemoryFirebase(loadBackend());
  backend.__properties.set("AUTO_REFRESH_ENABLED", "1");
  const { runId } = setupSyntheticQueueRun(backend, [{ type: "metricCopy" }]);
  backend.continueAutoRefreshQueueWorker_ = () => {
    const error = new Error("Firebase unavailable");
    error.code = "FIREBASE_HTTP";
    error.firebaseStatusCode = 503;
    throw error;
  };
  backend.failCurrentAutoRefreshJobAfterError_ = () => assert.fail("transient failures must retain the run");
  backend.maybeRepairCloudflareActiveRosterMirrorAfterAutoRefreshTick_ = () => null;
  const request = backend.firebaseRequestJson_;
  backend.firebaseRequestJson_ = () => assert.fail("recovery after transport failure must be local-only");
  const result = backend.autoRefreshWorkerTickInternal_();
  backend.firebaseRequestJson_ = request;
  assert.equal(result.reason, "firebaseTransient");
  assert.equal(backend.readAutoRefreshQueueCurrent_().runId, runId);
  assert.equal(backend.__triggers.filter(trigger => trigger.getHandlerFunction() === "autoRefreshWorkerTick").length, 2);
});

test("queue worker stops at a newly reached CWL boundary", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { runId, tasks } = setupSyntheticQueueRun(backend, [
    { type: "metricCopy" },
    { type: "cwlCoordinator" },
    { type: "roster", rosterId: "main" },
  ]);
  disableQueueCwlPreflights(backend);
  const calls = [];
  backend.executeAutoRefreshMetricCopyTask_ = (_current, task) => {
    calls.push(task.taskId);
    return {};
  };
  backend.executeAutoRefreshCwlCoordinatorTask_ = (_current, task) => {
    calls.push(task.taskId);
    return {};
  };

  const result = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });
  const current = backend.readAutoRefreshQueueCurrent_();

  assert.deepEqual(calls, [tasks[0].taskId]);
  assert.equal(result.reason, "cwlBoundary");
  assert.equal(current.currentTaskIndex, 1);
  assert.equal(backend.readAutoRefreshTask_(runId, tasks[1].taskId).status, "pending");
});

test("queue worker skips completed idempotent tasks and continues safely", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { tasks } = setupSyntheticQueueRun(backend, [
    { type: "metricCopy", status: "completed", completedAt: "2026-05-25T00:00:00.000Z" },
    { type: "metricCopy" },
    { type: "cwlFinalCoordinator" },
  ]);
  disableQueueCwlPreflights(backend);
  backend.isAutoRefreshTaskResultComplete_ = (_runId, task) => task.taskId === tasks[0].taskId;
  const calls = [];
  backend.executeAutoRefreshMetricCopyTask_ = (_current, task) => {
    calls.push(task.taskId);
    return {};
  };

  const result = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });

  assert.deepEqual(calls, [tasks[1].taskId]);
  assert.equal(result.reason, "cwlBoundary");
  assert.equal(result.tasksCompleted, 1);
  assert.equal(backend.readAutoRefreshQueueCurrent_().currentTaskIndex, 2);
});

test("retryable queue failures do not start later tasks", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { runId, tasks } = setupSyntheticQueueRun(backend, [
    { type: "metricCopy" },
    { type: "metricCopy" },
    { type: "cwlFinalCoordinator" },
  ]);
  disableQueueCwlPreflights(backend);
  const calls = [];
  backend.executeAutoRefreshMetricCopyTask_ = (_current, task) => {
    calls.push(task.taskId);
    if (calls.length === 1) return { deferred: true, reason: "retryable-external" };
    return {};
  };

  const result = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });

  assert.deepEqual(calls, [tasks[0].taskId]);
  assert.equal(result.reason, "retryable-external");
  assert.equal(result.tasksCompleted, 0);
  assert.equal(backend.readAutoRefreshTask_(runId, tasks[1].taskId).status, "pending");
});

test("fatal queue failures stop before later tasks and clean up the queue", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { runId, tasks } = setupSyntheticQueueRun(backend, [
    { type: "metricCopy" },
    { type: "metricCopy" },
  ]);
  disableQueueCwlPreflights(backend);
  const calls = [];
  backend.executeAutoRefreshMetricCopyTask_ = (_current, task) => {
    calls.push(task.taskId);
    throw new Error("fatal-external");
  };

  assert.throws(
    () => backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() }),
    /fatal-external/,
  );

  assert.deepEqual(calls, [tasks[0].taskId]);
  assert.equal(backend.readAutoRefreshQueueCurrent_(), null);
  assert.equal(backend.readAutoRefreshTask_(runId, tasks[1].taskId), null);
  assert.equal(backend.__triggers.length, 0);
});

test("queue worker startup uses a later watchdog than normal continuation", () => {
  const backend = installMemoryFirebase(loadBackend());
  setupSyntheticQueueRun(backend, [
    { type: "metricCopy" },
    { type: "cwlFinalCoordinator" },
  ]);
  disableQueueCwlPreflights(backend);
  backend.executeAutoRefreshMetricCopyTask_ = () => {
    throw new Error("startup-watchdog-test");
  };

  assert.throws(
    () => backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() }),
    /startup-watchdog-test/,
  );

  const workerRequests = backend.__triggerRequests.filter((request) => request.handler === "autoRefreshWorkerTick");
  assert.equal(workerRequests.length, 1);
  assert.ok(workerRequests[0].delayMs <= 960000 && workerRequests[0].delayMs >= 959000);
  assert.equal(backend.__triggers.length, 0);
});

test("deferred queue work keeps independent watchdog and normal continuation paths", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { runId, tasks } = setupSyntheticQueueRun(backend, [{ type: "metricCopy" }]);
  disableQueueCwlPreflights(backend);
  backend.executeAutoRefreshMetricCopyTask_ = () => ({ deferred: true, reason: "test-defer" });

  const result = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });
  const workerTriggers = backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshWorkerTick");
  const workerRequests = backend.__triggerRequests.filter((request) => request.handler === "autoRefreshWorkerTick");

  assert.equal(result.reason, "test-defer");
  assert.equal(backend.readAutoRefreshTask_(runId, tasks[0].taskId).status, "pending");
  assert.equal(workerRequests.length, 2);
  assert.ok(workerRequests[0].delayMs <= 960000 && workerRequests[0].delayMs >= 959000);
  assert.ok(workerRequests[1].delayMs >= 59500 && workerRequests[1].delayMs <= 60000);
  assert.equal(workerTriggers.length, 2);
  assert.equal(workerTriggers.some((trigger) => trigger.requestedDelayMs >= 59500 && trigger.requestedDelayMs <= 60000), true);
  assert.equal(workerTriggers.some((trigger) => trigger.requestedDelayMs <= 960000 && trigger.requestedDelayMs >= 959000), true);
});

test("terminal completion removes the delayed watchdog", () => {
  const backend = installMemoryFirebase(loadBackend());
  setupSyntheticQueueRun(backend, [
    { type: "metricCopy" },
    { type: "finalize" },
  ]);
  disableQueueCwlPreflights(backend);
  const calls = [];
  backend.executeAutoRefreshMetricCopyTask_ = (_current, task) => {
    calls.push(task.type);
    return {};
  };
  backend.executeAutoRefreshFinalizeTask_ = (current, task) => {
    calls.push(task.type);
    backend.archiveAndClearAutoRefreshQueueStateBestEffort_(current, "completed", "test complete", "", "test terminal cleanup");
    return { ok: true, status: "completed" };
  };

  const result = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });
  const workerRequests = backend.__triggerRequests.filter((request) => request.handler === "autoRefreshWorkerTick");

  assert.equal(result.status, "completed");
  assert.deepEqual(calls, ["metricCopy", "finalize"]);
  assert.equal(workerRequests.length, 1);
  assert.ok(workerRequests[0].delayMs <= 960000 && workerRequests[0].delayMs >= 959000);
  assert.equal(backend.__triggers.length, 0);
});

test("watchdog and continuation scheduling keep one effective trigger of each kind", () => {
  const backend = loadBackend();

  backend.scheduleAutoRefreshJobWatchdog_();
  backend.scheduleAutoRefreshJobResume_();
  backend.scheduleAutoRefreshJobWatchdog_();

  const workerTriggers = backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshWorkerTick");
  const workerRequests = backend.__triggerRequests.filter((request) => request.handler === "autoRefreshWorkerTick");

  assert.equal(workerRequests.length, 2);
  assert.ok(workerRequests[0].delayMs <= 960000 && workerRequests[0].delayMs >= 959000);
  assert.ok(workerRequests[1].delayMs >= 59500 && workerRequests[1].delayMs <= 60000);
  assert.equal(workerTriggers.length, 2);
  assert.equal(workerTriggers.some((trigger) => trigger.requestedDelayMs >= 59500 && trigger.requestedDelayMs <= 60000), true);
  assert.equal(workerTriggers.some((trigger) => trigger.requestedDelayMs <= 960000 && trigger.requestedDelayMs >= 959000), true);
  assert.notEqual(backend.__properties.get("AUTO_REFRESH_JOB_TRIGGER_ID"), backend.__properties.get("AUTO_REFRESH_JOB_WATCHDOG_TRIGGER_ID"));
});

test("final CWL coordinator and finalization can complete in one invocation", () => {
  const backend = installMemoryFirebase(loadBackend());
  setupSyntheticQueueRun(backend, [
    { type: "cwlFinalCoordinator" },
    { type: "finalize" },
  ]);
  disableQueueCwlPreflights(backend);
  const calls = [];
  backend.executeAutoRefreshFinalCwlCoordinatorTask_ = (_current, task) => {
    calls.push(task.type);
    return { captured: true };
  };
  backend.executeAutoRefreshFinalizeTask_ = (current, task) => {
    calls.push(task.type);
    backend.archiveAndClearAutoRefreshQueueStateBestEffort_(current, "completed", "test CWL complete", "", "test CWL cleanup");
    return { ok: true, status: "completed" };
  };

  const result = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });

  assert.equal(result.status, "completed");
  assert.deepEqual(calls, ["cwlFinalCoordinator", "finalize"]);
  assert.equal(result.tasksCompleted, 2);
  assert.equal(backend.__triggers.length, 0);
});

test("CWL side-task deadline keeps outer checkpoint reserve and advances canonical work", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { runId, tasks } = setupSyntheticQueueRun(backend, [
    { type: "cwlCoordinator" },
    { type: "cwlFinalCoordinator" },
  ]);
  disableQueueCwlPreflights(backend);
  let nestedRemainingMs = 0;
  let checkpointRemainingMs = 0;
  const realNow = Date.now;
  let nowMs = realNow();
  Date.now = () => nowMs;
  backend.executeAutoRefreshCwlCoordinatorTask_ = () => {
    nestedRemainingMs = backend.getExecutionRemainingMs_();
    // Consume the full usable portion of the nested budget. The nested context
    // must unwind before the worker checkpoints the terminal side outcome.
    nowMs += 120000;
    throw backend.createExecutionDeadlineError_("FIREBASE_REQUEST_TIMEOUT_SECONDS", 60000);
  };
  const originalWriteTask = backend.writeAutoRefreshTask_;
  backend.writeAutoRefreshTask_ = (runIdRaw, taskRaw) => {
    if (taskRaw && taskRaw.sidePhaseTerminal === true) checkpointRemainingMs = backend.getExecutionRemainingMs_();
    return originalWriteTask(runIdRaw, taskRaw);
  };

  let result;
  try {
    result = backend.runWithExecutionDeadline_(
      "test-auto-refresh-worker",
      backend.AUTO_REFRESH_JOB_EXECUTION_BUDGET_MS,
      () => backend.continueAutoRefreshQueueWorker_({ executionStartMs: nowMs }),
      { cleanupReserveMs: backend.APP_SCRIPT_EXECUTION_CLEANUP_RESERVE_MS, recoveryScope: "autoRefresh" },
    );
  } finally {
    Date.now = realNow;
  }
  const failedSideTask = backend.readAutoRefreshTask_(runId, tasks[0].taskId);
  const current = backend.readAutoRefreshQueueCurrent_();

  assert.ok(nestedRemainingMs <= 150000);
  assert.ok(nestedRemainingMs > 145000);
  assert.ok(checkpointRemainingMs >= 145000);
  assert.equal(failedSideTask.status, "completed");
  assert.equal(failedSideTask.sidePhaseTerminal, true);
  assert.equal(failedSideTask.summary, "side-phase-failed");
  assert.equal(current.currentTaskIndex, 1);
  assert.equal(result.reason, "cwlBoundary");
  assert.equal(result.tasksCompleted, 1);
});

test("terminal CWL side deadline does not rerun through the real roster preflight", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { runId, tasks } = setupSyntheticQueueRun(backend, [
    { type: "cwlCoordinator" },
    { type: "roster", rosterId: "main" },
  ]);
  let cwlCalls = 0;
  let rosterCalls = 0;
  backend.executeAutoRefreshCwlCoordinatorTask_ = () => {
    cwlCalls++;
    throw backend.createExecutionDeadlineError_("FIREBASE_REQUEST_TIMEOUT_SECONDS", 60000);
  };
  backend.executeAutoRefreshRosterTask_ = () => {
    rosterCalls++;
    return { issueCount: 0 };
  };
  backend.executeAutoRefreshFinalizeTask_ = () => ({ ok: true, status: "completed" });

  const result = backend.runWithExecutionDeadline_(
    "test-auto-refresh-worker",
    backend.AUTO_REFRESH_JOB_EXECUTION_BUDGET_MS,
    () => backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() }),
    { cleanupReserveMs: backend.APP_SCRIPT_EXECUTION_CLEANUP_RESERVE_MS, recoveryScope: "autoRefresh" },
  );
  const current = backend.readAutoRefreshQueueCurrent_();
  const marker = backend.readRuntimeRecoveryMarker_();

  assert.equal(result.status, "completed");
  assert.equal(cwlCalls, 1);
  assert.equal(rosterCalls, 1);
  assert.equal(current.cwlCoordinatorSidePhaseTerminal, true);
  assert.equal(backend.readAutoRefreshTask_(runId, tasks[1].taskId).status, "completed");
  assert.ok(marker.scopes["cwl-refresh:unbound"]);
});

test("recovery reconstructs CWL terminality when interruption splits task and current checkpoints", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { runId, tasks } = setupSyntheticQueueRun(backend, [
    { type: "cwlCoordinator" },
    { type: "roster", rosterId: "main" },
  ]);
  let cwlCalls = 0;
  let rosterCalls = 0;
  backend.executeAutoRefreshCwlCoordinatorTask_ = () => {
    cwlCalls++;
    throw backend.createExecutionDeadlineError_("FIREBASE_REQUEST_TIMEOUT_SECONDS", 60000);
  };
  backend.executeAutoRefreshRosterTask_ = () => {
    rosterCalls++;
    return { issueCount: 0 };
  };
  backend.executeAutoRefreshFinalizeTask_ = () => ({ ok: true, status: "completed" });
  const originalWriteCurrent = backend.writeAutoRefreshQueueCurrent_;
  let splitInterrupted = false;
  backend.writeAutoRefreshQueueCurrent_ = (stateRaw, ...args) => {
    if (!splitInterrupted && stateRaw && stateRaw.cwlCoordinatorSidePhaseTerminal === true) {
      splitInterrupted = true;
      throw backend.createExecutionDeadlineError_("current-checkpoint-after-terminal-cwl-task", 60000);
    }
    return originalWriteCurrent(stateRaw, ...args);
  };

  assert.throws(
    () => backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() }),
    (error) => error && error.code === "EXECUTION_DEADLINE",
  );
  assert.equal(backend.readAutoRefreshTask_(runId, tasks[0].taskId).sidePhaseTerminal, true);
  assert.equal(backend.readAutoRefreshQueueCurrent_().cwlCoordinatorSidePhaseTerminal, false);

  const recovered = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });
  const current = backend.readAutoRefreshQueueCurrent_();

  assert.equal(recovered.status, "completed");
  assert.equal(cwlCalls, 1);
  assert.equal(rosterCalls, 1);
  assert.equal(current.cwlCoordinatorSidePhaseTerminal, true);
  assert.equal(backend.readAutoRefreshTask_(runId, tasks[1].taskId).status, "completed");
});

test("rollout hydrates CWL terminality after an older worker already advanced the queue index", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { runId, tasks, current: seededCurrent } = setupSyntheticQueueRun(backend, [
    { type: "cwlCoordinator" },
    { type: "roster", rosterId: "main" },
  ]);
  const terminalTask = backend.readAutoRefreshTask_(runId, tasks[0].taskId);
  terminalTask.status = "completed";
  terminalTask.completedAt = new Date().toISOString();
  terminalTask.sidePhaseTerminal = true;
  terminalTask.summary = "side-phase-failed";
  backend.writeAutoRefreshTask_(runId, terminalTask);
  seededCurrent.currentTaskIndex = 1;
  seededCurrent.processedTasks = 1;
  backend.writeAutoRefreshQueueCurrent_(seededCurrent, false);
  let cwlCalls = 0;
  let rosterCalls = 0;
  backend.executeAutoRefreshCwlCoordinatorTask_ = () => { cwlCalls++; return {}; };
  backend.executeAutoRefreshRosterTask_ = () => { rosterCalls++; return { issueCount: 0 }; };
  backend.executeAutoRefreshFinalizeTask_ = () => ({ ok: true, status: "completed" });

  const result = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });
  const current = backend.readAutoRefreshQueueCurrent_();

  assert.equal(result.status, "completed");
  assert.equal(cwlCalls, 0);
  assert.equal(rosterCalls, 1);
  assert.equal(current.cwlCoordinatorSidePhaseTerminal, true);
});

test("terminal final CWL side deadline does not rerun in front of canonical finalization", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { current: seededCurrent } = setupSyntheticQueueRun(backend, [
    { type: "cwlFinalCoordinator" },
    { type: "finalize" },
  ]);
  seededCurrent.cwlFinalCoordinatorCapture = { ok: true, status: "captured", aggregateOk: true };
  backend.writeAutoRefreshQueueCurrent_(seededCurrent, false);
  let finalCwlCalls = 0;
  let finalizeCalls = 0;
  backend.executeAutoRefreshFinalCwlCoordinatorTask_ = () => {
    finalCwlCalls++;
    throw backend.createExecutionDeadlineError_("FIREBASE_REQUEST_TIMEOUT_SECONDS", 60000);
  };
  backend.executeAutoRefreshFinalizeTask_ = () => {
    finalizeCalls++;
    return { ok: true, status: "completed" };
  };

  const result = backend.runWithExecutionDeadline_(
    "test-auto-refresh-worker",
    backend.AUTO_REFRESH_JOB_EXECUTION_BUDGET_MS,
    () => backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() }),
    { cleanupReserveMs: backend.APP_SCRIPT_EXECUTION_CLEANUP_RESERVE_MS, recoveryScope: "autoRefresh" },
  );
  const current = backend.readAutoRefreshQueueCurrent_();
  const suppressedCapture = backend.ensureAutoRefreshFinalCwlCoordinatorCapture_(current, null, Date.now());

  assert.equal(result.status, "completed");
  assert.equal(finalCwlCalls, 1);
  assert.equal(finalizeCalls, 1);
  assert.equal(current.cwlFinalCoordinatorSidePhaseTerminal, true);
  assert.equal(suppressedCapture.status, "deferred");
  assert.equal(suppressedCapture.aggregateOk, false);
});

test("CWL preflight cannot mark canonical work running after consuming its reserve", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { runId, tasks } = setupSyntheticQueueRun(backend, [{ type: "roster", rosterId: "main" }]);
  let rosterCalls = 0;
  backend.runAutoRefreshCwlCoordinatorPreflightBeforeRoster_ = () => ({ captured: true, result: {} });
  backend.runAutoRefreshFinalCwlCoordinatorPreflightBeforeFinalize_ = () => null;
  backend.executeAutoRefreshRosterTask_ = () => { rosterCalls++; return { issueCount: 0 }; };

  const result = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() - 170000 });

  assert.equal(result.reason, "afterCwlPreflightBudget");
  assert.equal(rosterCalls, 0);
  assert.equal(backend.readAutoRefreshTask_(runId, tasks[0].taskId).status, "pending");
});

test("CWL side task does not start without its independent checkpoint reserve", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { runId, tasks } = setupSyntheticQueueRun(backend, [{ type: "cwlCoordinator" }]);
  disableQueueCwlPreflights(backend);
  let calls = 0;
  backend.executeAutoRefreshCwlCoordinatorTask_ = () => { calls++; return {}; };

  const elapsedMs = 270000 - 180000 + 1000;
  const result = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() - elapsedMs });

  assert.equal(calls, 0);
  assert.equal(result.reason, "beforeCwlSideTaskBudget");
  assert.equal(backend.readAutoRefreshTask_(runId, tasks[0].taskId).status, "pending");
  assert.equal(backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshWorkerTick").length, 2);
});

test("worker deadline escape installs continuation and watchdog without failing the run", () => {
  const backend = loadBackend();
  backend.__properties.set("AUTO_REFRESH_ENABLED", "1");
  backend.continueAutoRefreshQueueWorker_ = () => {
    const err = new Error("execution budget exhausted");
    err.code = "EXECUTION_DEADLINE";
    err.autoRefreshDefer = true;
    err.reason = "executionDeadline";
    throw err;
  };
  backend.failCurrentAutoRefreshJobAfterError_ = () => assert.fail("deadline recovery must not fail canonical work");
  backend.maybeRepairCloudflareActiveRosterMirrorAfterAutoRefreshTick_ = () => null;

  const result = backend.autoRefreshWorkerTickInternal_();
  const workerTriggers = backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshWorkerTick");

  assert.equal(result.status, "inProgress");
  assert.equal(result.reason, "executionDeadline");
  assert.equal(workerTriggers.length, 2);
  assert.notEqual(backend.__properties.get("AUTO_REFRESH_JOB_TRIGGER_ID"), backend.__properties.get("AUTO_REFRESH_JOB_WATCHDOG_TRIGGER_ID"));
});

test("coordinator deadline escape installs continuation and watchdog without failing the run", () => {
  const backend = loadBackend();
  backend.__properties.set("AUTO_REFRESH_ENABLED", "1");
  backend.startAutoRefreshQueueCoordinator_ = () => {
    const err = new Error("execution budget exhausted");
    err.code = "EXECUTION_DEADLINE";
    err.autoRefreshDefer = true;
    err.reason = "executionDeadline";
    throw err;
  };
  backend.failCurrentAutoRefreshJobAfterError_ = () => assert.fail("deadline recovery must not fail canonical work");
  backend.maybeRepairCloudflareActiveRosterMirrorAfterAutoRefreshTick_ = () => null;

  const result = backend.autoRefreshActiveRosterTickInternal_();
  const workerTriggers = backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshWorkerTick");

  assert.equal(result.status, "inProgress");
  assert.equal(result.reason, "executionDeadline");
  assert.equal(workerTriggers.length, 2);
  assert.notEqual(backend.__properties.get("AUTO_REFRESH_JOB_TRIGGER_ID"), backend.__properties.get("AUTO_REFRESH_JOB_WATCHDOG_TRIGGER_ID"));
});

test("deadline before queue creation retains a fresh-start intent and the worker creates the queue", () => {
  const backend = installMemoryFirebase(loadBackend());
  backend.__properties.set("AUTO_REFRESH_ENABLED", "1");
  installPublishedActiveVersion(backend, buildRosterData());
  const originalRead = backend.readAutoRefreshCoordinatorSourceSnapshot_;
  backend.readAutoRefreshCoordinatorSourceSnapshot_ = () => {
    const err = new Error("source read deadline");
    err.code = "EXECUTION_DEADLINE";
    throw err;
  };

  const first = backend.autoRefreshActiveRosterTickInternal_();
  const pending = backend.readAutoRefreshFreshRetryPending_();
  assert.equal(first.reason, "executionDeadline");
  assert.equal(backend.readAutoRefreshQueueCurrent_(), null);
  assert.equal(pending.attempt, 1);
  assert.ok(pending.attemptId);
  assert.ok(pending.notBeforeMs > Date.now());

  backend.readAutoRefreshCoordinatorSourceSnapshot_ = originalRead;
  backend.markAutoRefreshFreshRetryPending_("retryDue", Date.now() - 1, {
    preserveAttempt: true, expectedAttemptId: pending.attemptId, failureRetry: true,
    attempt: pending.attempt, phase: "retry",
  });
  const second = backend.autoRefreshWorkerTickInternal_();
  assert.equal(second.inProgress, true);
  assert.ok(backend.readAutoRefreshQueueCurrent_()?.runId);
  assert.equal(backend.readAutoRefreshFreshRetryPending_(), null);
});

test("hard stop before queue creation leaves an intent and watchdog for a later worker", () => {
  const backend = installMemoryFirebase(loadBackend());
  backend.__properties.set("AUTO_REFRESH_ENABLED", "1");
  installPublishedActiveVersion(backend, buildRosterData());
  const originalRead = backend.readAutoRefreshCoordinatorSourceSnapshot_;
  backend.readAutoRefreshCoordinatorSourceSnapshot_ = () => { throw new Error("abrupt stop before queue"); };
  assert.throws(() => backend.startAutoRefreshQueueCoordinator_({ startedAt: new Date().toISOString() }), /abrupt stop/);
  assert.equal(backend.readAutoRefreshQueueCurrent_(), null);
  assert.ok(backend.readAutoRefreshFreshRetryPending_()?.attemptId);
  assert.ok(backend.__properties.get("AUTO_REFRESH_JOB_WATCHDOG_TRIGGER_ID"));

  backend.readAutoRefreshCoordinatorSourceSnapshot_ = originalRead;
  const recovered = backend.autoRefreshWorkerTickInternal_();
  assert.equal(recovered.inProgress, true);
  assert.ok(backend.readAutoRefreshQueueCurrent_()?.runId);
});

test("temporary version-read failure never expands into a full source snapshot", () => {
  const backend = loadBackend();
  backend.readPublishedActiveVersionId_ = () => "version-1";
  backend.firebaseRequestJson_ = () => ({ rosterIds: ["main"] });
  backend.readActiveVersionRosterShards_ = () => {
    const err = new Error("Firebase batch failed");
    err.code = "FIREBASE_BATCH_DEFERRED";
    throw err;
  };
  let fullReads = 0;
  backend.readActiveRosterSnapshot_ = () => { fullReads++; throw new Error("full fallback must not run"); };
  assert.throws(() => backend.readAutoRefreshCoordinatorSourceSnapshot_(), /Firebase batch failed/);
  assert.equal(fullReads, 0);
});

test("Firebase bandwidth exhaustion pauses a fresh start without discarding its intent", () => {
  const backend = loadBackend();
  backend.__properties.set("AUTO_REFRESH_ENABLED", "1");
  backend.markAutoRefreshFreshRetryPending_("due", 0, { phase: "retry" });
  backend.readAutoRefreshQueueCurrent_ = () => null;
  let starts = 0;
  backend.startAutoRefreshQueueCoordinator_ = () => { starts++; throw new Error("Firebase Realtime Database request failed (403): Bandwidth quota exceeded"); };

  const first = backend.autoRefreshWorkerTickInternal_();
  const second = backend.autoRefreshWorkerTickInternal_();

  assert.equal(first.reason, "firebaseBandwidthQuota");
  assert.equal(second.reason, "firebaseBandwidthCooldown");
  assert.equal(starts, 1);
  assert.ok(backend.readAutoRefreshFreshRetryPending_()?.attemptId);
  assert.ok(backend.getAutoRefreshBandwidthCooldownUntilMs_() > Date.now());
});

test("deferred finalization leaves the task pending with one normal continuation", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { runId, tasks } = setupSyntheticQueueRun(backend, [
    { type: "cwlFinalCoordinator", status: "completed", completedAt: "2026-05-25T00:00:00.000Z" },
    { type: "finalize" },
  ], { currentTaskIndex: 1, processedTasks: 1, status: "finalizing" });
  disableQueueCwlPreflights(backend);
  backend.executeAutoRefreshFinalizeTask_ = () => ({ deferred: true, reason: "beforeFinalize" });

  const result = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });
  const workerTriggers = backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshWorkerTick");
  const workerRequests = backend.__triggerRequests.filter((request) => request.handler === "autoRefreshWorkerTick");

  assert.equal(result.reason, "beforeFinalize");
  assert.equal(backend.readAutoRefreshTask_(runId, tasks[1].taskId).status, "pending");
  assert.ok(workerRequests[0].delayMs >= 959000 && workerRequests[0].delayMs <= 960000);
  assert.ok(workerRequests[1].delayMs >= 59500 && workerRequests[1].delayMs <= 60000);
  assert.equal(workerTriggers.length, 2);
  assert.equal(workerTriggers.some((trigger) => trigger.requestedDelayMs >= 59500 && trigger.requestedDelayMs <= 60000), true);
  assert.equal(workerTriggers.some((trigger) => trigger.requestedDelayMs >= 959000 && trigger.requestedDelayMs <= 960000), true);
});

const stageCompletedRosterOutputs = (backend, runId, dataRaw, rosterIdsRaw = ["main"]) => {
  const data = backend.validateRosterData_(dataRaw || buildRosterData());
  const rosterIds = Array.isArray(rosterIdsRaw) ? rosterIdsRaw : ["main"];
  for (const rosterId of rosterIds) {
    const roster = data.rosters.find((entry) => entry.id === rosterId);
    if (!roster) continue;
    backend.firebaseRequestJson_("activeVersions/" + runId + "/rosters/" + rosterId, "PUT", backend.encodeFirebaseObjectKeysRecursive_(roster));
    backend.writeAutoRefreshRunShard_(runId, "rosterWrites/" + rosterId, { rosterId, versionId: runId, playerTags: (roster.main || []).map((player) => backend.normalizeTag_(player.tag)).filter(Boolean) }, "PUT");
    backend.writeAutoRefreshRunShard_(runId, "warResults/" + rosterId, { rosterId, rosterShardWritten: true, issues: [] }, "PUT");
    backend.writeAutoRefreshRunShard_(runId, "metricResults/" + rosterId, { metricResultMode: "activeVersionPatches", metricsStaged: true, tags: [] }, "PUT");
  }
};

test("scheduleAutoRefreshJobResume keeps exactly one resume trigger", () => {
  const backend = loadBackend();

  backend.scheduleAutoRefreshJobResume_();
  backend.scheduleAutoRefreshJobResume_();

  const resumeTriggers = backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshWorkerTick");
  assert.equal(resumeTriggers.length, 1);
  assert.equal(backend.__properties.get("AUTO_REFRESH_JOB_TRIGGER_ID"), resumeTriggers[0].getUniqueId());
});

test("scheduleAutoRefreshJobResume replaces an overdue continuation", () => {
  const backend = loadBackend();
  const original = backend.scheduleAutoRefreshJobResume_();
  const originalId = original.triggerId;
  backend.__properties.set(
    "AUTO_REFRESH_JOB_TRIGGER_AT",
    String(Date.now() - backend.AUTO_REFRESH_JOB_CONTINUATION_STALE_GRACE_MS - 1),
  );

  const replacement = backend.scheduleAutoRefreshJobResume_();
  const resumeTriggers = backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshWorkerTick");

  assert.equal(replacement.reused, false);
  assert.notEqual(replacement.triggerId, originalId);
  assert.equal(resumeTriggers.length, 1);
  assert.equal(resumeTriggers[0].getUniqueId(), replacement.triggerId);
});

test("repairAutoRefreshScheduler recreates stale triggers and preserves a running queue", () => {
  const backend = installMemoryFirebase(loadBackend());
  backend.__properties.set("AUTO_REFRESH_ENABLED", "1");
  const staleAuto = backend.ScriptApp.newTrigger("autoRefreshActiveRosterTick").timeBased().everyHours(2).create();
  const staleResume = backend.ScriptApp.newTrigger("autoRefreshWorkerTick").timeBased().after(60000).create();
  backend.__properties.set("AUTO_REFRESH_TRIGGER_ID", staleAuto.getUniqueId());
  backend.__properties.set("AUTO_REFRESH_JOB_TRIGGER_ID", staleResume.getUniqueId());
  const { runId, current } = setupQueueRun(backend, buildRosterData(), {
    rosterIds: ["main"],
    currentTaskIndex: 1,
    processedTasks: 1,
    processedRosters: 0,
  });
  current.status = "running";
  backend.writeAutoRefreshQueueCurrent_(current, false);

  const result = backend.runAdminApiMethod_("repairAutoRefreshScheduler", [
    { reason: "test-current-deployment" },
    "secret",
  ]);

  assert.equal(result.ok, true);
  assert.equal(result.status, "repaired");
  assert.equal(result.auth, "discord-bot");
  assert.equal(result.currentRunId, runId);
  assert.equal(result.currentStatus, "running");
  assert.equal(result.removedAutoRefreshTriggers, 1);
  assert.equal(result.removedResumeTriggers, 0);
  const autoTriggers = backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshActiveRosterTick");
  const livenessTriggers = backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshLivenessTick");
  const resumeTriggers = backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshWorkerTick");
  assert.equal(autoTriggers.length, 1);
  assert.equal(livenessTriggers.length, 1);
  assert.equal(result.livenessTriggerId, livenessTriggers[0].getUniqueId());
  assert.equal(resumeTriggers.length, 1);
  assert.equal(backend.__properties.get("AUTO_REFRESH_TRIGGER_ID"), autoTriggers[0].getUniqueId());
  assert.equal(backend.__properties.get("AUTO_REFRESH_JOB_TRIGGER_ID"), resumeTriggers[0].getUniqueId());
  assert.notEqual(backend.readAutoRefreshQueueCurrent_(), null);
});

test("repairAutoRefreshScheduler rejects invalid credentials", () => {
  const backend = installMemoryFirebase(loadBackend());
  backend.__properties.set("AUTO_REFRESH_ENABLED", "1");

  assert.throws(
    () => backend.runAdminApiMethod_("repairAutoRefreshScheduler", [{ reason: "test" }, "wrong"]),
    /Authentication failed/,
  );
});

test("permanent watchdog upgrades an older trigger generation to the hourly freshness watchdog", () => {
  const backend = loadBackend();
  const oldTrigger = backend.ScriptApp.newTrigger("permanentSchedulerWatchdogTick").timeBased().everyHours(6).create();
  backend.__properties.set("PERMANENT_SCHEDULER_WATCHDOG_TRIGGER_ID", oldTrigger.getUniqueId());
  backend.__properties.set("PERMANENT_SCHEDULER_WATCHDOG_VERSION", "legacy-six-hour-v1");

  const result = backend.ensurePermanentSchedulerWatchdogTrigger_();
  const watchdogs = backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "permanentSchedulerWatchdogTick");

  assert.equal(result.upgraded, true);
  assert.equal(result.triggerId === oldTrigger.getUniqueId(), false);
  assert.equal(watchdogs.length, 1);
  assert.equal(backend.__properties.get("PERMANENT_SCHEDULER_WATCHDOG_VERSION"), "hourly-freshness-v2");
});

test("authorization diagnostics are authenticated and manual bootstrap requires FULL scopes before trigger repair", () => {
  const backend = loadBackend();
  backend.__properties.set("ADMIN_PW", "secret");
  backend.ScriptApp.AuthMode = { FULL: "FULL" };
  backend.ScriptApp.AuthorizationStatus = { REQUIRED: "REQUIRED", NOT_REQUIRED: "NOT_REQUIRED" };
  const regularWarFinalizationAt = "2026-07-21T21:30:00.000Z";
  backend.__properties.set("REGULAR_WAR_FINALIZATION_TRIGGER_AT", regularWarFinalizationAt);
  let authorizationStatus = backend.ScriptApp.AuthorizationStatus.REQUIRED;
  let requiredMode = "";
  backend.ScriptApp.getAuthorizationInfo = (mode) => {
    assert.equal(mode, backend.ScriptApp.AuthMode.FULL);
    return { getAuthorizationStatus: () => authorizationStatus };
  };
  backend.ScriptApp.requireAllScopes = (mode) => {
    requiredMode = mode;
    throw new Error("Authorization required");
  };

  const getProjectTriggers = backend.ScriptApp.getProjectTriggers;
  backend.ScriptApp.getProjectTriggers = () => { throw new Error("Authorization required"); };
  const missing = backend.runAdminApiMethod_("getProductionTriggerAuthorizationDiagnostics", ["secret"]);
  assert.equal(missing.authorization.mode, "FULL");
  assert.equal(missing.authorization.status, "REQUIRED");
  assert.equal(missing.authorization.authorized, false);
  assert.equal(missing.triggerRead.available, false);
  assert.match(missing.triggerRead.error, /Authorization required/);
  assert.equal(missing.triggers.regularWarFinalization.handler, "regularWarFinalizationTick");
  assert.equal(missing.triggers.regularWarFinalization.configuredAt, regularWarFinalizationAt);
  assert.equal(missing.triggers.regularWarFinalization.configuredAtMs, Date.parse(regularWarFinalizationAt));
  assert.equal(missing.triggers.cloudflare.unavailable, true);
  assert.equal(JSON.stringify(missing).toLowerCase().includes("authorizationurl"), false);
  backend.ScriptApp.getProjectTriggers = getProjectTriggers;
  assert.throws(
    () => backend.runAdminApiMethod_("getProductionTriggerAuthorizationDiagnostics", ["wrong"]),
    /Authentication failed/,
  );
  assert.throws(
    () => backend.runAdminApiMethod_("authorizeAndRepairProductionTriggers", []),
    /Unsupported admin method/,
  );

  const repaired = [];
  backend.ensurePermanentSchedulerWatchdogTrigger_ = () => { repaired.push("permanent"); return { scheduled: true }; };
  backend.repairAutoRefreshSchedulingFromPermanentWatchdog_ = () => { repaired.push("auto"); return { ok: true }; };
  backend.reconcileRegularWarFinalizationTriggerState_ = () => { repaired.push("regular-war"); return { enabled: true, hasTrigger: true }; };
  backend.reconcileDonationRefreshTriggerState_ = () => { repaired.push("donation"); return { enabled: true, hasTrigger: true }; };
  backend.repairCwlSeasonEventRecoverySchedulingFromPermanentWatchdog_ = () => { repaired.push("cwl"); return { ok: true, pending: false }; };
  backend.repairCloudflarePublishSchedulingFromPermanentWatchdog_ = () => { repaired.push("cloudflare"); return { ok: true, pending: false }; };
  backend.getCloudflareDynamicTriggerDiagnostics_ = () => ({ continuation: { health: "missing" }, recovery: { health: "missing" } });

  assert.throws(
    () => backend.authorizeAndRepairProductionTriggers(),
    /Authorization required/,
  );
  assert.equal(requiredMode, backend.ScriptApp.AuthMode.FULL);
  assert.deepEqual(repaired, []);

  backend.ScriptApp.requireAllScopes = (mode) => {
    requiredMode = mode;
    authorizationStatus = backend.ScriptApp.AuthorizationStatus.NOT_REQUIRED;
  };
  const result = backend.authorizeAndRepairProductionTriggers();
  assert.equal(requiredMode, backend.ScriptApp.AuthMode.FULL);
  assert.deepEqual(repaired, ["permanent", "auto", "regular-war", "donation", "cwl", "cloudflare"]);
  assert.equal(result.diagnostics.authorization.authorized, true);
});

test("permanent watchdog performs local trigger repair with zero remote calls during UrlFetch cooldown", () => {
  const backend = installMemoryFirebase(loadBackend());
  const cooldownUntil = Date.now() + 60 * 60 * 1000;
  backend.__properties.set("RUNTIME_URLFETCH_QUOTA_COOLDOWN_UNTIL", String(cooldownUntil));
  backend.__properties.set("AUTO_REFRESH_ENABLED", "1");
  backend.__properties.set("DONATION_REFRESH_ENABLED", "1");
  backend.__properties.set("REGULAR_WAR_FINALIZATION_TRIGGER_AT", new Date(Date.now() + 10 * 60 * 1000).toISOString());
  backend.__properties.set("CLOUDFLARE_PUBLICATION_MODE", "queued-v2");
  backend.__properties.set("CLOUDFLARE_PUBLIC_DATA_ENABLED", "true");
  backend.__properties.set("CLOUDFLARE_PUBLISH_SCHEDULER_REPAIR", JSON.stringify({ pending: true, activeVersionId: "version-pending", nextAttemptAt: "" }));
  backend.markRuntimeRecoveryNeeded_("cwl-refresh:event-1", "test-cooldown", { eventId: "event-1" });

  const oldContinuation = backend.ScriptApp.newTrigger("cloudflarePublishWorkerTick").timeBased().after(1000).create();
  const oldRecovery = backend.ScriptApp.newTrigger("cloudflarePublishWorkerRecoveryTick").timeBased().after(1000).create();
  backend.__properties.set("CLOUDFLARE_PUBLISH_QUEUE_TRIGGER_ID", oldContinuation.getUniqueId());
  backend.__properties.set("CLOUDFLARE_PUBLISH_QUEUE_TRIGGER_AT", String(Date.now() - backend.CLOUDFLARE_PUBLISH_QUEUE_CONTINUATION_MAX_OVERDUE_MS - 1));
  backend.__properties.set("CLOUDFLARE_PUBLISH_QUEUE_RECOVERY_TRIGGER_ID", oldRecovery.getUniqueId());
  backend.__properties.set("CLOUDFLARE_PUBLISH_QUEUE_RECOVERY_TRIGGER_AT", String(Date.now() - backend.CLOUDFLARE_PUBLISH_QUEUE_RECOVERY_MAX_OVERDUE_MS - 1));

  let remoteCalls = 0;
  backend.firebaseRequestJson_ = () => { remoteCalls++; throw new Error("watchdog cooldown must not call Firebase"); };
  backend.firebaseRequestJsonWithEtag_ = () => { remoteCalls++; throw new Error("watchdog cooldown must not CAS Firebase"); };
  backend.UrlFetchApp = { fetch() { remoteCalls++; throw new Error("watchdog cooldown must not call UrlFetch"); } };

  const result = backend.permanentSchedulerWatchdogTickInternal_();

  assert.equal(result.skippedRemote, true);
  assert.equal(remoteCalls, 0);
  assert.equal(backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "permanentSchedulerWatchdogTick").length, 1);
  assert.equal(backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshActiveRosterTick").length, 1);
  assert.equal(backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "donationRefreshTick").length, 1);
  assert.equal(backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "regularWarFinalizationTick").length, 1);
  assert.equal(backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "cwlSeasonEventRecoveryTick").length, 1);
  assert.equal(backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "cloudflarePublishWorkerTick").length, 1);
  assert.equal(backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "cloudflarePublishWorkerRecoveryTick").length, 1);
  assert.ok(Number(backend.__properties.get("CLOUDFLARE_PUBLISH_QUEUE_TRIGGER_AT")) >= cooldownUntil);
  assert.equal(JSON.parse(backend.__properties.get("CLOUDFLARE_PUBLISH_SCHEDULER_REPAIR")).activeVersionId, "version-pending");
});

test("permanent watchdog schedules a fresh start when the periodic heartbeat is overdue", () => {
  const backend = installMemoryFirebase(loadBackend());
  backend.__properties.set("AUTO_REFRESH_ENABLED", "1");
  backend.__properties.set("AUTO_REFRESH_LAST_RUN_STARTED_AT", new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString());

  const result = backend.repairAutoRefreshSchedulingFromPermanentWatchdog_();
  const pending = backend.readAutoRefreshFreshRetryPending_();
  const resumes = backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshWorkerTick");

  assert.equal(result.ok, true);
  assert.equal(result.dynamic.reason, "periodicHeartbeatOverdue");
  assert.equal(result.dynamic.scheduled, true);
  assert.equal(pending.reason, "periodicHeartbeatOverdue");
  assert.equal(resumes.length, 1);
});

test("permanent watchdog leaves a recent periodic heartbeat alone", () => {
  const backend = installMemoryFirebase(loadBackend());
  backend.__properties.set("AUTO_REFRESH_ENABLED", "1");
  backend.__properties.set("AUTO_REFRESH_LAST_RUN_STARTED_AT", new Date(Date.now() - 30 * 60 * 1000).toISOString());

  const result = backend.repairAutoRefreshSchedulingFromPermanentWatchdog_();

  assert.equal(result.ok, true);
  assert.equal(result.dynamic.reason, "heartbeatFresh");
  assert.equal(backend.readAutoRefreshFreshRetryPending_(), null);
  assert.equal(backend.__triggers.some((trigger) => trigger.getHandlerFunction() === "autoRefreshWorkerTick"), false);
});

test("15-minute liveness trigger repairs a missed periodic run after checking only queue state", () => {
  const backend = loadBackend();
  backend.__properties.set("AUTO_REFRESH_ENABLED", "1");
  const previousAt = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
  backend.__properties.set("AUTO_REFRESH_LAST_PERIODIC_TICK_AT", previousAt);
  backend.__properties.set("AUTO_REFRESH_LAST_RUN_STARTED_AT", previousAt);
  backend.__properties.set("AUTO_REFRESH_LAST_RUN_FINISHED_AT", previousAt);
  backend.__properties.set("AUTO_REFRESH_LAST_RUN_STATUS", "ok");
  let queueReads = 0;
  backend.readAutoRefreshQueueCurrent_ = () => { queueReads++; return null; };
  backend.firebaseRequestJson_ = () => assert.fail("liveness must not read roster payloads");

  const trigger = backend.ensureAutoRefreshLivenessTrigger_();
  const result = backend.autoRefreshLivenessTick();
  assert.equal(trigger.scheduled, true);
  assert.equal(result.reason, "periodicHeartbeatOverdue");
  assert.equal(queueReads, 1);
  assert.equal(backend.readAutoRefreshFreshRetryPending_().phase, "reconcile");
  assert.ok(backend.__properties.get("AUTO_REFRESH_JOB_TRIGGER_ID"));
});

test("liveness resumes a slow active queue without creating a duplicate fresh intent", () => {
  const backend = loadBackend();
  backend.__properties.set("AUTO_REFRESH_ENABLED", "1");
  const oldAt = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
  backend.__properties.set("AUTO_REFRESH_LAST_PERIODIC_TICK_AT", oldAt);
  backend.readAutoRefreshQueueCurrent_ = () => ({ kind: "auto-refresh-queue", status: "running", runId: "slow-run" });

  const result = backend.autoRefreshLivenessTick();

  assert.equal(result.reason, "activeRun");
  assert.equal(backend.readAutoRefreshFreshRetryPending_(), null);
  assert.ok(backend.__properties.get("AUTO_REFRESH_JOB_TRIGGER_ID"));
});

test("a finished fresh-start intent cannot be recreated by a late failure handler", () => {
  const backend = loadBackend();
  const intent = backend.markAutoRefreshFreshRetryPending_("starting", 0, { phase: "prequeue" });
  assert.equal(backend.clearAutoRefreshFreshRetryPending_(intent.attemptId), true);

  const staleRetry = backend.scheduleAutoRefreshFailureRetry_("lateFailure", intent);

  assert.equal(staleRetry.superseded, true);
  assert.equal(backend.readAutoRefreshFreshRetryPending_(), null);
});

test("legacy pending cooldown is preserved when it gains an attempt identity", () => {
  const backend = loadBackend();
  const notBeforeMs = Date.now() + 75 * 60_000;
  backend.__properties.set("AUTO_REFRESH_JOB_PENDING_FRESH_RETRY", `legacyCooldown|2026-09-25T00:00:00.000Z|${notBeforeMs}`);

  const upgraded = backend.ensureAutoRefreshFreshIntent_("coordinatorStart");

  assert.equal(upgraded.reason, "legacyCooldown");
  assert.equal(upgraded.notBeforeMs, notBeforeMs);
  assert.ok(upgraded.attemptId);
});

test("a periodic tick that finds an active queue does not leave a duplicate fresh intent", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { runId } = setupQueueRun(backend, buildRosterData(), { rosterIds: ["main"] });

  const result = backend.startAutoRefreshQueueCoordinator_();

  assert.equal(result.reason, "existingRun");
  assert.equal(result.runId, runId);
  assert.equal(backend.readAutoRefreshFreshRetryPending_(), null);
});

test("liveness detects a started invocation with no terminal outcome after the lock lease", () => {
  const backend = installMemoryFirebase(loadBackend());
  backend.__properties.set("AUTO_REFRESH_ENABLED", "1");
  const startedAt = new Date(Date.now() - 20 * 60 * 1000).toISOString();
  backend.__properties.set("AUTO_REFRESH_LAST_PERIODIC_TICK_AT", startedAt);
  backend.__properties.set("AUTO_REFRESH_LAST_RUN_STARTED_AT", startedAt);
  backend.__properties.set("AUTO_REFRESH_LAST_RUN_FINISHED_AT", new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString());
  const result = backend.autoRefreshLivenessTick();
  assert.equal(result.reason, "unfinishedAttempt");
  assert.ok(backend.readAutoRefreshFreshRetryPending_()?.attemptId);
});

test("admin diagnostics exposes current auto-refresh queue state without roster payloads", () => {
  const backend = installMemoryFirebase(loadBackend());
  backend.__properties.set("ADMIN_PW", "secret");
  backend.__properties.set("AUTO_REFRESH_ENABLED", "1");
  backend.__properties.set("ACTIVE_ROSTER_JOB_LOCK", JSON.stringify({
    token: "lock-token",
    owner: "auto-refresh-worker",
    expiresAt: Date.now() + 30000,
  }));
  const { runId, current, tasks } = setupQueueRun(backend, buildRosterData(), {
    rosterIds: ["main"],
    currentTaskIndex: 3,
    processedTasks: 2,
    processedRosters: 1,
  });
  const finalizeTask = tasks.find((task) => task.type === "finalize");
  finalizeTask.status = "running";
  finalizeTask.startedAt = "2026-05-25T00:02:00.000Z";
  finalizeTask.summary = "finalizing";
  backend.writeAutoRefreshTask_(runId, finalizeTask);
  current.status = "finalizing";
  current.phase = "cloudflare-publish";
  current.taskSummary = { taskId: finalizeTask.taskId, type: "finalize", startedAt: finalizeTask.startedAt };
  current.cloudflarePublicDataPublish = { ok: false, status: "publishing", label: "test" };
  backend.writeAutoRefreshQueueCurrent_(current, false);

  const result = backend.runAdminApiMethod_("getAutoRefreshDiagnostics", ["secret"]);

  assert.equal(result.ok, true);
  assert.equal(result.enabled, true);
  assert.equal(result.current.runId, runId);
  assert.equal(result.current.status, "finalizing");
  assert.equal(result.current.phase, "cloudflare-publish");
  assert.equal(result.current.currentTaskIndex, finalizeTask.index);
  assert.equal(result.current.taskSummary.taskId, finalizeTask.taskId);
  assert.equal(result.current.cloudflarePublicDataPublish.status, "publishing");
  assert.equal(result.currentTask.taskId, finalizeTask.taskId);
  assert.equal(result.currentTask.status, "running");
  assert.equal(result.activeRosterJobLock.owner, "auto-refresh-worker");
  assert.equal(Object.prototype.hasOwnProperty.call(result.current, "rosterData"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(result.current, "rosters"), false);
});

test("read-only auto-refresh diagnostics accepts the bot recovery credential", () => {
  const backend = installMemoryFirebase(loadBackend());
  backend.__properties.set("ADMIN_PW", "different-admin-password");
  backend.__properties.set("AUTO_REFRESH_ENABLED", "1");

  const result = backend.runAdminApiMethod_("getAutoRefreshDiagnostics", ["secret"]);

  assert.equal(result.ok, true);
  assert.equal(result.enabled, true);
});

test("autoRefreshActiveRosterTick uses sharded queue coordinator path", () => {
  const backend = loadBackend();
  backend.__properties.set("AUTO_REFRESH_ENABLED", "true");
  let coordinatorCalls = 0;
  backend.startAutoRefreshQueueCoordinator_ = () => {
    coordinatorCalls++;
    return { ok: true, inProgress: true, processedRosters: 0, totalRosters: 2 };
  };
  backend.runRefreshAllRostersCore_ = () => {
    throw new Error("synchronous refresh-all should not be used by scheduled auto-refresh");
  };

  const result = backend.autoRefreshActiveRosterTick();

  assert.equal(result.inProgress, true);
  assert.equal(coordinatorCalls, 1);
});

test("unexpected coordinator failures receive bounded exponential fresh retries", () => {
  const backend = loadBackend();
  backend.__properties.set("AUTO_REFRESH_ENABLED", "true");
  backend.startAutoRefreshQueueCoordinator_ = () => { throw new Error("simulated pre-checkpoint failure"); };

  const first = backend.autoRefreshActiveRosterTick();
  const firstPending = backend.readAutoRefreshFreshRetryPending_();
  const second = backend.autoRefreshActiveRosterTick();
  const secondPending = backend.readAutoRefreshFreshRetryPending_();
  const third = backend.autoRefreshActiveRosterTick();
  const thirdPending = backend.readAutoRefreshFreshRetryPending_();
  const fourth = backend.autoRefreshActiveRosterTick();

  assert.equal(first.retry.scheduled, true);
  assert.equal(first.retry.delayMs, 10 * 60 * 1000);
  assert.equal(firstPending.attempt, 1);
  assert.equal(second.retry.delayMs, 20 * 60 * 1000);
  assert.equal(secondPending.attempt, 2);
  assert.equal(third.retry.delayMs, 40 * 60 * 1000);
  assert.equal(thirdPending.attempt, 3);
  assert.equal(fourth.retry.scheduled, false);
  assert.equal(fourth.retry.exhausted, true);
  assert.equal(backend.readAutoRefreshFreshRetryPending_().phase, "exhausted");
  assert.equal(fourth.retry.backstopScheduled, true);
});

test("autoRefreshActiveRosterTick schedules worker retry when overlap blocks coordinator", () => {
  const backend = loadBackend();
  backend.__properties.set("AUTO_REFRESH_ENABLED", "true");
  backend.startAutoRefreshQueueCoordinator_ = () => {
    throw backend.createActiveRosterJobLockBusyError_("auto-refresh-coordinator", 0);
  };

  const result = backend.autoRefreshActiveRosterTick();
  const resumeTriggers = backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshWorkerTick");

  assert.equal(result.skipped, true);
  assert.equal(result.reason, "overlap");
  assert.equal(resumeTriggers.length, 1);
});

test("autoRefreshActiveRosterTick leaves Cloudflare repair to the durable queue after non-queue outcome", () => {
  const backend = loadBackend();
  backend.__properties.set("AUTO_REFRESH_ENABLED", "true");
  backend.startAutoRefreshQueueCoordinator_ = () => ({
    ok: true,
    status: "skipped",
    skipped: true,
    reason: "cooldown",
  });
  let repairCalls = 0;
  backend.repairCloudflareActiveRosterMirrorIfStale_ = (options) => {
    repairCalls++;
    return { ok: true, status: "inSync", label: options.label };
  };

  const result = backend.autoRefreshActiveRosterTick();

  assert.equal(result.skipped, true);
  assert.equal(result.reason, "cooldown");
  assert.equal(repairCalls, 0);
});

test("autoRefreshActiveRosterTick does not repair Cloudflare active mirror while queue is active", () => {
  const backend = loadBackend();
  backend.__properties.set("AUTO_REFRESH_ENABLED", "true");
  backend.startAutoRefreshQueueCoordinator_ = () => ({
    ok: true,
    status: "inProgress",
    inProgress: true,
    processedRosters: 0,
    totalRosters: 2,
  });
  let repairCalls = 0;
  backend.repairCloudflareActiveRosterMirrorIfStale_ = () => {
    repairCalls++;
    return { ok: true };
  };

  const result = backend.autoRefreshActiveRosterTick();

  assert.equal(result.inProgress, true);
  assert.equal(repairCalls, 0);
});

test("recent active write cooldown schedules a catch-up at the freshness boundary", () => {
  const backend = installMemoryFirebase(loadBackend());
  const sourceData = buildRosterData();
  installPublishedActiveVersion(backend, sourceData);
  const nowMs = Date.now();
  const intervalMs = 2 * 60 * 60 * 1000;
  const retryGraceMs = 5 * 1000;
  const remainingCooldownMs = 10 * 60 * 1000;
  const lastWriteAt = new Date(nowMs - intervalMs + remainingCooldownMs).toISOString();
  backend.isRecentSuccessfulActiveWrite_ = () => true;
  backend.getLastSuccessfulActiveWriteAt_ = () => lastWriteAt;
  backend.getLastSuccessfulActiveWriteSource_ = () => "discord-sync";
  backend.getCurrentCwlSeasonEventRefreshNeed_ = () => ({ needsCwl: false });
  backend.tryReconcileRegularWarFinalizationTriggerState_ = () => null;

  const result = backend.startAutoRefreshQueueCoordinator_({
    executionStartMs: Date.now(),
    startedAt: new Date(nowMs).toISOString(),
  });
  const pending = backend.readAutoRefreshFreshRetryPending_();
  const workerTriggers = backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshWorkerTick");
  const workerRequests = backend.__triggerRequests.filter((request) => request.handler === "autoRefreshWorkerTick");
  const expectedNotBeforeMs = Date.parse(lastWriteAt) + intervalMs + retryGraceMs;

  assert.equal(result.skipped, true);
  assert.equal(result.reason, "cooldown");
  assert.equal(result.catchUpScheduling.scheduled, true);
  assert.equal(pending.reason, "recentActiveWriteCooldown");
  assert.ok(Math.abs(pending.notBeforeMs - expectedNotBeforeMs) < 10);
  assert.equal(workerTriggers.length, 1);
  assert.equal(workerRequests.length, 2);
  assert.ok(workerRequests[1].delayMs >= remainingCooldownMs + retryGraceMs - 1000);
  assert.ok(workerRequests[1].delayMs <= remainingCooldownMs + retryGraceMs + 1000);
  assert.match(backend.__properties.get("AUTO_REFRESH_LAST_RUN_SUMMARY"), /Catch-up scheduled for/);
});

test("fresh retry invoked before its cooldown boundary preserves the not-before trigger", () => {
  const backend = installMemoryFirebase(loadBackend());
  backend.__properties.set("AUTO_REFRESH_ENABLED", "true");
  const notBeforeMs = Date.now() + 10 * 60 * 1000;
  backend.markAutoRefreshFreshRetryPending_("recentActiveWriteCooldown", notBeforeMs);
  let coordinatorCalls = 0;
  backend.startAutoRefreshQueueCoordinator_ = () => {
    coordinatorCalls++;
    return { ok: true, status: "inProgress", inProgress: true };
  };

  const result = backend.autoRefreshWorkerTickInternal_();
  const pending = backend.readAutoRefreshFreshRetryPending_();
  const workerTriggers = backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshWorkerTick");
  const workerRequests = backend.__triggerRequests.filter((request) => request.handler === "autoRefreshWorkerTick");

  assert.equal(result.inProgress, true);
  assert.equal(result.reason, "freshRetryNotDue");
  assert.equal(result.retryAt, new Date(notBeforeMs).toISOString());
  assert.equal(coordinatorCalls, 0);
  assert.equal(pending.notBeforeMs, notBeforeMs);
  assert.equal(workerTriggers.length, 1);
  assert.equal(workerRequests.length, 1);
  assert.ok(workerRequests[0].delayMs >= 10 * 60 * 1000 - 1000);
});

test("cooldown CWL refresh queues season events exactly once and updates active-war hash", () => {
  const backend = installMemoryFirebase(loadBackend(), buildCurrentCwlEventDb());
  const sourceData = buildRosterData();
  sourceData.rosters = [sourceData.rosters[0]];
  sourceData.rosterOrder = ["main"];
  installPublishedActiveVersion(backend, sourceData);
  backend.isRecentSuccessfulActiveWrite_ = () => true;
  backend.getLastSuccessfulActiveWriteAt_ = () => "2026-07-04T00:00:00.000Z";
  backend.getLastSuccessfulActiveWriteSource_ = () => "manual";
  backend.tryReconcileRegularWarFinalizationTriggerState_ = () => null;
  let activeSnapshotReads = 0;
  backend.readActiveRosterSnapshot_ = () => {
    activeSnapshotReads++;
    throw new Error("cooldown CWL refresh should use active-version coordinator-light source");
  };
  let war = buildOneRoundCwlWar({ state: "inWar", stars: 2, destruction: 80 });
  installCwlFetch(backend, () => war);
  const publishLabels = [];
  backend.enqueueCloudflareSeasonEventPublication_ = (eventId, label, options) => {
    publishLabels.push({ eventId, label, options });
    return { ok: true, queued: true, eventId };
  };
  const originalFirebaseRequestJson = backend.firebaseRequestJson_;
  const getPaths = [];
  backend.firebaseRequestJson_ = (pathRaw, methodRaw, payloadRaw, queryParamsRaw) => {
    if (String(methodRaw || "GET").toUpperCase() === "GET") getPaths.push(String(pathRaw || ""));
    return originalFirebaseRequestJson(pathRaw, methodRaw, payloadRaw, queryParamsRaw);
  };

  const first = backend.startAutoRefreshQueueCoordinator_({
    executionStartMs: Date.now(),
    startedAt: "2026-07-04T00:00:00.000Z",
  });
  assert.equal(publishLabels.length, 1);
  const firstTickGetPaths = getPaths.slice();
  const firstLive = backend.readCwlSeasonEventAggregate_("cwl-active", "live");
  const firstHash = firstLive.hash;
  war = buildOneRoundCwlWar({ state: "inWar", stars: 3, destruction: 100 });
  getPaths.length = 0;
  const second = backend.startAutoRefreshQueueCoordinator_({
    executionStartMs: Date.now(),
    startedAt: "2026-07-04T02:00:00.000Z",
  });
  const secondLive = backend.readCwlSeasonEventAggregate_("cwl-active", "live");

  assert.equal(first.skipped, true);
  assert.equal(first.reason, "cooldown");
  assert.equal(first.cwlSeasonEventRefresh.ok, true);
  assert.equal(first.cwlSeasonEventRefresh.status, "active");
  assert.equal(first.cwlSeasonEventCloudflarePublish.ok, true);
  assert.equal(publishLabels.length, 2);
  assert.deepEqual(publishLabels.map((entry) => entry.label), ["cwl-lifecycle-active", "cwl-lifecycle-active"]);
  assert.equal(activeSnapshotReads, 0);
  assert.equal(firstTickGetPaths.some((path) => path.startsWith("activeVersions/source-1/playerMetrics")), false);
  assert.equal(firstLive.byTag["#PLAYER"].starsTotal, 2);
  assert.equal(second.cwlSeasonEventRefresh.status, "active");
  assert.equal(second.cwlSeasonEventCloudflarePublish.ok, true);
  assert.equal(secondLive.byTag["#PLAYER"].starsTotal, 3);
  assert.notEqual(secondLive.hash, firstHash);
});

test("cooldown CWL refresh does not publish when not needed or collection fails", () => {
  const notNeeded = installMemoryFirebase(loadBackend());
  installPublishedActiveVersion(notNeeded, buildRosterData());
  notNeeded.isRecentSuccessfulActiveWrite_ = () => true;
  notNeeded.getLastSuccessfulActiveWriteAt_ = () => "2026-07-04T00:00:00.000Z";
  notNeeded.getLastSuccessfulActiveWriteSource_ = () => "manual";
  notNeeded.tryReconcileRegularWarFinalizationTriggerState_ = () => null;
  let publishCalls = 0;
  notNeeded.publishCloudflareSeasonEventsAndDonationDataBestEffort_ = () => {
    publishCalls++;
    return { ok: true };
  };

  const notNeededResult = notNeeded.startAutoRefreshQueueCoordinator_({
    executionStartMs: Date.now(),
    startedAt: "2026-07-04T00:00:00.000Z",
  });

  assert.equal(notNeededResult.cwlSeasonEventRefresh.status, "not-needed");
  assert.equal(notNeededResult.cwlSeasonEventCloudflarePublish.reason, "cwl-refresh-not-attempted");
  assert.equal(publishCalls, 0);

  const failed = installMemoryFirebase(loadBackend(), buildCurrentCwlEventDb());
  installPublishedActiveVersion(failed, buildRosterData());
  failed.isRecentSuccessfulActiveWrite_ = () => true;
  failed.getLastSuccessfulActiveWriteAt_ = () => "2026-07-04T00:00:00.000Z";
  failed.getLastSuccessfulActiveWriteSource_ = () => "manual";
  failed.tryReconcileRegularWarFinalizationTriggerState_ = () => null;
  failed.buildCwlCoordinatorResult_ = () => {
    throw new Error("collection failed");
  };
  failed.publishCloudflareSeasonEventsAndDonationDataBestEffort_ = () => {
    publishCalls++;
    return { ok: true };
  };

  const failedResult = failed.startAutoRefreshQueueCoordinator_({
    executionStartMs: Date.now(),
    startedAt: "2026-07-04T02:00:00.000Z",
  });

  assert.equal(failedResult.cwlSeasonEventRefresh.ok, false);
  assert.match(failedResult.cwlSeasonEventRefresh.error, /collection failed/);
  assert.equal(failedResult.cwlSeasonEventCloudflarePublish.reason, "cwl-refresh-failed");
  assert.equal(publishCalls, 0);
});

test("regular-war-only cooldown defers stale CWL work to event-scoped recovery without Clash collection", () => {
  const backend = installMemoryFirebase(loadBackend(), buildCurrentCwlEventDb());
  const sourceData = buildRosterData();
  for (const roster of sourceData.rosters) roster.trackingMode = "regularWar";
  installPublishedActiveVersion(backend, sourceData);
  backend.isRecentSuccessfulActiveWrite_ = () => true;
  backend.getLastSuccessfulActiveWriteAt_ = () => "2026-07-15T00:00:00.000Z";
  backend.getLastSuccessfulActiveWriteSource_ = () => "manual";
  backend.getCurrentCwlSeasonEventRefreshNeed_ = () => ({ needsCwl: true, eventId: "cwl-active" });
  backend.tryReconcileRegularWarFinalizationTriggerState_ = () => null;
  let coordinatorCalls = 0;
  backend.buildCwlCoordinatorResult_ = () => {
    coordinatorCalls++;
    throw new Error("regular-war cooldown must not collect CWL");
  };

  const result = backend.startAutoRefreshQueueCoordinator_({
    executionStartMs: Date.now(),
    startedAt: "2026-07-15T00:15:00.000Z",
  });
  const scope = backend.buildCwlRuntimeRecoveryScope_("cwl-active");
  const marker = backend.readRuntimeRecoveryMarker_();

  assert.equal(result.skipped, true);
  assert.equal(result.cwlSeasonEventRefresh.status, "deferred");
  assert.equal(result.cwlSeasonEventRefresh.reason, "regular-war-only-run");
  assert.equal(result.cwlSeasonEventCloudflarePublish.reason, "cwl-refresh-not-attempted");
  assert.equal(coordinatorCalls, 0);
  assert.ok(marker.scopes[scope]);
  assert.equal(backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "cwlSeasonEventRecoveryTick").length, 1);
});

test("cooldown CWL queue failure remains separate from Firebase refresh success", () => {
  const backend = installMemoryFirebase(loadBackend(), buildCurrentCwlEventDb());
  const sourceData = buildRosterData();
  sourceData.rosters = [sourceData.rosters[0]];
  sourceData.rosterOrder = ["main"];
  installPublishedActiveVersion(backend, sourceData);
  backend.isRecentSuccessfulActiveWrite_ = () => true;
  backend.getLastSuccessfulActiveWriteAt_ = () => "2026-07-04T00:00:00.000Z";
  backend.getLastSuccessfulActiveWriteSource_ = () => "manual";
  backend.tryReconcileRegularWarFinalizationTriggerState_ = () => null;
  installCwlFetch(backend, buildOneRoundCwlWar({ state: "inWar", stars: 3 }));
  backend.enqueueCloudflareSeasonEventPublication_ = () => ({
    ok: false,
    error: "queue write failed",
  });

  const result = backend.startAutoRefreshQueueCoordinator_({
    executionStartMs: Date.now(),
    startedAt: "2026-07-04T00:00:00.000Z",
  });
  const live = backend.readCwlSeasonEventAggregate_("cwl-active", "live");

  assert.equal(result.ok, true);
  assert.equal(result.cwlSeasonEventRefresh.ok, true);
  assert.equal(result.cwlSeasonEventRefresh.status, "active");
  assert.equal(result.cwlSeasonEventCloudflarePublish.ok, false);
  assert.equal(result.cwlSeasonEventCloudflarePublish.error, "queue write failed");
  assert.equal(live.byTag["#PLAYER"].starsTotal, 3);
});

test("autoRefreshJobResumeTick delegates to the queue worker without pre-reading legacy job state", () => {
  const backend = loadBackend();
  backend.__properties.set("AUTO_REFRESH_ENABLED", "true");
  let workerCalls = 0;
  backend.continueAutoRefreshQueueWorker_ = () => {
    workerCalls++;
    return { ok: true, status: "skipped", skipped: true, reason: "noJob" };
  };

  const result = backend.autoRefreshJobResumeTick();

  assert.equal(result.skipped, true);
  assert.equal(result.reason, "noJob");
  assert.equal(workerCalls, 1);
});

test("autoRefreshWorkerTick leaves Cloudflare repair to the durable queue after skipped worker outcome", () => {
  const backend = loadBackend();
  backend.__properties.set("AUTO_REFRESH_ENABLED", "true");
  backend.continueAutoRefreshQueueWorker_ = () => ({
    ok: true,
    status: "skipped",
    skipped: true,
    reason: "noRun",
  });
  let repairCalls = 0;
  backend.repairCloudflareActiveRosterMirrorIfStale_ = (options) => {
    repairCalls++;
    return { ok: true, status: "repaired", label: options.label };
  };

  const result = backend.autoRefreshWorkerTick();

  assert.equal(result.skipped, true);
  assert.equal(result.reason, "noRun");
  assert.equal(repairCalls, 0);
});

test("legacy full-state auto-refresh APIs are not available", () => {
  const backend = loadBackend();

  assert.equal(typeof backend.startOrResumeAutoRefreshJob_, "undefined");
  assert.equal(typeof backend.readAutoRefreshJobState_, "undefined");
  assert.equal(typeof backend.writeAutoRefreshJobState_, "undefined");
  assert.equal(typeof backend.processAutoRefreshJobChunk_, "undefined");
  assert.equal(typeof backend.finalizeAutoRefreshJob_, "undefined");
});

test("worker clears legacy current state without restoring the full checkpoint", () => {
  const backend = installMemoryFirebase(loadBackend(), {
    internal: {
      autoRefresh: {
        current: {
          kind: "auto-refresh",
          rosterDataDraft: { huge: "legacy-payload" },
        },
      },
    },
  });
  backend.__properties.set("AUTO_REFRESH_ENABLED", "true");
  const originalFirebaseRequestJson = backend.firebaseRequestJson_;
  const rootCurrentGets = [];
  backend.firebaseRequestJson_ = (pathRaw, methodRaw = "GET", payloadRaw) => {
    const path = String(pathRaw || "").replace(/^\/+|\/+$/g, "");
    const method = String(methodRaw || "GET").toUpperCase();
    if (method === "GET" && path === "internal/autoRefresh/current") rootCurrentGets.push(path);
    return originalFirebaseRequestJson(pathRaw, methodRaw, payloadRaw);
  };

  const result = backend.autoRefreshWorkerTick();

  assert.equal(result.skipped, true);
  assert.equal(result.reason, "noRun");
  assert.equal(rootCurrentGets.length, 0);
  assert.equal(backend.firebaseRequestJson_("internal/autoRefresh/current", "GET"), null);
});

test("worker drains legacy current state then reschedules pending fresh retry", () => {
  const backend = installMemoryFirebase(loadBackend(), {
    internal: {
      autoRefresh: {
        current: {
          kind: "auto-refresh",
          rosterDataDraft: { huge: "legacy-payload" },
        },
      },
    },
  });
  backend.__properties.set("AUTO_REFRESH_ENABLED", "true");
  backend.__properties.set("AUTO_REFRESH_JOB_PENDING_FRESH_RETRY", "sourceReadTooSlow|2026-05-25T00:00:00.000Z");

  const result = backend.autoRefreshWorkerTick();
  const resumeTriggers = backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshWorkerTick");

  assert.equal(result.skipped, true);
  assert.equal(result.reason, "noRun");
  assert.equal(backend.firebaseRequestJson_("internal/autoRefresh/current", "GET"), null);
  assert.equal(resumeTriggers.length, 1);
});

test("queue coordinator stores tiny current state and sharded run data", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildRosterData());
  backend.__properties.set("AUTO_REFRESH_ENABLED", "true");
  backend.readActiveRosterSnapshot_ = () => ({ rosterData: data, text: JSON.stringify(data) });
  backend.isRecentSuccessfulActiveWrite_ = () => false;
  backend.tryReconcileRegularWarFinalizationTriggerState_ = () => null;
  backend.prefetchClanMembersSnapshotsByTag_ = () => ({
    snapshotByClanTag: {
      "#CLAN": {
        clanTag: "#CLAN",
        members: [{ tag: "#PLAYER", name: "Player", th: 16 }],
        metricsMembers: [],
      },
    },
    errorByClanTag: {},
    requestCount: 1,
    batchCount: 1,
  });

  const result = backend.startAutoRefreshQueueCoordinator_({
    executionStartMs: Date.now(),
    startedAt: "2026-05-25T00:00:00.000Z",
  });
  const current = backend.readAutoRefreshQueueCurrent_();
  const sourceMeta = backend.readAutoRefreshRunShard_(current.runId, "source/meta");
  const sourceRosters = backend.readAutoRefreshRunShard_(current.runId, "source/rosters");
  const sourceMetrics = backend.readAutoRefreshRunShard_(current.runId, "source/playerMetrics");
  const sourceSeeds = backend.readAutoRefreshRunShard_(current.runId, "source/playerSeeds");
  const sourceOwnership = backend.readAutoRefreshRunShard_(current.runId, "source/ownership");

  assert.equal(result.inProgress, true);
  assert.equal(current.kind, "auto-refresh-queue");
  assert.equal(current.taskCount, 5);
  assert.equal(current.rosterIds.length, 2);
  assert.equal(backend.readAutoRefreshTask_(current.runId, current.taskIds[0]).type, "cwlCoordinator");
  assert.equal(backend.readAutoRefreshTask_(current.runId, current.taskIds[1]).type, "roster");
  assert.equal(Object.prototype.hasOwnProperty.call(current, "rosterDataDraft"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(current, "autoRefreshSnapshot"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(current, "ownershipSnapshot"), false);
  assert.equal(sourceMeta.sourceFingerprint, current.sourceFingerprint);
  assert.ok(sourceRosters.main);
  assert.ok(sourceMetrics.byTag);
  assert.ok(sourceSeeds.byTag["#PLAYER"]);
  assert.equal(sourceOwnership.liveOwnerRosterIdByTag["#PLAYER"], "main");
  assert.equal(sourceOwnership.sourceOwnerRosterIdByTag["#PLAYER"], "main");
  const resumeTriggers = backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshWorkerTick");
  assert.equal(resumeTriggers.length, 2);
  assert.notEqual(backend.__properties.get("AUTO_REFRESH_JOB_TRIGGER_ID"), backend.__properties.get("AUTO_REFRESH_JOB_WATCHDOG_TRIGGER_ID"));
});

test("regular-war-only queue coordinator omits CWL side tasks and persists that decision", () => {
  const backend = installMemoryFirebase(loadBackend());
  const sourceData = buildRosterData();
  for (const roster of sourceData.rosters) roster.trackingMode = "regularWar";
  const data = backend.validateRosterData_(sourceData);
  backend.__properties.set("AUTO_REFRESH_ENABLED", "true");
  backend.readActiveRosterSnapshot_ = () => ({ rosterData: data, text: JSON.stringify(data) });
  backend.isRecentSuccessfulActiveWrite_ = () => false;
  backend.tryReconcileRegularWarFinalizationTriggerState_ = () => null;
  backend.prefetchClanMembersSnapshotsByTag_ = () => ({
    snapshotByClanTag: {
      "#CLAN": { clanTag: "#CLAN", members: [{ tag: "#PLAYER", name: "Player", th: 16 }], metricsMembers: [] },
      "#CLAN2": { clanTag: "#CLAN2", members: [], metricsMembers: [] },
    },
    errorByClanTag: {},
    requestCount: 2,
    batchCount: 1,
  });

  const result = backend.startAutoRefreshQueueCoordinator_({
    executionStartMs: Date.now(),
    startedAt: "2026-07-15T00:00:00.000Z",
  });
  const current = backend.readAutoRefreshQueueCurrent_();
  const sourceMeta = backend.readAutoRefreshRunShard_(current.runId, "source/meta");
  const taskTypes = Array.from(current.taskIds, (taskId) => backend.readAutoRefreshTask_(current.runId, taskId).type);

  assert.equal(result.inProgress, true);
  assert.equal(current.cwlSideWorkEnabled, false);
  assert.equal(sourceMeta.cwlSideWorkEnabled, false);
  assert.deepEqual(taskTypes, ["roster", "roster", "finalize"]);
});

test("an active CWL event enables coordinator side tasks even when every roster remains in regular-war mode", () => {
  const backend = installMemoryFirebase(loadBackend());
  const sourceData = buildRosterData();
  for (const roster of sourceData.rosters) roster.trackingMode = "regularWar";
  const data = backend.validateRosterData_(sourceData);
  backend.__properties.set("AUTO_REFRESH_ENABLED", "true");
  backend.readActiveRosterSnapshot_ = () => ({ rosterData: data, text: JSON.stringify(data) });
  backend.isRecentSuccessfulActiveWrite_ = () => false;
  backend.tryReconcileRegularWarFinalizationTriggerState_ = () => null;
  backend.getCurrentCwlSeasonEventRefreshNeed_ = () => ({ needsCwl: true, eventId: "cwl-active" });
  backend.prefetchClanMembersSnapshotsByTag_ = () => ({
    snapshotByClanTag: {
      "#CLAN": { clanTag: "#CLAN", members: [{ tag: "#PLAYER", name: "Player", th: 16 }], metricsMembers: [] },
      "#CLAN2": { clanTag: "#CLAN2", members: [], metricsMembers: [] },
    },
    errorByClanTag: {},
    requestCount: 2,
    batchCount: 1,
  });

  const result = backend.startAutoRefreshQueueCoordinator_({
    executionStartMs: Date.now(),
    startedAt: "2026-09-02T00:00:00.000Z",
  });
  const current = backend.readAutoRefreshQueueCurrent_();
  const sourceMeta = backend.readAutoRefreshRunShard_(current.runId, "source/meta");
  const taskTypes = Array.from(current.taskIds, (taskId) => backend.readAutoRefreshTask_(current.runId, taskId).type);

  assert.equal(result.inProgress, true);
  assert.equal(current.cwlSideWorkEnabled, true);
  assert.equal(sourceMeta.cwlSideWorkEnabled, true);
  assert.deepEqual(taskTypes, ["cwlCoordinator", "roster", "roster", "cwlFinalCoordinator", "finalize"]);
});

test("a regular-war roster queue reuses the persisted CWL view when event side work is enabled", () => {
  const backend = installMemoryFirebase(loadBackend());
  const sourceData = buildRosterData();
  sourceData.rosterOrder = ["main"];
  sourceData.rosters = [sourceData.rosters[0]];
  sourceData.rosters[0].connectedClanTag = "#2LUCULP";
  sourceData.rosters[0].trackingMode = "regularWar";
  const { data, runId, current } = setupQueueRun(backend, sourceData, { rosterIds: ["main"] });
  current.cwlSideWorkEnabled = true;
  backend.writeAutoRefreshQueueCurrent_(current, false);
  const view = {
    clanTag: "#2LUCULP",
    eventId: "cwl-active",
    season: "2026-09",
    aggregateByTag: {},
    contributions: [],
  };
  backend.writeAutoRefreshCwlCoordinatorResult_(runId, {
    eventId: "cwl-active",
    capturedAt: "2026-09-02T00:00:00.000Z",
    viewsByClanTag: { "#2LUCULP": view },
    requestCounts: { leagueGroup: 1, cwlWar: 0, total: 1 },
  });
  const sourceMeta = backend.readAutoRefreshRunShard_(runId, "source/meta");

  const result = backend.ensureAutoRefreshRosterCwlCoordinatorView_(
    backend.readAutoRefreshQueueCurrent_(),
    sourceMeta,
    data.rosters[0],
    "#2LUCULP",
    Date.now(),
  );

  assert.equal(result.captured, false);
  assert.equal(result.view.clanTag, "#2LUCULP");
  assert.equal(result.view.season, "2026-09");
  assert.equal(result.summary.completed, true);
});

test("queue coordinator references published source version without copying full source payloads", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildRosterData());
  backend.__properties.set("AUTO_REFRESH_ENABLED", "true");
  backend.readActiveRosterSnapshot_ = () => ({ rosterData: data, text: JSON.stringify(data), versionId: "source-1" });
  backend.isRecentSuccessfulActiveWrite_ = () => false;
  backend.tryReconcileRegularWarFinalizationTriggerState_ = () => null;
  backend.prefetchClanMembersSnapshotsByTag_ = () => ({
    snapshotByClanTag: {
      "#CLAN": {
        clanTag: "#CLAN",
        members: [{ tag: "#PLAYER", name: "Player", th: 16 }],
        metricsMembers: [],
      },
    },
    errorByClanTag: {},
    requestCount: 1,
    batchCount: 1,
  });

  const result = backend.startAutoRefreshQueueCoordinator_({
    executionStartMs: Date.now(),
    startedAt: "2026-05-25T00:00:00.000Z",
  });
  const current = backend.readAutoRefreshQueueCurrent_();
  const sourceMeta = backend.readAutoRefreshRunShard_(current.runId, "source/meta");
  const sourceRosters = backend.readAutoRefreshRunShard_(current.runId, "source/rosters");
  const sourceMetrics = backend.readAutoRefreshRunShard_(current.runId, "source/playerMetrics");
  const sourceSeeds = backend.readAutoRefreshRunShard_(current.runId, "source/playerSeeds");

  assert.equal(result.inProgress, true);
  assert.equal(current.sourceVersionId, "source-1");
  assert.equal(sourceMeta.sourceVersionId, "source-1");
  assert.equal(sourceMeta.sourceShardMode, "activeVersion");
  assert.equal(sourceRosters, null);
  assert.equal(sourceMetrics, null);
  assert.ok(sourceSeeds.byTag["#PLAYER"]);
});

test("queue coordinator reads published source version without full playerMetrics payload", () => {
  const backend = installMemoryFirebase(loadBackend());
  const sourceData = buildRosterData();
  sourceData.playerMetrics.byTag["#PLAYER"] = {
    identity: { tag: "#PLAYER", name: "Player" },
    latestSnapshot: { tag: "#PLAYER", name: "Player", trophies: 5000 },
    trophyHistoryDaily: [],
    donationCycles: [],
  };
  const data = backend.validateRosterData_(sourceData);
  const sourceManifest = backend.buildActiveVersionManifestFromValidatedData_("source-1", data, {
    source: "test",
    runId: "source-1",
    publishedAt: "2026-05-25T00:00:00.000Z",
    sourceFingerprint: "fingerprint-1",
  });
  backend.firebaseRequestJson_("activePublished/currentVersionId", "PUT", "source-1");
  backend.firebaseRequestJson_("activeVersions/source-1/manifest", "PUT", backend.encodeFirebaseObjectKeysRecursive_(sourceManifest));
  for (const roster of data.rosters) {
    backend.firebaseRequestJson_("activeVersions/source-1/rosters/" + roster.id, "PUT", backend.encodeFirebaseObjectKeysRecursive_(roster));
  }
  backend.firebaseRequestJson_("activeVersions/source-1/playerMetrics", "PUT", backend.encodeFirebaseObjectKeysRecursive_(data.playerMetrics));
  backend.__properties.set("AUTO_REFRESH_ENABLED", "true");
  backend.readActiveRosterSnapshot_ = () => {
    throw new Error("coordinator should not read the full active payload");
  };
  backend.isRecentSuccessfulActiveWrite_ = () => false;
  backend.tryReconcileRegularWarFinalizationTriggerState_ = () => null;
  backend.prefetchClanMembersSnapshotsByTag_ = () => ({
    snapshotByClanTag: {
      "#CLAN": {
        clanTag: "#CLAN",
        members: [{ tag: "#PLAYER", name: "Player", th: 16 }],
        metricsMembers: [],
      },
    },
    errorByClanTag: {},
    requestCount: 1,
    batchCount: 1,
  });

  const result = backend.startAutoRefreshQueueCoordinator_({
    executionStartMs: Date.now(),
    startedAt: "2026-05-25T00:00:00.000Z",
  });
  const current = backend.readAutoRefreshQueueCurrent_();
  const sourceMeta = backend.readAutoRefreshRunShard_(current.runId, "source/meta");
  const firstTask = backend.readAutoRefreshTask_(current.runId, current.taskIds[0]);
  const stagedMetrics = backend.decodeFirebaseObjectKeysRecursive_(
    backend.firebaseRequestJson_("activeVersions/" + current.runId + "/playerMetrics", "GET"),
  );

  assert.equal(result.inProgress, true);
  assert.equal(current.sourceVersionId, "source-1");
  assert.equal(current.sourceFingerprint, "fingerprint-1");
  assert.equal(firstTask.type, "metricCopy");
  assert.equal(sourceMeta.metricCopyKeyCount, 1);
  assert.equal(sourceMeta.sourceMetricEntryCount, 0);
  assert.equal(backend.readAutoRefreshRunShard_(current.runId, "source/playerMetrics"), null);
  assert.equal(Object.keys(stagedMetrics.byTag).length, 0);
});

test("metric copy queue task stages source metric entries in the target active version", () => {
  const backend = installMemoryFirebase(loadBackend());
  const encodedTag = backend.encodeFirebaseObjectKey_("#PLAYER");
  backend.firebaseRequestJson_("activeVersions/source-1/playerMetrics/byTag/" + encodedTag, "PUT", backend.encodeFirebaseObjectKeysRecursive_({
    identity: { tag: "#PLAYER", name: "Player", discordId: "111" },
    latestSnapshot: { tag: "#PLAYER", name: "Player", trophies: 5000 },
    trophyHistoryDaily: [],
    donationCycles: [],
  }));
  const tasks = backend.buildAutoRefreshQueueTasks_("run-1", ["main"], { metricCopyKeys: [encodedTag] });
  const current = backend.writeAutoRefreshQueueCurrent_({
    runId: "run-1",
    kind: "auto-refresh-queue",
    status: "running",
    sourceVersionId: "source-1",
    rosterIds: ["main"],
    taskIds: tasks.map((task) => task.taskId),
    taskCount: tasks.length,
  });
  backend.writeAutoRefreshQueueTasks_("run-1", tasks);

  const result = backend.executeAutoRefreshMetricCopyTask_(current, tasks[0], Date.now());
  const copiedEntry = backend.decodeFirebaseObjectKeysRecursive_(
    backend.firebaseRequestJson_("activeVersions/run-1/playerMetrics/byTag/" + encodedTag, "GET"),
  );
  const marker = backend.readAutoRefreshRunShard_("run-1", "metricCopies/" + tasks[0].taskId);
  const linkedIndexEntry = backend.firebaseRequestJson_(
    "activeVersions/run-1/indexes/linkedAccountTags/byDiscordId/111/" + encodedTag,
    "GET",
  );

  assert.equal(result.copiedCount, 1);
  assert.equal(result.missingCount, 0);
  assert.equal(copiedEntry.latestSnapshot.trophies, 5000);
  assert.equal(linkedIndexEntry, true);
  assert.equal(marker.copiedCount, 1);
});

test("metric copy reads one bounded Firebase key range per task and preserves values", () => {
  const backend = installMemoryFirebase(loadBackend());
  const encodedKeys = ["#B", "#A", "#Ü/[]", "plain.key", "normal"]
    .map((key) => backend.encodeFirebaseObjectKey_(key));
  const sourceByKey = buildMetricSourceMap(backend, encodedKeys);
  const sourcePath = "activeVersions/source-1/playerMetrics/byTag";
  backend.firebaseRequestJson_(sourcePath, "PUT", sourceByKey);
  const { tasks, current } = setupMetricCopyRun(backend, encodedKeys);
  const { rangeRequests } = installMetricRangeResponse(backend, sourceByKey);

  const result = backend.executeAutoRefreshMetricCopyTask_(current, tasks[0], Date.now());
  const destination = backend.firebaseRequestJson_("activeVersions/run-1/playerMetrics/byTag", "GET");
  const marker = backend.readAutoRefreshRunShard_("run-1", "metricCopies/" + tasks[0].taskId);

  assert.equal(rangeRequests.length, 1);
  assert.equal(rangeRequests[0].path, sourcePath);
  assert.equal(rangeRequests[0].query.orderBy, JSON.stringify("$key"));
  assert.equal(rangeRequests[0].query.startAt, JSON.stringify(tasks[0].metricKeys[0]));
  assert.equal(rangeRequests[0].query.endAt, JSON.stringify(tasks[0].metricKeys.at(-1)));
  assert.equal(result.copiedCount, encodedKeys.length);
  assert.equal(result.missingCount, 0);
  assert.deepEqual(clone(destination), clone(sourceByKey));
  assert.equal(marker.copiedCount, encodedKeys.length);
});

test("metric range query quotes and URL-encodes Firebase query parameters", () => {
  const backend = loadBackend();
  const requests = [];
  const first = backend.encodeFirebaseObjectKey_("#Ü/[]");
  backend.getFirebaseConfig_ = () => ({ dbUrl: "https://firebase.test/db" });
  backend.getFirebaseAccessToken_ = () => "token";
  backend.UrlFetchApp = {
    fetch(url) {
      requests.push(url);
      return {
        getResponseCode: () => 200,
        getContentText: () => "{}",
      };
    },
  };

  backend.firebaseRequestJson_("activeVersions/source-1/playerMetrics/byTag", "GET", undefined, {
    orderBy: JSON.stringify("$key"),
    startAt: JSON.stringify(first),
    endAt: JSON.stringify(first),
  });

  assert.equal(
    requests[0],
    "https://firebase.test/db/activeVersions/source-1/playerMetrics/byTag.json?orderBy=%22%24key%22&startAt=" +
      encodeURIComponent(JSON.stringify(first)) +
      "&endAt=" +
      encodeURIComponent(JSON.stringify(first)),
  );
});

test("metric keys sort deterministically before bounded chunking", () => {
  const backend = loadBackend();
  const rawKeys = Array.from({ length: 205 }, (_value, index) => "#METRIC" + String(index).padStart(3, "0")).reverse();
  const encodedKeys = rawKeys.map((key) => backend.encodeFirebaseObjectKey_(key));
  const tasks = backend.buildAutoRefreshQueueTasks_("run-1", ["main"], {
    metricCopyKeys: encodedKeys,
    metricCopyTaskTagLimit: 100,
  }).filter((task) => task.type === "metricCopy");
  const expectedKeys = encodedKeys.slice().sort();

  assert.deepEqual(Array.from(tasks.map((task) => task.metricKeys.length)), [100, 100, 5]);
  assert.deepEqual(Array.from(tasks.flatMap((task) => task.metricKeys)), expectedKeys);
  assert.equal(new Set(Array.from(tasks.flatMap((task) => task.metricKeys))).size, expectedKeys.length);
});

test("metric copy rejects a missing expected range key before writing a marker", () => {
  const backend = installMemoryFirebase(loadBackend());
  const encodedKeys = ["#A", "#B", "#C"].map((key) => backend.encodeFirebaseObjectKey_(key));
  const sourceByKey = buildMetricSourceMap(backend, encodedKeys);
  const { tasks, current, runId } = setupMetricCopyRun(backend, encodedKeys);
  const incomplete = Object.assign({}, sourceByKey);
  delete incomplete[encodedKeys[1]];
  installMetricRangeResponse(backend, incomplete);

  assert.throws(
    () => backend.executeAutoRefreshMetricCopyTask_(current, tasks[0], Date.now()),
    /missing source metric key/,
  );
  assert.equal(backend.readAutoRefreshRunShard_(runId, "metricCopies/" + tasks[0].taskId), null);
  assert.equal(backend.readAutoRefreshTask_(runId, tasks[0].taskId).status, "pending");
});

test("metric copy rejects an unexpected key returned inside the range", () => {
  const backend = installMemoryFirebase(loadBackend());
  const encodedKeys = ["#A", "#B"].map((key) => backend.encodeFirebaseObjectKey_(key));
  const sourceByKey = buildMetricSourceMap(backend, encodedKeys);
  const { tasks, current, runId } = setupMetricCopyRun(backend, encodedKeys);
  const unexpectedKey = backend.encodeFirebaseObjectKey_("#UNEXPECTED");
  const response = Object.assign({}, sourceByKey, buildMetricSourceMap(backend, [unexpectedKey]));
  installMetricRangeResponse(backend, response);

  assert.throws(
    () => backend.executeAutoRefreshMetricCopyTask_(current, tasks[0], Date.now()),
    /unexpected key/,
  );
  assert.equal(backend.readAutoRefreshRunShard_(runId, "metricCopies/" + tasks[0].taskId), null);
});

test("empty metric-copy chunks complete without a Firebase range read", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { tasks, current, runId } = setupMetricCopyRun(backend, []);
  const { rangeRequests } = installMetricRangeResponse(backend, {});

  const result = backend.executeAutoRefreshMetricCopyTask_(current, tasks[0], Date.now());
  const marker = backend.readAutoRefreshRunShard_(runId, "metricCopies/" + tasks[0].taskId);

  assert.equal(rangeRequests.length, 0);
  assert.equal(result.copiedCount, 0);
  assert.equal(result.missingCount, 0);
  assert.equal(marker.requestedCount, 0);
  assert.equal(marker.copiedCount, 0);
});

test("failed metric range reads leave the task resumable without completion", () => {
  const backend = installMemoryFirebase(loadBackend());
  const encodedKeys = ["#A", "#B"].map((key) => backend.encodeFirebaseObjectKey_(key));
  const { tasks, current, runId } = setupMetricCopyRun(backend, encodedKeys);
  const originalFirebaseRequestJson = backend.firebaseRequestJson_;
  backend.firebaseRequestJson_ = (pathRaw, methodRaw = "GET", payloadRaw, queryParamsRaw) => {
    if (String(methodRaw).toUpperCase() === "GET" && queryParamsRaw && queryParamsRaw.orderBy) throw new Error("range read failed");
    return originalFirebaseRequestJson(pathRaw, methodRaw, payloadRaw, queryParamsRaw);
  };

  assert.throws(
    () => backend.executeAutoRefreshMetricCopyTask_(current, tasks[0], Date.now()),
    /range read failed/,
  );
  assert.equal(backend.readAutoRefreshRunShard_(runId, "metricCopies/" + tasks[0].taskId), null);
  assert.equal(backend.readAutoRefreshTask_(runId, tasks[0].taskId).status, "pending");
});

test("metric copy remains idempotent after its completion marker exists", () => {
  const backend = installMemoryFirebase(loadBackend());
  const encodedKeys = ["#A", "#B"].map((key) => backend.encodeFirebaseObjectKey_(key));
  const sourceByKey = buildMetricSourceMap(backend, encodedKeys);
  const { tasks, current } = setupMetricCopyRun(backend, encodedKeys);
  const range = installMetricRangeResponse(backend, sourceByKey);

  const first = backend.executeAutoRefreshMetricCopyTask_(current, tasks[0], Date.now());
  backend.firebaseRequestJson_ = (pathRaw, methodRaw = "GET", payloadRaw, queryParamsRaw) => {
    if (queryParamsRaw && queryParamsRaw.orderBy) throw new Error("idempotent retry must not read range");
    return range.originalFirebaseRequestJson(pathRaw, methodRaw, payloadRaw, queryParamsRaw);
  };
  const second = backend.executeAutoRefreshMetricCopyTask_(current, tasks[0], Date.now());

  assert.equal(first.copiedCount, encodedKeys.length);
  assert.equal(second.skipped, true);
  assert.equal(second.reason, "resultExists");
  assert.equal(range.rangeRequests.length, 1);
});

test("interruption after metric read does not create a completion marker", () => {
  const backend = installMemoryFirebase(loadBackend());
  const encodedKeys = ["#A", "#B"].map((key) => backend.encodeFirebaseObjectKey_(key));
  const sourceByKey = buildMetricSourceMap(backend, encodedKeys);
  const { tasks, current, runId } = setupMetricCopyRun(backend, encodedKeys);
  installMetricRangeResponse(backend, sourceByKey);
  backend.firebaseBatchPutJson_ = () => {
    throw new Error("write interrupted");
  };

  assert.throws(
    () => backend.executeAutoRefreshMetricCopyTask_(current, tasks[0], Date.now()),
    /write interrupted/,
  );
  assert.equal(backend.readAutoRefreshRunShard_(runId, "metricCopies/" + tasks[0].taskId), null);
});

test("one thousand metric entries use ten bounded reads and preserve the old result", () => {
  const backend = installMemoryFirebase(loadBackend());
  const encodedKeys = Array.from({ length: 1000 }, (_value, index) => backend.encodeFirebaseObjectKey_("#METRIC" + String(index).padStart(4, "0")));
  const sourceByKey = buildMetricSourceMap(backend, encodedKeys);
  const sourcePath = "activeVersions/source-1/playerMetrics/byTag";
  backend.firebaseRequestJson_(sourcePath, "PUT", sourceByKey);
  const { tasks, current } = setupMetricCopyRun(backend, encodedKeys, { chunkLimit: 100 });
  const originalFirebaseRequestJson = backend.firebaseRequestJson_;
  let rangeReadCount = 0;
  backend.firebaseRequestJson_ = (pathRaw, methodRaw = "GET", payloadRaw, queryParamsRaw) => {
    const method = String(methodRaw || "GET").toUpperCase();
    if (method === "GET" && String(pathRaw || "").replace(/^\/+|\/+$/g, "") === sourcePath && queryParamsRaw && queryParamsRaw.orderBy) {
      rangeReadCount++;
      const startAt = JSON.parse(queryParamsRaw.startAt);
      const endAt = JSON.parse(queryParamsRaw.endAt);
      const response = {};
      const keys = Object.keys(sourceByKey).filter((key) => key >= startAt && key <= endAt);
      for (let i = 0; i < keys.length; i++) response[keys[i]] = sourceByKey[keys[i]];
      return response;
    }
    return originalFirebaseRequestJson(pathRaw, methodRaw, payloadRaw, queryParamsRaw);
  };

  const metricTasks = tasks.filter((task) => task.type === "metricCopy");
  for (let i = 0; i < metricTasks.length; i++) backend.executeAutoRefreshMetricCopyTask_(current, metricTasks[i], Date.now());
  const destination = originalFirebaseRequestJson(sourcePath.replace("source-1", "run-1"), "GET");

  assert.equal(metricTasks.length, 10);
  assert.equal(rangeReadCount, 10);
  assert.equal(Object.keys(destination).length, 1000);
  assert.deepEqual(clone(destination), clone(sourceByKey));
  for (let i = 0; i < metricTasks.length; i++) {
    assert.equal(backend.readAutoRefreshRunShard_("run-1", "metricCopies/" + metricTasks[i].taskId).copiedCount, 100);
  }
});

test("daily UrlFetch quota errors pause the worker without rapid retries", () => {
  const backend = loadBackend();
  backend.getFirebaseConfig_ = () => ({ dbUrl: "https://firebase.test/db" });
  backend.getFirebaseAccessToken_ = () => "token";
  backend.UrlFetchApp = {
    fetch() {
      throw new Error("Service invoked too many times for one day: urlfetch");
    },
  };
  assert.throws(
    () => backend.firebaseRequestJson_("activeVersions/source-1/playerMetrics/byTag", "GET"),
    (err) => err && err.firebaseDailyUrlFetchQuota === true && err.autoRefreshDefer === true && err.reason === "firebaseUrlFetchQuota",
  );

  const worker = installMemoryFirebase(loadBackend());
  const { runId, tasks } = setupMetricCopyRun(worker, [worker.encodeFirebaseObjectKey_("#A")]);
  worker.executeAutoRefreshMetricCopyTask_ = () => {
    const err = new Error("Service invoked too many times for one day: urlfetch");
    err.firebaseDailyUrlFetchQuota = true;
    err.autoRefreshDefer = true;
    err.reason = "firebaseUrlFetchQuota";
    throw err;
  };
  const result = worker.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });

  assert.equal(result.reason, "firebaseUrlFetchQuota");
  assert.equal(result.quotaPaused, true);
  assert.equal(worker.__triggers.length, 0);
  assert.equal(worker.readAutoRefreshQueueCurrent_().runId, runId);
  assert.equal(worker.readAutoRefreshTask_(runId, tasks[0].taskId).status, "running");

  const entryWorker = installMemoryFirebase(loadBackend());
  entryWorker.isAutoRefreshEnabled_ = () => true;
  entryWorker.readAutoRefreshQueueCurrent_ = () => {
    const err = new Error("Service invoked too many times for one day: urlfetch");
    err.firebaseDailyUrlFetchQuota = true;
    throw err;
  };
  const entryResult = entryWorker.autoRefreshWorkerTick();
  assert.equal(entryResult.reason, "firebaseUrlFetchQuota");
  assert.equal(entryResult.quotaPaused, true);
  assert.equal(entryWorker.__triggers.length, 0);
});

test("roster ownership snapshot preserves live cross-roster owners for isolated workers", () => {
  const backend = installMemoryFirebase(loadBackend());
  const sourceData = buildRosterData();
  sourceData.rosters[0].main = [{
    slot: 1,
    name: "Moved",
    discord: "moved",
    th: 15,
    tag: "#MOVED",
    notes: [],
    excludeAsSwapTarget: false,
    excludeAsSwapSource: false,
  }];
  const data = backend.validateRosterData_(sourceData);
  const runId = "run-1";
  const sourceFingerprint = backend.buildActiveRosterSourceFingerprintValidated_(data);
  const sourceOwnershipIndex = backend.buildAutoRefreshSourceOwnershipIndex_(data, {
    "#CLAN2": {
      clanTag: "#CLAN2",
      members: [{ tag: "#MOVED", name: "Moved", th: 15 }],
      metricsMembers: [],
    },
  });
  backend.writeAutoRefreshRunSourceShards_(runId, data, sourceFingerprint, { rosterIds: ["main", "second"] }, sourceOwnershipIndex);
  const sourceMeta = backend.readAutoRefreshRunShard_(runId, "source/meta");
  const sourceRoster = backend.readAutoRefreshRunShard_(runId, "source/rosters/main");
  const sourceOwnership = backend.readAutoRefreshRunShard_(runId, "source/ownership");
  const lateMainSnapshot = {
    clanTag: "#CLAN",
    members: [{ tag: "#MOVED", name: "Moved after coordinator snapshot", th: 16 }],
    metricsMembers: [],
  };

  const ownershipSnapshot = backend.buildAutoRefreshRosterOwnershipSnapshot_(
    sourceMeta,
    sourceRoster,
    "main",
    lateMainSnapshot,
    {},
    sourceOwnership,
  );
  const workingRosterData = backend.buildAutoRefreshRosterWorkingData_(sourceMeta, sourceRoster, {});
  const result = backend.applyRosterPoolSync_(
    workingRosterData,
    workingRosterData.rosters[0],
    lateMainSnapshot.members,
    "members",
    ownershipSnapshot,
    "2026-05-25T00:00:00.000Z",
  );

  assert.equal(sourceOwnership.sourceOwnerRosterIdByTag["#MOVED"], "main");
  assert.equal(sourceOwnership.liveOwnerRosterIdByTag["#MOVED"], "second");
  assert.equal(ownershipSnapshot.ownerRosterIdByTag["#MOVED"], "second");
  assert.equal(ownershipSnapshot.liveOwnerRosterIdByTag["#MOVED"], "second");
  assert.equal(result.removedCrossOwned, 1);
  assert.equal(workingRosterData.rosters[0].main.length, 0);
  assert.equal(workingRosterData.rosters[0].subs.length, 0);
  assert.equal(workingRosterData.rosters[0].missing.length, 0);
});

test("full-roster sync retains a moving player's row until the destination accepts it", () => {
  const backend = installMemoryFirebase(loadBackend());
  const source = buildRosterData();
  source.rosters[0].trackingMode = "regularWar";
  source.rosters[1].trackingMode = "regularWar";
  source.rosters[0].connectedClanTag = "#2LUCULP";
  source.rosters[1].connectedClanTag = "#9PYLQG";
  source.rosters[0].main[0].notes = ["retain this note"];
  source.rosters[0].regularWar = {
    byTag: { "#PLAYER": { current: {}, aggregate: { warsInLineup: 2 } } },
    membershipByTag: { "#PLAYER": { status: "active", firstSeenAt: "2026-05-01T00:00:00.000Z" } },
  };
  source.rosters[0].warPerformance = {
    byTag: { "#PLAYER": { regular: { warsInLineup: 2 } } },
    membershipByTag: { "#PLAYER": { status: "active", firstSeenAt: "2026-05-01T00:00:00.000Z" } },
  };
  backend.fetchClanMembersSnapshot_ = (clanTag) => ({
    clanTag,
    members: clanTag === "#9PYLQG" ? [{ tag: "#PLAYER", name: "Player", th: 16 }] : [],
    metricsMembers: [],
  });

  const afterSource = backend.syncClanRosterPoolCore_(backend.validateRosterData_(source), "main").rosterData;
  assert.deepEqual(playerTags(afterSource.rosters[0].missing), ["#PLAYER"]);
  assert.deepEqual(playerTags(afterSource.rosters[1].subs), []);

  const afterDestination = backend.syncClanRosterPoolCore_(afterSource, "second").rosterData;
  assert.deepEqual(playerTags(afterDestination.rosters[0].missing), []);
  assert.deepEqual(playerTags(afterDestination.rosters[1].subs), ["#PLAYER"]);
  assert.deepEqual(Array.from(afterDestination.rosters[1].subs[0].notes), ["retain this note"]);
  assert.equal(afterDestination.rosters[0].warPerformance.byTag["#PLAYER"].regular.warsInLineup, 2);
  assert.equal(afterDestination.rosters[0].warPerformance.membershipByTag["#PLAYER"].status, "temporaryMissing");
  assert.equal(afterDestination.rosters[0].regularWar.byTag["#PLAYER"].aggregate.warsInLineup, 2);
});

test("queued refresh restores a source player omitted by every isolated roster result", () => {
  const backend = installMemoryFirebase(loadBackend());
  const source = backend.validateRosterData_(buildRosterData());
  source.rosters[0].main[0].notes = ["retain this note"];
  const runId = "handoff-run";
  const encodedId = backend.encodeFirebaseObjectKey_("main");
  backend.writeAutoRefreshRunShard_(runId, "source/ownership", {
    sourceOwnerRosterIdByTag: { "#PLAYER": "main" },
  }, "PUT");
  backend.writeAutoRefreshRunShard_(runId, "source/rosters/main", source.rosters[0], "PUT");
  const outputRoster = clone(source.rosters[0]);
  outputRoster.main = [];
  backend.firebaseRequestJson_(`activeVersions/${runId}/rosters/${encodedId}`, "PUT", backend.encodeFirebaseObjectKeysRecursive_(outputRoster));
  backend.writeAutoRefreshRunShard_(runId, "rosterWrites/main", { rosterId: "main", playerTags: [] }, "PUT");
  const markers = { main: { rosterId: "main", playerTags: [] } };
  let writeCount = 0;
  const originalRequest = backend.firebaseRequestJson_;
  backend.firebaseRequestJson_ = (path, method, payload, options) => {
    if (method === "PUT") writeCount++;
    return originalRequest(path, method, payload, options);
  };

  const tags = backend.restoreAutoRefreshUnplacedSourcePlayers_(runId, ["main"], "", [], null, markers, "2026-05-25T00:00:00.000Z");
  const restored = backend.decodeFirebaseObjectKeysRecursive_(backend.firebaseRequestJson_(`activeVersions/${runId}/rosters/${encodedId}`, "GET"));
  assert.deepEqual(Array.from(tags), ["#PLAYER"]);
  assert.deepEqual(playerTags(restored.missing), ["#PLAYER"]);
  assert.deepEqual(Array.from(restored.missing[0].notes), ["retain this note"]);
  assert.equal(restored.warPerformance.membershipByTag["#PLAYER"].status, "temporaryMissing");
  assert.deepEqual(Array.from(markers.main.playerTags), ["#PLAYER"]);
  assert.equal(writeCount, 2);
  backend.restoreAutoRefreshUnplacedSourcePlayers_(runId, ["main"], "", markers.main.playerTags, null, markers, "2026-05-25T00:00:00.000Z");
  assert.equal(writeCount, 2);
  markers.main.playerTags = [];
  backend.restoreAutoRefreshUnplacedSourcePlayers_(runId, ["main"], "", [], null, markers, "2026-05-25T00:00:00.000Z");
  assert.deepEqual(Array.from(markers.main.playerTags), ["#PLAYER"]);
  assert.equal(writeCount, 4, "a completed roster write repairs a missing marker on retry");
});

test("queued refresh does not restore a source player whose missing grace already expired", () => {
  const backend = installMemoryFirebase(loadBackend());
  const source = buildRosterData().rosters[0];
  source.missing = source.main;
  source.main = [];
  source.warPerformance = {
    membershipByTag: {
      "#PLAYER": { status: "temporaryMissing", missingSince: "2026-04-01T00:00:00.000Z" },
    },
  };
  const runId = "expired-handoff-run";
  backend.writeAutoRefreshRunShard_(runId, "source/ownership", { sourceOwnerRosterIdByTag: { "#PLAYER": "main" } }, "PUT");
  backend.writeAutoRefreshRunShard_(runId, "source/rosters/main", source, "PUT");
  const output = clone(source);
  output.missing = [];
  backend.firebaseRequestJson_(`activeVersions/${runId}/rosters/main`, "PUT", backend.encodeFirebaseObjectKeysRecursive_(output));
  const result = backend.restoreAutoRefreshUnplacedSourcePlayers_(runId, ["main"], "", [], null, {}, "2026-05-25T00:00:00.000Z");
  const unchanged = backend.decodeFirebaseObjectKeysRecursive_(backend.firebaseRequestJson_(`activeVersions/${runId}/rosters/main`, "GET"));
  assert.deepEqual(Array.from(result), []);
  assert.deepEqual(playerTags(unchanged.missing), []);
});

test("isolated refresh workers keep CWL prep placement ahead of live clan ownership", () => {
  const backend = installMemoryFirebase(loadBackend());
  const sourceData = buildRosterData();
  sourceData.rosters[0].main = [buildRosterPlayer({ tag: "#8CCVV", name: "Planned" })];
  sourceData.rosters[0].subs = [];
  sourceData.rosters[0].cwlPreparation = {
    enabled: true,
    rosterSize: 15,
    lockStateByTag: {},
    assignedTagSet: { "#8CCVV": true },
    excludedTagSet: {},
  };
  const data = backend.validateRosterData_(sourceData);
  const runId = "run-prep-owner";
  const sourceFingerprint = backend.buildActiveRosterSourceFingerprintValidated_(data);
  const sourceOwnershipIndex = backend.buildAutoRefreshSourceOwnershipIndex_(data, {
    "#CLAN2": {
      clanTag: "#CLAN2",
      members: [{ tag: "#8CCVV", name: "Live Elsewhere", th: 16 }],
      metricsMembers: [],
    },
  });
  backend.writeAutoRefreshRunSourceShards_(runId, data, sourceFingerprint, { rosterIds: ["main", "second"] }, sourceOwnershipIndex);
  const sourceMeta = backend.readAutoRefreshRunShard_(runId, "source/meta");
  const sourceRoster = backend.readAutoRefreshRunShard_(runId, "source/rosters/main");
  const sourceOwnership = backend.readAutoRefreshRunShard_(runId, "source/ownership");
  const ownershipSnapshot = backend.buildAutoRefreshRosterOwnershipSnapshot_(
    sourceMeta,
    sourceRoster,
    "main",
    { clanTag: "#CLAN", members: [], metricsMembers: [] },
    {},
    sourceOwnership,
  );
  const workingRosterData = backend.buildAutoRefreshRosterWorkingData_(sourceMeta, sourceRoster, {});
  const result = backend.applyRosterPoolSync_(
    workingRosterData,
    workingRosterData.rosters[0],
    [],
    "members",
    ownershipSnapshot,
    "2026-05-25T00:00:00.000Z",
  );

  assert.equal(sourceOwnership.liveOwnerRosterIdByTag["#8CCVV"], "second");
  assert.equal(ownershipSnapshot.ownerRosterIdByTag["#8CCVV"], "main");
  assert.equal(result.removedCrossOwned, 0);
  assert.deepEqual(playerTags(workingRosterData.rosters[0].main), ["#8CCVV"]);
  assert.deepEqual(playerTags(workingRosterData.rosters[0].subs), []);
  assert.equal(workingRosterData.rosters[0].cwlPreparation.clanAbsentTagSet["#8CCVV"], undefined);
});

test("CWL prep validation preserves handmade sections and reconciles assignment metadata", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = buildRosterData();
  data.rosters[0].main = [buildRosterPlayer({ tag: "#8CCVV", name: "Planned Main", th: 14 })];
  data.rosters[0].subs = [buildRosterPlayer({ tag: "#2J9Q", name: "Stronger Bench", th: 17 })];
  data.rosters[0].cwlPreparation = {
    enabled: true,
    rosterSize: 5,
    lockStateByTag: {},
    assignedTagSet: { "#2J9Q": true },
    excludedTagSet: { "#8CCVV": true, "#2PPPP": true },
  };

  const first = backend.validateRosterData_(data);
  const roster = first.rosters[0];
  assert.deepEqual(playerTags(roster.main), ["#8CCVV"]);
  assert.deepEqual(playerTags(roster.subs), ["#2J9Q"]);
  assert.deepEqual(
    Object.keys(roster.cwlPreparation.assignedTagSet).sort(),
    ["#2J9Q", "#8CCVV"].sort(),
  );
  assert.equal(roster.cwlPreparation.excludedTagSet["#8CCVV"], undefined);
  assert.equal(roster.cwlPreparation.excludedTagSet["#2PPPP"], true);

  const second = backend.validateRosterData_(first);
  assert.deepEqual(second.rosters[0], roster);
});

test("CWL prep sync retains and marks unlinked locked-out players after they leave the connected clan", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildPrepOutRosterData());
  backend.fetchClanMembersSnapshot_ = (clanTag) => ({
    clanTag,
    capturedAt: "2026-05-25T00:00:00.000Z",
    members: [],
    metricsMembers: [],
  });

  const result = backend.syncClanRosterPoolCore_(data, "main");
  const roster = result.rosterData.rosters.find((entry) => entry.id === "main");

  assert.equal(result.result.cwlPreparationClanAbsent, 1);
  assert.deepEqual(playerTags(roster.main), []);
  assert.deepEqual(playerTags(roster.subs), ["#8CCVV"]);
  assert.deepEqual(playerTags(roster.missing), []);
  assert.equal(roster.cwlPreparation.lockStateByTag["#8CCVV"], "lockedOut");
  assert.equal(roster.cwlPreparation.clanAbsentTagSet["#8CCVV"], true);
});

test("CWL prep sync marks Discord-linked locked-out players the same way when absent", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildPrepOutRosterData({
    identity: {
      discordId: "123456789012345678",
      discordUsername: "departed",
      discordSource: "discord-sync",
    },
  }));
  backend.fetchClanMembersSnapshot_ = (clanTag) => ({
    clanTag,
    capturedAt: "2026-05-25T00:00:00.000Z",
    members: [],
    metricsMembers: [],
  });

  const result = backend.syncClanRosterPoolCore_(data, "main");
  const roster = result.rosterData.rosters.find((entry) => entry.id === "main");

  assert.equal(result.result.cwlPreparationClanAbsent, 1);
  assert.deepEqual(playerTags(roster.main), []);
  assert.deepEqual(playerTags(roster.subs), ["#8CCVV"]);
  assert.deepEqual(playerTags(roster.missing), []);
  assert.equal(roster.cwlPreparation.lockStateByTag["#8CCVV"], "lockedOut");
  assert.equal(roster.cwlPreparation.clanAbsentTagSet["#8CCVV"], true);
});

test("CWL prep sync marks locked-in players absent from the connected clan", () => {
  const backend = installMemoryFirebase(loadBackend());
  const source = buildPrepOutRosterData({
    lockState: "lockedIn",
  });
  source.rosters[0].main = source.rosters[0].subs;
  source.rosters[0].subs = [];
  const data = backend.validateRosterData_(source);
  backend.fetchClanMembersSnapshot_ = (clanTag) => ({
    clanTag,
    capturedAt: "2026-05-25T00:00:00.000Z",
    members: [],
    metricsMembers: [],
  });

  const result = backend.syncClanRosterPoolCore_(data, "main");
  const roster = result.rosterData.rosters.find((entry) => entry.id === "main");

  assert.equal(result.result.cwlPreparationClanAbsent, 1);
  assert.deepEqual(playerTags(roster.main), ["#8CCVV"]);
  assert.deepEqual(playerTags(roster.subs), []);
  assert.deepEqual(playerTags(roster.missing), []);
  assert.equal(roster.cwlPreparation.lockStateByTag["#8CCVV"], "lockedIn");
  assert.equal(roster.cwlPreparation.clanAbsentTagSet["#8CCVV"], true);
  assert.match(roster.cwlPreparation.clanAbsentUpdatedAt, /^\d{4}-\d{2}-\d{2}T/);
});

test("CWL prep sync clears absent marker when a player rejoins the connected clan", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = buildPrepOutRosterData({
    identity: {
      discordId: "123456789012345678",
      discordUsername: "departed",
      discordSource: "discord-sync",
    },
  });
  data.rosters[0].cwlPreparation.clanAbsentTagSet = { "#8CCVV": true };
  data.rosters[0].cwlPreparation.clanAbsentUpdatedAt = "2026-05-25T00:00:00.000Z";
  const validated = backend.validateRosterData_(data);
  backend.fetchClanMembersSnapshot_ = (clanTag) => ({
    clanTag,
    capturedAt: "2026-05-26T00:00:00.000Z",
    members: clanTag === "#2LUCULP" ? [{ tag: "#8CCVV", name: "Departed", th: 15 }] : [],
    metricsMembers: [],
  });

  const result = backend.syncClanRosterPoolCore_(validated, "main");
  const roster = result.rosterData.rosters.find((entry) => entry.id === "main");

  assert.equal(result.result.cwlPreparationClanAbsent, 0);
  assert.equal(roster.cwlPreparation.clanAbsentTagSet["#8CCVV"], undefined);
});

test("CWL prep sync automatically restores a returning missing-reserve player to subs", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = buildPrepOutRosterData();
  data.rosters[0].missing = data.rosters[0].subs;
  data.rosters[0].subs = [];
  data.rosters[0].cwlPreparation.clanAbsentTagSet = { "#8CCVV": true };
  data.rosters[0].cwlPreparation.clanAbsentUpdatedAt = "2026-05-25T00:00:00.000Z";
  const validated = backend.validateRosterData_(data);
  backend.fetchClanMembersSnapshot_ = (clanTag) => ({
    clanTag,
    capturedAt: "2026-05-26T00:00:00.000Z",
    members: clanTag === "#2LUCULP" ? [{ tag: "#8CCVV", name: "Returned", th: 16 }] : [],
    metricsMembers: [],
  });

  const result = backend.syncClanRosterPoolCore_(validated, "main");
  const roster = result.rosterData.rosters.find((entry) => entry.id === "main");

  assert.equal(result.result.restored, 1);
  assert.deepEqual(playerTags(roster.main), []);
  assert.deepEqual(playerTags(roster.subs), ["#8CCVV"]);
  assert.deepEqual(playerTags(roster.missing), []);
  assert.equal(roster.subs[0].name, "Returned");
  assert.equal(roster.cwlPreparation.lockStateByTag["#8CCVV"], "lockedOut");
  assert.equal(roster.cwlPreparation.assignedTagSet["#8CCVV"], true);
  assert.equal(roster.cwlPreparation.clanAbsentTagSet["#8CCVV"], undefined);
});

test("CWL prep sync preserves an overflowing Locked-In return for the global builder", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = buildPrepOutRosterData({ lockState: "lockedIn" });
  const activeTags = [
    "#P000", "#P002", "#P008", "#P009", "#P00P",
    "#P00Y", "#P00L", "#P00Q", "#P00G", "#P00R",
    "#P00J", "#P00C", "#P00U", "#P00V", "#P020",
  ];
  data.rosters[0].main = activeTags.map((tag, index) =>
    buildRosterPlayer({ tag, name: `Active ${index + 1}`, th: 16 }));
  data.rosters[0].missing = data.rosters[0].subs;
  data.rosters[0].subs = [];
  data.rosters[0].cwlPreparation.lockStateByTag = Object.fromEntries(
    activeTags.concat("#8CCVV").map((tag) => [tag, "lockedIn"]),
  );
  data.rosters[0].cwlPreparation.assignedTagSet = Object.fromEntries(
    activeTags.map((tag) => [tag, true]),
  );
  data.rosters[0].cwlPreparation.clanAbsentTagSet = { "#8CCVV": true };
  data.rosters[0].cwlPreparation.clanAbsentUpdatedAt = "2026-05-25T00:00:00.000Z";
  const validated = backend.validateRosterData_(data);
  const liveMembers = activeTags.map((tag, index) => ({ tag, name: `Active ${index + 1}`, th: 16 }));
  liveMembers.push({ tag: "#8CCVV", name: "Returned Locked In", th: 16 });
  backend.fetchClanMembersSnapshot_ = (clanTag) => ({
    clanTag,
    capturedAt: "2026-05-26T00:00:00.000Z",
    members: clanTag === "#2LUCULP" ? liveMembers : [],
    metricsMembers: [],
  });

  const result = backend.syncClanRosterPoolCore_(validated, "main");
  const roster = result.rosterData.rosters.find((entry) => entry.id === "main");

  assert.equal(result.result.restored, 1);
  assert.equal(roster.main.length, 15);
  assert.deepEqual(playerTags(roster.subs), ["#8CCVV"]);
  assert.deepEqual(playerTags(roster.missing), []);
  assert.equal(roster.subs[0].name, "Returned Locked In");
  assert.equal(roster.cwlPreparation.lockStateByTag["#8CCVV"], "lockedIn");
  assert.equal(roster.cwlPreparation.assignedTagSet["#8CCVV"], true);
  assert.equal(roster.cwlPreparation.clanAbsentTagSet["#8CCVV"], undefined);
});

test("CWL prep sync keeps planned placement when the player is live in another connected clan", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildPrepOutRosterData());
  backend.fetchClanMembersSnapshot_ = (clanTag) => ({
    clanTag,
    capturedAt: "2026-05-25T00:00:00.000Z",
    members: clanTag === "#9PYLQG" ? [{ tag: "#8CCVV", name: "Live Elsewhere", th: 16 }] : [],
    metricsMembers: [],
  });

  const result = backend.syncClanRosterPoolCore_(data, "main");
  const roster = result.rosterData.rosters.find((entry) => entry.id === "main");

  assert.equal(result.result.removedCrossOwned, 0);
  assert.deepEqual(playerTags(roster.main), []);
  assert.deepEqual(playerTags(roster.subs), ["#8CCVV"]);
  assert.deepEqual(playerTags(roster.missing), []);
  assert.equal(roster.cwlPreparation.clanAbsentTagSet["#8CCVV"], undefined, "player live in another connected clan is not absent");
  assert.equal(roster.cwlPreparation.assignedTagSet["#8CCVV"], true, "active planned player live in another connected clan remains assigned");
  assert.equal(roster.subs[0].name, "Live Elsewhere");
  assert.equal(roster.subs[0].th, 16);
});

test("CWL prep sync adds genuinely new live members to that clan roster as locked-out bench players", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildPrepOutRosterData());
  backend.fetchClanMembersSnapshot_ = (clanTag) => ({
    clanTag,
    capturedAt: "2026-05-25T00:00:00.000Z",
    members: clanTag === "#2LUCULP"
      ? [
        { tag: "#8CCVV", name: "Departed", th: 15 },
        { tag: "#2J9Q", name: "New Joiner", th: 16 },
      ]
      : [],
    metricsMembers: [],
  });

  const result = backend.syncClanRosterPoolCore_(data, "main");
  const roster = result.rosterData.rosters.find((entry) => entry.id === "main");

  assert.equal(result.result.added, 1);
  assert.deepEqual(playerTags(roster.main), []);
  assert.deepEqual(playerTags(roster.subs).sort(), ["#2J9Q", "#8CCVV"].sort());
  assert.equal(roster.cwlPreparation.lockStateByTag["#2J9Q"], "lockedOut");
  assert.equal(roster.cwlPreparation.assignedTagSet["#2J9Q"], true);
  assert.equal(roster.cwlPreparation.clanAbsentTagSet["#2J9Q"], undefined);
});

test("CWL prep sync does not re-add an explicitly removed player from a live snapshot", () => {
  const backend = installMemoryFirebase(loadBackend());
  const source = buildPrepOutRosterData();
  source.rosters[0].cwlPreparation.excludedTagSet = { "#2J9Q": true };
  const data = backend.validateRosterData_(source);
  backend.fetchClanMembersSnapshot_ = (clanTag) => ({
    clanTag,
    capturedAt: "2026-05-25T00:00:00.000Z",
    members: clanTag === "#2LUCULP"
      ? [
        { tag: "#8CCVV", name: "Departed", th: 15 },
        { tag: "#2J9Q", name: "Removed", th: 16 },
      ]
      : [],
    metricsMembers: [],
  });

  const result = backend.syncClanRosterPoolCore_(data, "main");
  const roster = result.rosterData.rosters.find((entry) => entry.id === "main");

  assert.equal(result.result.added, 0);
  assert.equal(playerTags(roster.main).includes("#2J9Q"), false);
  assert.equal(playerTags(roster.subs).includes("#2J9Q"), false);
  assert.equal(roster.cwlPreparation.excludedTagSet["#2J9Q"], true);
});

test("CWL prep sync leaves the roster untouched when its clan membership snapshot fails", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildPrepOutRosterData());
  const before = JSON.parse(JSON.stringify(data.rosters[0]));
  backend.fetchClanMembersSnapshot_ = (clanTag) => {
    if (clanTag === "#2LUCULP") throw new Error("temporary target clan failure");
    return {
      clanTag,
      capturedAt: "2026-05-25T00:00:00.000Z",
      members: [{ tag: "#2J9Q", name: "Unrelated", th: 16 }],
      metricsMembers: [],
    };
  };

  assert.throws(
    () => backend.syncClanRosterPoolCore_(data, "main"),
    /Unable to build shared roster ownership snapshot/,
  );
  assert.equal(JSON.stringify(data.rosters[0]), JSON.stringify(before));
});

test("CWL prep sync does not newly mark active players absent when another connected clan membership read fails", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildPrepOutRosterData());
  backend.fetchClanMembersSnapshot_ = (clanTag) => {
    if (clanTag === "#9PYLQG") throw new Error("temporary clan read failure");
    return {
      clanTag,
      capturedAt: "2026-05-25T00:00:00.000Z",
      members: [],
      metricsMembers: [],
    };
  };

  const result = backend.syncClanRosterPoolCore_(data, "main");
  const roster = result.rosterData.rosters.find((entry) => entry.id === "main");

  assert.equal(result.result.cwlPreparationClanAbsent, 0);
  assert.deepEqual(playerTags(roster.main), []);
  assert.deepEqual(playerTags(roster.subs), ["#8CCVV"]);
  assert.deepEqual(playerTags(roster.missing), []);
  assert.equal(roster.cwlPreparation.clanAbsentTagSet["#8CCVV"], undefined);
});

test("CWL prep sync preserves previously absent markers when another connected clan membership read fails", () => {
  const backend = installMemoryFirebase(loadBackend());
  const source = buildPrepOutRosterData();
  source.rosters[0].cwlPreparation.clanAbsentTagSet = { "#8CCVV": true };
  source.rosters[0].cwlPreparation.clanAbsentUpdatedAt = "2026-05-24T00:00:00.000Z";
  const data = backend.validateRosterData_(source);
  backend.fetchClanMembersSnapshot_ = (clanTag) => {
    if (clanTag === "#9PYLQG") throw new Error("temporary clan read failure");
    return {
      clanTag,
      capturedAt: "2026-05-25T00:00:00.000Z",
      members: [],
      metricsMembers: [],
    };
  };

  const result = backend.syncClanRosterPoolCore_(data, "main");
  const roster = result.rosterData.rosters.find((entry) => entry.id === "main");

  assert.equal(result.result.cwlPreparationClanAbsent, 1);
  assert.equal(roster.cwlPreparation.clanAbsentTagSet["#8CCVV"], true);
});

const buildCrossClanMissingReserveData = (order) => {
  const mainRoster = {
    id: "main",
    title: "Main Clan",
    connectedClanTag: "#2LUCULP",
    trackingMode: "cwl",
    main: [buildRosterPlayer({ tag: "#8CCVV", name: "Active Main", th: 17 })],
    subs: [],
    missing: [],
    cwlPreparation: {
      enabled: true,
      rosterSize: 15,
      lockStateByTag: {},
      assignedTagSet: { "#8CCVV": true },
      excludedTagSet: {},
      clanAbsentTagSet: {},
    },
  };
  const sideRoster = {
    id: "side",
    title: "Side Clan",
    connectedClanTag: "#9PYLQG",
    trackingMode: "cwl",
    main: [],
    subs: [],
    missing: [
      Object.assign(buildRosterPlayer({ tag: "#2UQ8U0UUR", name: "EmotionIce", th: 18 }), { notes: ["keep"] }),
      buildRosterPlayer({ tag: "#9PLPU2CQL", name: "Gone Player", th: 17 }),
    ],
    cwlPreparation: {
      enabled: true,
      rosterSize: 5,
      lockStateByTag: { "#2UQ8U0UUR": "lockedOut", "#9PLPU2CQL": "lockedOut" },
      assignedTagSet: {},
      excludedTagSet: {},
      clanAbsentTagSet: { "#2UQ8U0UUR": true, "#9PLPU2CQL": true },
      clanAbsentUpdatedAt: "2026-05-24T00:00:00.000Z",
    },
  };
  const byId = { main: mainRoster, side: sideRoster };
  return {
    schemaVersion: 1,
    pageTitle: "Test",
    rosterOrder: order.slice(),
    rosters: order.map((id) => byId[id]),
    playerMetrics: { schemaVersion: 1, updatedAt: "", byTag: {} },
  };
};

for (const order of [["main", "side"], ["side", "main"]]) {
  test(`synchronous refresh-all recovers cross-clan missing-reserve players unlocked (${order.join(" -> ")})`, () => {
    const backend = installMemoryFirebase(loadBackend());
    const data = backend.validateRosterData_(buildCrossClanMissingReserveData(order));
    backend.cocFetchAllByPathEntries_ = (entriesRaw) => {
      const entries = Array.isArray(entriesRaw) ? entriesRaw : [];
      const dataByKey = {};
      const errorByKey = {};
      for (const entry of entries) {
        const decodedPath = decodeURIComponent(entry.path);
        if (decodedPath === "/clans/#2LUCULP/members" || decodedPath === "/clans/2LUCULP/members") {
          dataByKey[entry.key] = {
            items: [
              { tag: "#8CCVV", name: "Active Main", townHallLevel: 17 },
              { tag: "#2UQ8U0UUR", name: "EmotionIce", townHallLevel: 19 },
              { tag: "#2J9QPP0", name: "Brand New", townHallLevel: 16 },
            ],
          };
        } else if (decodedPath === "/clans/#9PYLQG/members" || decodedPath === "/clans/9PYLQG/members") {
          dataByKey[entry.key] = { items: [] };
        } else if (entry.path.includes("/currentwar/leaguegroup") || entry.path.endsWith("/currentwar")) {
          errorByKey[entry.key] = Object.assign(new Error("not in war"), { statusCode: 404 });
        }
      }
      return { dataByKey, errorByKey, requestCount: entries.length, batchCount: entries.length ? 1 : 0 };
    };

    const runResult = backend.runRefreshAllRostersUnlockedCore_(data, {});
    const mainRoster = runResult.rosterData.rosters.find((entry) => entry.id === "main");
    const sideRoster = runResult.rosterData.rosters.find((entry) => entry.id === "side");

    assert.equal(runResult.issueCount, 0, JSON.stringify(runResult.issues));
    assert.deepEqual(playerTags(mainRoster.main), ["#8CCVV"]);
    assert.deepEqual(playerTags(mainRoster.subs).sort(), ["#2J9QPP0", "#2UQ8U0UUR"].sort());
    assert.deepEqual(playerTags(mainRoster.missing), []);
    const restoredPlayer = mainRoster.subs.find((player) => player.tag === "#2UQ8U0UUR");
    assert.deepEqual(Array.from(restoredPlayer.notes), ["keep"]);
    assert.equal(restoredPlayer.th, 19);
    assert.equal(mainRoster.cwlPreparation.lockStateByTag["#2UQ8U0UUR"], undefined, "returning family member must arrive unlocked");
    assert.equal(mainRoster.cwlPreparation.assignedTagSet["#2UQ8U0UUR"], true);
    assert.equal(mainRoster.cwlPreparation.clanAbsentTagSet["#2UQ8U0UUR"], undefined);
    assert.equal(mainRoster.cwlPreparation.lockStateByTag["#2J9QPP0"], "lockedOut", "genuinely new joiner stays lockedOut");
    assert.equal(mainRoster.cwlPreparation.assignedTagSet["#2J9QPP0"], true);

    assert.deepEqual(playerTags(sideRoster.main), []);
    assert.deepEqual(playerTags(sideRoster.subs), []);
    assert.deepEqual(playerTags(sideRoster.missing), ["#9PLPU2CQL"]);
    assert.equal(sideRoster.cwlPreparation.clanAbsentTagSet["#9PLPU2CQL"], true);
    assert.equal(sideRoster.cwlPreparation.lockStateByTag["#9PLPU2CQL"], "lockedOut");
    assert.equal(sideRoster.cwlPreparation.clanAbsentTagSet["#2UQ8U0UUR"], undefined);
    assert.equal(sideRoster.cwlPreparation.lockStateByTag["#2UQ8U0UUR"], undefined);
  });
}

test("isolated queue workers recover cross-clan missing-reserve players unlocked without duplicates", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildCrossClanMissingReserveData(["side", "main"]));
  const runId = "run-missing-handoff";
  const sourceFingerprint = backend.buildActiveRosterSourceFingerprintValidated_(data);
  const mainMembers = [
    { tag: "#8CCVV", name: "Active Main", th: 17 },
    { tag: "#2UQ8U0UUR", name: "EmotionIce", th: 19 },
    { tag: "#2J9QPP0", name: "Brand New", th: 16 },
  ];
  const sourceOwnershipIndex = backend.buildAutoRefreshSourceOwnershipIndex_(data, {
    "#2LUCULP": { clanTag: "#2LUCULP", members: mainMembers, metricsMembers: [] },
    "#9PYLQG": { clanTag: "#9PYLQG", members: [], metricsMembers: [] },
  });
  backend.writeAutoRefreshRunSourceShards_(runId, data, sourceFingerprint, { rosterIds: ["side", "main"] }, sourceOwnershipIndex);
  const sourceMeta = backend.readAutoRefreshRunShard_(runId, "source/meta");
  const sourceOwnership = backend.readAutoRefreshRunShard_(runId, "source/ownership");

  assert.equal(sourceOwnership.prepAssignedRosterIdByTag["#2UQ8U0UUR"], undefined, "missing-reserve players must not hold prep ownership");
  assert.equal(sourceOwnership.prepAssignedRosterIdByTag["#8CCVV"], "main");

  const sideSourceRoster = backend.readAutoRefreshRunShard_(runId, "source/rosters/side");
  const sideOwnership = backend.buildAutoRefreshRosterOwnershipSnapshot_(
    sourceMeta,
    sideSourceRoster,
    "side",
    { clanTag: "#9PYLQG", members: [], metricsMembers: [] },
    {},
    sourceOwnership,
  );
  const sideWorking = backend.buildAutoRefreshRosterWorkingData_(sourceMeta, sideSourceRoster, {});
  const sideResult = backend.applyRosterPoolSync_(
    sideWorking,
    sideWorking.rosters[0],
    [],
    "members",
    sideOwnership,
    "2026-05-25T00:00:00.000Z",
  );
  const sideFinal = backend.validateRosterData_(sideWorking).rosters[0];

  const mainSourceRoster = backend.readAutoRefreshRunShard_(runId, "source/rosters/main");
  const mainSeeds = backend.readAutoRefreshSourcePlayerSeedEntriesForTags_(runId, ["#8CCVV", "#2UQ8U0UUR", "#2J9QPP0"]);
  const mainOwnership = backend.buildAutoRefreshRosterOwnershipSnapshot_(
    sourceMeta,
    mainSourceRoster,
    "main",
    { clanTag: "#2LUCULP", members: mainMembers, metricsMembers: [] },
    mainSeeds,
    sourceOwnership,
  );
  const mainWorking = backend.buildAutoRefreshRosterWorkingData_(sourceMeta, mainSourceRoster, {});
  const mainResult = backend.applyRosterPoolSync_(
    mainWorking,
    mainWorking.rosters[0],
    mainMembers,
    "members",
    mainOwnership,
    "2026-05-25T00:00:00.000Z",
  );
  backend.lockNewCwlPreparationJoinersAsSubs_(mainWorking.rosters[0], mainResult.newJoinerTags);
  backend.reconcileCwlPreparationAssignments_(mainWorking.rosters[0]);
  const mainFinal = backend.validateRosterData_(mainWorking).rosters[0];

  assert.equal(sideResult.removedCrossOwned, 1);
  assert.deepEqual(playerTags(sideFinal.missing), ["#9PLPU2CQL"]);
  assert.equal(sideFinal.cwlPreparation.clanAbsentTagSet["#9PLPU2CQL"], true);
  assert.equal(sideFinal.cwlPreparation.clanAbsentTagSet["#2UQ8U0UUR"], undefined);

  assert.deepEqual(Array.from(mainResult.newJoinerTags), ["#2J9QPP0"]);
  assert.deepEqual(playerTags(mainFinal.main), ["#8CCVV"]);
  assert.deepEqual(playerTags(mainFinal.subs).sort(), ["#2J9QPP0", "#2UQ8U0UUR"].sort());
  assert.deepEqual(Array.from(mainFinal.subs.find((player) => player.tag === "#2UQ8U0UUR").notes), ["keep"]);
  assert.equal(mainFinal.cwlPreparation.lockStateByTag["#2UQ8U0UUR"], undefined);
  assert.equal(mainFinal.cwlPreparation.lockStateByTag["#2J9QPP0"], "lockedOut");
  assert.equal(mainFinal.cwlPreparation.assignedTagSet["#2UQ8U0UUR"], true);

  const combinedTags = playerTags(mainFinal.main)
    .concat(playerTags(mainFinal.subs), playerTags(mainFinal.missing), playerTags(sideFinal.main), playerTags(sideFinal.subs), playerTags(sideFinal.missing));
  assert.equal(new Set(combinedTags).size, combinedTags.length);
  assert.deepEqual(combinedTags.sort(), ["#2J9QPP0", "#2UQ8U0UUR", "#8CCVV", "#9PLPU2CQL"]);
});

test("standalone single-roster sync retains a cross-owned missing-reserve player until the live clan claims them", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildCrossClanMissingReserveData(["side", "main"]));
  backend.fetchClanMembersSnapshot_ = (clanTag) => ({
    clanTag,
    capturedAt: "2026-05-25T00:00:00.000Z",
    members: clanTag === "#2LUCULP"
      ? [
        { tag: "#8CCVV", name: "Active Main", th: 17 },
        { tag: "#2UQ8U0UUR", name: "EmotionIce", th: 19 },
      ]
      : [],
    metricsMembers: [],
  });

  const result = backend.syncClanRosterPoolCore_(data, "side");
  const sideRoster = result.rosterData.rosters.find((entry) => entry.id === "side");
  const mainRoster = result.rosterData.rosters.find((entry) => entry.id === "main");

  assert.equal(result.result.removedCrossOwned, 0);
  assert.deepEqual(playerTags(sideRoster.missing).sort(), ["#2UQ8U0UUR", "#9PLPU2CQL"].sort());
  assert.equal(sideRoster.cwlPreparation.clanAbsentTagSet["#2UQ8U0UUR"], undefined);
  assert.equal(sideRoster.cwlPreparation.clanAbsentTagSet["#9PLPU2CQL"], true);
  assert.deepEqual(playerTags(mainRoster.subs), []);
});

test("regular-war pool sync still moves absent players to missing without CWL prep markers", () => {
  const backend = installMemoryFirebase(loadBackend());
  const source = buildRosterData();
  source.rosters[0].connectedClanTag = "#2LUCULP";
  source.rosters[1].connectedClanTag = "#9PYLQG";
  source.rosters[0].main[0].tag = "#8CCVV";
  source.rosters[0].trackingMode = "regularWar";
  const data = backend.validateRosterData_(source);
  backend.fetchClanMembersSnapshot_ = (clanTag) => ({
    clanTag,
    capturedAt: "2026-05-25T00:00:00.000Z",
    members: [],
    metricsMembers: [],
  });

  const result = backend.syncClanRosterPoolCore_(data, "main");
  const roster = result.rosterData.rosters.find((entry) => entry.id === "main");

  assert.equal(result.result.movedToMissing, 1);
  assert.deepEqual(playerTags(roster.main), []);
  assert.deepEqual(playerTags(roster.subs), []);
  assert.deepEqual(playerTags(roster.missing), ["#8CCVV"]);
  assert.equal(roster.cwlPreparation, undefined);
});

test("automatic prep disable clears prep-only absence state without dropping lock state", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildPrepOutRosterData());
  const roster = data.rosters[0];
  roster.cwlPreparation.clanAbsentTagSet = { "#8CCVV": true };
  roster.cwlPreparation.clanAbsentUpdatedAt = "2026-05-25T00:00:00.000Z";
  roster.cwlPreparation.excludedTagSet = { "#OTHER": true };

  const disabled = backend.disableCwlPreparationForAutomaticTransition_(roster);

  assert.equal(disabled, true);
  assert.equal(roster.cwlPreparation.enabled, false);
  assert.equal(Object.keys(roster.cwlPreparation.assignedTagSet).length, 0);
  assert.equal(Object.keys(roster.cwlPreparation.excludedTagSet).length, 0);
  assert.equal(Object.keys(roster.cwlPreparation.clanAbsentTagSet).length, 0);
  assert.equal(roster.cwlPreparation.clanAbsentUpdatedAt, undefined);
  assert.equal(roster.cwlPreparation.lockStateByTag["#8CCVV"], "lockedOut");
  assert.deepEqual(playerTags(roster.main), []);
  assert.deepEqual(playerTags(roster.subs), ["#8CCVV"]);
  assert.deepEqual(playerTags(roster.missing), []);
});

test("automatic active-CWL transition clears prep absence markers and keeps CWL mode", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildPrepOutRosterData());
  data.rosters[0].cwlPreparation.clanAbsentTagSet = { "#8CCVV": true };
  data.rosters[0].cwlPreparation.clanAbsentUpdatedAt = "2026-05-25T00:00:00.000Z";

  const result = backend.detectAndApplyAutomaticTrackingModeTransition_(data, "main", {
    prefetchedLeaguegroupRawByClanTag: {
      "#2LUCULP": {
        state: "inWar",
        clans: [{ tag: "#2LUCULP", members: [] }],
        rounds: [],
      },
    },
  });
  const roster = result.rosterData.rosters.find((entry) => entry.id === "main");

  assert.equal(result.result.cwlPreparationDisabled, true);
  assert.equal(result.result.switchedToRegularWar, false);
  assert.equal(roster.trackingMode, "cwl");
  assert.equal(roster.cwlPreparation.enabled, false);
  assert.equal(Object.keys(roster.cwlPreparation.clanAbsentTagSet).length, 0);
  assert.equal(roster.cwlPreparation.clanAbsentUpdatedAt, undefined);
  assert.deepEqual(playerTags(roster.main), []);
  assert.deepEqual(playerTags(roster.subs), ["#8CCVV"]);
  assert.deepEqual(playerTags(roster.missing), []);
});

test("automatic regular-war transition clears stale prep absence markers without creating missing players", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildPrepOutRosterData());
  const rosterBefore = data.rosters[0];
  rosterBefore.cwlPreparation.enabled = false;
  rosterBefore.cwlPreparation.assignedTagSet = {};
  rosterBefore.cwlPreparation.clanAbsentTagSet = { "#8CCVV": true };
  rosterBefore.cwlPreparation.clanAbsentUpdatedAt = "2026-05-25T00:00:00.000Z";

  const result = backend.detectAndApplyAutomaticTrackingModeTransition_(data, "main", {
    prefetchedCurrentRegularWarByClanTag: {
      "#2LUCULP": {
        available: true,
        state: "inWar",
        clanSide: { tag: "#2LUCULP" },
        opponentSide: { tag: "#9PYLQG" },
      },
    },
  });
  const roster = result.rosterData.rosters.find((entry) => entry.id === "main");

  assert.equal(result.result.cwlPreparationDisabled, false);
  assert.equal(result.result.switchedToRegularWar, true);
  assert.equal(roster.trackingMode, "regularWar");
  assert.equal(roster.cwlPreparation.enabled, false);
  assert.equal(Object.keys(roster.cwlPreparation.clanAbsentTagSet).length, 0);
  assert.equal(roster.cwlPreparation.clanAbsentUpdatedAt, undefined);
  assert.deepEqual(playerTags(roster.main), []);
  assert.deepEqual(playerTags(roster.subs), ["#8CCVV"]);
  assert.deepEqual(playerTags(roster.missing), []);
});

test("queue worker loads source metrics for departed prep-out players before pool sync", () => {
  const backend = installMemoryFirebase(loadBackend());
  const sourceData = buildPrepOutRosterData({
    identity: {
      discordId: "123456789012345678",
      discordUsername: "departed",
      discordSource: "discord-sync",
    },
  });
  const { runId, current, tasks } = setupQueueRun(backend, sourceData, { rosterIds: ["main"] });
  backend.fetchClanMembersSnapshot_ = (clanTag) => ({
    clanTag,
    capturedAt: "2026-05-25T00:00:00.000Z",
    members: [],
    metricsMembers: [],
  });
  backend.processRefreshAllRosterPipelineIntoAccumulator_ = (rosterData, rosterId, options, accumulator) => {
    assert.equal(rosterData.playerMetrics.byTag["#8CCVV"].identity.discordId, "123456789012345678");
    const poolResult = backend.syncClanRosterPoolCore_(rosterData, rosterId, options);
    accumulator.perRoster.push({ rosterId, ok: true, issueCount: 0, issues: [] });
    return {
      rosterData: poolResult.rosterData,
      pipelineResult: {
        memberTracking: { capturedPlayers: 0 },
        pool: poolResult.result,
      },
    };
  };

  backend.executeAutoRefreshRosterTask_(current, firstRosterTask(tasks), Date.now());
  const activeRosterShard = backend.decodeFirebaseObjectKeysRecursive_(
    backend.firebaseRequestJson_("activeVersions/" + runId + "/rosters/main", "GET"),
  );

  assert.deepEqual(playerTags(activeRosterShard.main), []);
  assert.deepEqual(playerTags(activeRosterShard.subs), ["#8CCVV"]);
  assert.deepEqual(playerTags(activeRosterShard.missing), []);
});

test("queue worker reads immutable source version shards when sourceVersionId is available", () => {
  const backend = installMemoryFirebase(loadBackend());
  const sourceData = buildPrepOutRosterData({
    identity: {
      discordId: "123456789012345678",
      discordUsername: "departed",
      discordSource: "discord-sync",
    },
  });
  const data = backend.validateRosterData_(sourceData);
  backend.firebaseRequestJson_("activeVersions/source-1/rosters/main", "PUT", backend.encodeFirebaseObjectKeysRecursive_(data.rosters[0]));
  backend.firebaseRequestJson_("activeVersions/source-1/playerMetrics", "PUT", backend.encodeFirebaseObjectKeysRecursive_(data.playerMetrics));
  const { runId, current, tasks } = setupQueueRun(backend, data, {
    rosterIds: ["main"],
    sourceVersionId: "source-1",
  });
  const originalFirebaseRequestJson = backend.firebaseRequestJson_;
  const reads = [];
  backend.firebaseRequestJson_ = (pathRaw, methodRaw = "GET", payloadRaw) => {
    const path = String(pathRaw || "").replace(/^\/+|\/+$/g, "");
    const method = String(methodRaw || "GET").toUpperCase();
    if (method === "GET") reads.push(path);
    return originalFirebaseRequestJson(pathRaw, methodRaw, payloadRaw);
  };
  backend.fetchClanMembersSnapshot_ = () => ({
    clanTag: "#2LUCULP",
    capturedAt: "2026-05-25T00:00:00.000Z",
    members: [],
    metricsMembers: [],
  });
  backend.processRefreshAllRosterPipelineIntoAccumulator_ = (rosterData, rosterId, options, accumulator) => {
    assert.equal(rosterId, "main");
    assert.equal(rosterData.playerMetrics.byTag["#8CCVV"].identity.discordId, "123456789012345678");
    accumulator.perRoster.push({ rosterId, ok: true, issueCount: 0, issues: [] });
    return {
      rosterData,
      pipelineResult: {
        memberTracking: { capturedPlayers: 0 },
      },
    };
  };

  const result = backend.executeAutoRefreshRosterTask_(current, firstRosterTask(tasks), Date.now());

  assert.equal(result.rosterId, "main");
  assert.equal(backend.readAutoRefreshRunShard_(runId, "source/rosters"), null);
  assert.equal(backend.readAutoRefreshRunShard_(runId, "source/playerMetrics"), null);
  assert.equal(reads.filter((path) => path === "activeVersions/source-1/rosters/main").length, 1);
  assert.ok(reads.some((path) => path.startsWith("activeVersions/source-1/playerMetrics/byTag/")));
  assert.equal(reads.some((path) => path.startsWith("internal/autoRefresh/runs/run-1/source/rosters/")), false);
  assert.equal(reads.some((path) => path.startsWith("internal/autoRefresh/runs/run-1/source/playerMetrics/")), false);
});

test("source tag reads batch duplicate encoded paths and skip missing entries", () => {
  const backend = loadBackend();
  let batchPaths = [];
  backend.firebaseBatchGetJson_ = (pathsRaw) => {
    batchPaths = Array.isArray(pathsRaw) ? pathsRaw.slice() : [];
    return {
      [batchPaths[0]]: {
        latestSnapshot: { tag: "#P.L/A", trophies: 5000 },
        nested: { [backend.encodeFirebaseObjectKey_("#INNER.KEY")]: true },
      },
      [batchPaths[1]]: null,
    };
  };

  const result = backend.readAutoRefreshSourceEntriesForTags_("run-1", "source/playerMetrics/byTag", [
    "#p.l/a",
    "#P.L/A",
    "#missing",
    "",
  ]);

  assert.equal(batchPaths.length, 2);
  assert.match(batchPaths[0], /source\/playerMetrics\/byTag\/__FB64__/);
  assert.match(batchPaths[1], /source\/playerMetrics\/byTag\/__FB64__/);
  assert.deepEqual(Object.keys(result), ["#P.L/A"]);
  assert.equal(result["#P.L/A"].latestSnapshot.trophies, 5000);
  assert.equal(result["#P.L/A"].nested["#INNER.KEY"], true);
});

test("firebaseBatchGetJson falls back per failed response", () => {
  const backend = loadBackend();
  const responses = (code, body) => ({
    getResponseCode: () => code,
    getContentText: () => body,
  });
  const fetchAllRequests = [];
  const fallbackCalls = [];
  backend.getFirebaseConfig_ = () => ({ dbUrl: "https://firebase.test/db" });
  backend.getFirebaseAccessToken_ = () => "token";
  backend.UrlFetchApp = {
    fetchAll(requests) {
      fetchAllRequests.push(requests);
      return [
        responses(200, "{\"ok\":true}"),
        responses(500, "server-error"),
        responses(200, "null"),
      ];
    },
  };
  backend.firebaseRequestJson_ = (pathRaw, methodRaw) => {
    fallbackCalls.push({ path: pathRaw, method: methodRaw });
    return { fallback: String(pathRaw) };
  };

  const result = backend.firebaseBatchGetJson_(["ok/path", "bad/path", "missing/path"]);

  assert.equal(fetchAllRequests.length, 1);
  assert.equal(fetchAllRequests[0].length, 3);
  assert.equal(fetchAllRequests[0][0].headers.Authorization, "Bearer token");
  assert.equal(result["ok/path"].ok, true);
  assert.equal(result["bad/path"].fallback, "bad/path");
  assert.equal(result["missing/path"], null);
  assert.deepEqual(fallbackCalls, [{ path: "bad/path", method: "GET" }]);
});

test("firebaseBatchWriteJson batches write requests and falls back per failed response", () => {
  const backend = loadBackend();
  const responses = (code, body) => ({
    getResponseCode: () => code,
    getContentText: () => body,
  });
  const fetchAllRequests = [];
  const fallbackCalls = [];
  backend.getFirebaseConfig_ = () => ({ dbUrl: "https://firebase.test/db" });
  backend.getFirebaseAccessToken_ = () => "token";
  backend.UrlFetchApp = {
    fetchAll(requests) {
      fetchAllRequests.push(requests);
      return [
        responses(200, "null"),
        responses(500, "server-error"),
      ];
    },
  };
  backend.firebaseRequestJson_ = (pathRaw, methodRaw, payloadRaw) => {
    fallbackCalls.push({ path: pathRaw, method: methodRaw, payload: payloadRaw });
    return { fallback: String(pathRaw) };
  };

  const result = backend.firebaseBatchWriteJson_([
    { path: "ok/path", method: "PUT", payload: { ok: true } },
    { path: "bad/path", method: "PATCH", payload: { retry: true } },
  ]);

  assert.equal(fetchAllRequests.length, 1);
  assert.equal(fetchAllRequests[0].length, 2);
  assert.equal(fetchAllRequests[0][0].headers.Authorization, "Bearer token");
  assert.match(fetchAllRequests[0][0].url, /print=silent/);
  assert.equal(fetchAllRequests[0][0].method, "put");
  assert.equal(fetchAllRequests[0][0].payload, "{\"ok\":true}");
  assert.equal(result[0], null);
  assert.deepEqual(result[1], { fallback: "bad/path" });
  assert.deepEqual(fallbackCalls, [{ path: "bad/path", method: "PATCH", payload: { retry: true } }]);
});

test("firebaseBatchPutJson uses one multi-location root patch for exact child writes", () => {
  const backend = loadBackend();
  const fetchCalls = [];
  backend.getFirebaseConfig_ = () => ({ dbUrl: "https://firebase.test/db" });
  backend.getFirebaseAccessToken_ = () => "token";
  backend.UrlFetchApp = {
    fetch(url, options) {
      fetchCalls.push({ url, options });
      return {
        getResponseCode: () => 200,
        getContentText: () => "",
      };
    },
  };

  const result = backend.firebaseBatchPutJson_([
    { path: "activeVersions/run-1/rosters/main", payload: { id: "main" } },
    { path: "internal/autoRefresh/runs/run-1/warResults/main", payload: { rosterId: "main" } },
  ]);

  assert.equal(result, null);
  assert.equal(fetchCalls.length, 1);
  assert.match(fetchCalls[0].url, /^https:\/\/firebase\.test\/db\/\.json\?/);
  assert.match(fetchCalls[0].url, /print=silent/);
  assert.equal(fetchCalls[0].options.method, "PATCH");
  assert.deepEqual(JSON.parse(fetchCalls[0].options.payload), {
    "activeVersions/run-1/rosters/main": { id: "main" },
    "internal/autoRefresh/runs/run-1/warResults/main": { rosterId: "main" },
  });
});

test("queue-mode Firebase batches defer instead of serial fallback", () => {
  const backend = loadBackend();
  const response = {
    getResponseCode: () => 500,
    getContentText: () => "server-error",
  };
  const fallbackCalls = [];
  backend.getFirebaseConfig_ = () => ({ dbUrl: "https://firebase.test/db" });
  backend.getFirebaseAccessToken_ = () => "token";
  backend.UrlFetchApp = {
    fetchAll() {
      return [response, response];
    },
    fetch() {
      return response;
    },
  };
  backend.firebaseRequestJson_ = (pathRaw, methodRaw, payloadRaw) => {
    fallbackCalls.push({ path: pathRaw, method: methodRaw, payload: payloadRaw });
    if (!String(pathRaw || "") && String(methodRaw || "").toUpperCase() === "PATCH") {
      throw new Error("root patch failed");
    }
    return { fallback: String(pathRaw) };
  };

  assert.throws(
    () => backend.firebaseBatchGetJson_(["bad/one", "bad/two"], { disableFallback: true }),
    (err) => err && err.autoRefreshDefer === true && err.reason === "firebaseBatch",
  );
  assert.throws(
    () => backend.firebaseBatchPutJson_([{ path: "bad/one", payload: { ok: true } }], { disableFallback: true }),
    (err) => err && err.autoRefreshDefer === true && err.reason === "firebaseBatch",
  );
  assert.equal(fallbackCalls.length, 1);
  assert.equal(fallbackCalls[0].path, "");
  assert.equal(fallbackCalls[0].method, "PATCH");
  assert.equal(fallbackCalls[0].payload["bad/one"].ok, true);
});

test("donation refresh waits for the game counters to settle at the season rollover", () => {
  const backend = installMemoryFirebase(loadBackend());
  const seasonId = "ranked-legend-i-2026-05-18";
  backend.readDonationRefreshSource_ = () => ({ versionId: "source", clanTags: ["#CLAN"] });
  backend.readPublishedActiveVersionId_ = () => "source";
  backend.enqueueCloudflareDonationSeasonPublication_ = () => ({ ok: true });
  const refresh = (capturedAt, donations, donationsReceived) => backend.runDonationRefreshCore_({
    prefetched: {
      snapshotByClanTag: {
        "#CLAN": { capturedAt, metricsMembers: [{ tag: "#PLAYER", donations, donationsReceived }] },
      },
    },
  });

  const openingCapture = "2026-05-18T05:00:51.000Z";
  assert.equal(refresh(openingCapture, 1283, 1116).reason, "seasonRollover");
  assert.equal(backend.firebaseRequestJson_("donationRefresh/current", "GET"), null);
  const entry = backend.createEmptyPlayerMetricsEntry_("#PLAYER", "Player");
  assert.equal(backend.updateDonationCycleLedgerForSnapshot_(entry, { tag: "#PLAYER", donations: 1283 }, { capturedAt: openingCapture }), false);
  assert.equal(Object.keys(entry.donationCycles).length, 0);

  assert.equal(refresh("2026-05-18T05:15:00.000Z", 5, 2).status, "ok");
  const ledger = backend.readDonationRefreshOverlayBySeason_(seasonId).byTag["#PLAYER"].donationCycle;
  assert.equal(ledger.cycleTotalDonations, 5);
  assert.equal(ledger.cycleTotalDonationsReceived, 2);
  assert.equal(ledger.resetCount, 0);
});

test("donation rollover repair removes known carryover once and preserves later observations", () => {
  const backend = installMemoryFirebase(loadBackend());
  backend.__properties.set("ADMIN_PW", "secret");
  const seasonId = "ranked-legend-i-2026-05-18";
  const openingCaptureAt = "2026-05-18T05:00:51.000Z";
  const currentMeta = { seasonId, startsAt: "2026-05-18T05:00:00.000Z", endsAt: "2026-06-15T05:00:00.000Z", updatedAt: "2026-05-20T15:00:00.000Z" };
  const previousMeta = { seasonId: "ranked-legend-i-2026-04-20", startsAt: "2026-04-20T05:00:00.000Z", endsAt: currentMeta.startsAt };
  const read = (id = seasonId) => backend.readDonationRefreshOverlayBySeason_(id);
  const put = (path, value) => backend.firebaseRequestJson_(path, "PUT", backend.encodeFirebaseObjectKeysRecursive_(value));
  const enrollment = (tag, meta, ledger) => ({ tag, donationCycle: { ...meta, ...ledger } });
  put("donationRefresh/current", currentMeta);
  put("donationRefresh/bySeason/" + previousMeta.seasonId, {
    meta: previousMeta,
    byTag: { "#PLAYER": enrollment("#PLAYER", previousMeta, { rawDonationsLastSeen: 100, rawDonationsReceivedLastSeen: 40 }) },
  });
  put("donationRefresh/bySeason/" + seasonId, {
    meta: currentMeta,
    byTag: {
      "#PLAYER": enrollment("#PLAYER", currentMeta, {
        firstSeenAt: openingCaptureAt, lastSeenAt: currentMeta.updatedAt, resetCount: 2, receivedResetCount: 1,
        cycleTotalDonations: 147, rawDonationsLastSeen: 12, cycleTotalDonationsReceived: 48, rawDonationsReceivedLastSeen: 8,
      }),
      "#OPENING": enrollment("#OPENING", currentMeta, {
        firstSeenAt: openingCaptureAt, lastSeenAt: openingCaptureAt, cycleTotalDonations: 20, rawDonationsLastSeen: 20,
      }),
      "#LATER": enrollment("#LATER", currentMeta, {
        firstSeenAt: "2026-05-18T05:15:00.000Z", lastSeenAt: currentMeta.updatedAt, cycleTotalDonations: 77, rawDonationsLastSeen: 77,
      }),
    },
  });
  const preRepair = read();
  const previous = read(previousMeta.seasonId);
  const payload = { seasonId, openingCaptureAt };
  const enqueueCalls = [];
  backend.enqueueCloudflareDonationSeasonPublication_ = (season, reason) => {
    enqueueCalls.push([season, reason]);
    return { ok: enqueueCalls.length > 1 };
  };
  const invoke = (options, password = "secret") => backend.runAdminApiMethod_("repairDonationRefreshRollover", [options, password]);

  assert.throws(() => invoke({ ...payload, apply: true }, "wrong"), /Authentication failed/);
  const preview = invoke(payload);
  assert.equal(preview.dryRun, true);
  assert.equal(preview.correctedPlayerCount, 2);
  assert.equal(preview.donationsRemoved, 120);
  assert.equal(preview.donationsReceivedRemoved, 40);
  assert.equal(preview.playersWithUnresolvedOpeningBalance, 1);
  assert.deepEqual(read(), preRepair);

  const applied = invoke({ ...payload, apply: true });
  assert.equal(applied.publicDonationPayloadChanged, true);
  assert.equal(applied.cloudflareDonationPublish.ok, false);
  const repaired = read();
  const ledger = repaired.byTag["#PLAYER"].donationCycle;
  assert.equal(ledger.cycleTotalDonations, 47);
  assert.equal(ledger.rawDonationsLastSeen, 12);
  assert.equal(ledger.cycleTotalDonationsReceived, 8);
  assert.equal(ledger.lastSeenAt, currentMeta.updatedAt);
  assert.equal(repaired.byTag["#OPENING"].donationCycle.cycleTotalDonations, 0);
  assert.equal(repaired.byTag["#OPENING"].donationCycle.rawDonationsLastSeen, 0);
  assert.deepEqual(repaired.byTag["#LATER"], preRepair.byTag["#LATER"]);
  assert.deepEqual(read(previousMeta.seasonId), previous);
  assert.equal(repaired.meta.updatedAt, applied.writtenAt);
  assert.equal(backend.firebaseRequestJson_("donationRefresh/current", "GET").updatedAt, applied.writtenAt);

  const retry = invoke({ ...payload, apply: true });
  assert.equal(retry.alreadyCorrectedPlayerCount, 2);
  assert.equal(retry.donationsRemoved, 0);
  assert.equal(retry.cloudflareDonationPublish.ok, true);
  assert.deepEqual(enqueueCalls, [[seasonId, "donation-rollover-repair"], [seasonId, "donation-publication-recovery"]]);
  assert.deepEqual(read(), repaired);

  const next = backend.buildDonationRefreshEntryForSnapshot_(
    { tag: "#PLAYER", donations: 16, donationsReceived: 9, capturedAt: "2026-05-20T15:15:00.000Z" },
    "#CLAN", seasonId, "source", preRepair.byTag["#PLAYER"].donationCycle, repaired.byTag["#PLAYER"],
  );
  assert.equal(next.donationCycle.rolloverCorrected, true);
  assert.equal(next.donationCycle.cycleTotalDonations, 51);
  assert.equal(next.donationCycle.cycleTotalDonationsReceived, 9);
});

test("detached donation refresh is atomic and preserves continuity across version changes and leave/rejoin", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildRosterData());
  const seasonId = "ranked-legend-i-2026-05-18";
  data.playerMetrics.byTag["#PLAYER"] = {
    identity: { tag: "#PLAYER", name: "Player" },
    trophyHistoryDaily: [],
    donationCycles: {
      [seasonId]: {
        seasonId,
        startsAt: "2026-05-18T05:00:00.000Z",
        endsAt: "2026-06-15T05:00:00.000Z",
        rawDonationsLastSeen: 100,
        rawDonationsReceivedLastSeen: 20,
        cycleTotalDonations: 100,
        cycleTotalDonationsReceived: 20,
        firstSeenAt: "2026-05-20T00:00:00.000Z",
        lastSeenAt: "2026-05-20T00:00:00.000Z",
        lastClanTag: "#CLAN",
        resetCount: 0,
        receivedResetCount: 0,
      },
    },
  };
  const versionId = "source-1";
  const manifest = backend.buildActiveVersionManifestFromValidatedData_(versionId, data, {
    publishedAt: "2026-05-20T00:00:00.000Z",
  });
  backend.firebaseRequestJson_("activePublished/currentVersionId", "PUT", versionId);
  backend.firebaseRequestJson_("activeVersions/source-1/manifest", "PUT", backend.encodeFirebaseObjectKeysRecursive_(manifest));
  for (const roster of data.rosters) {
    backend.firebaseRequestJson_(
      "activeVersions/source-1/rosters/" + backend.encodeFirebaseObjectKey_(roster.id),
      "PUT",
      backend.encodeFirebaseObjectKeysRecursive_(roster),
    );
  }
  backend.firebaseRequestJson_("activeVersions/source-1/playerMetrics", "PUT", backend.encodeFirebaseObjectKeysRecursive_(data.playerMetrics));

  const batchWrites = [];
  backend.firebaseBatchPutJson_ = (entriesRaw) => {
    const entries = Array.isArray(entriesRaw) ? entriesRaw : [];
    batchWrites.push(entries.map((entry) => ({ path: entry.path, payload: clone(entry.payload) })));
    for (const entry of entries) backend.firebaseRequestJson_(entry.path, "PUT", entry.payload);
    return null;
  };
  const successfulBatchPut = backend.firebaseBatchPutJson_;
  const originalListChildKeys = backend.listFirebaseChildKeys_;
  let retentionEnumerations = 0;
  backend.listFirebaseChildKeys_ = (...args) => {
    retentionEnumerations++;
    return originalListChildKeys(...args);
  };
  const donationEnqueues = [];
  let failDonationEnqueue = false;
  backend.enqueueCloudflareDonationSeasonPublication_ = (seasonIdRaw, reasonRaw) => {
    donationEnqueues.push({ seasonId: String(seasonIdRaw), reason: String(reasonRaw), failed: failDonationEnqueue });
    return failDonationEnqueue
      ? { ok: false, queued: false, error: "simulated enqueue failure" }
      : { ok: true, queued: true, scheduled: true, seasonId: String(seasonIdRaw) };
  };
  let donationRefreshFetchCalls = 0;
  let currentCapturedAt = "2026-05-25T00:00:00.000Z";
  let currentPlayerDonations = 125;
  let includePlayer = true;
  backend.prefetchClanMembersSnapshotsByTag_ = (clanTags) => {
    assert.equal(JSON.stringify(clanTags.slice().sort()), JSON.stringify(["#CLAN", "#CLAN2"]));
    donationRefreshFetchCalls++;
    const capturedAt = currentCapturedAt;
    const playerMembers = includePlayer
      ? [{ tag: "#PLAYER", name: "Player", trophies: 5000, donations: currentPlayerDonations, donationsReceived: 25 }]
      : [];
    return {
      snapshotByClanTag: {
        "#CLAN": {
          clanTag: "#CLAN",
          capturedAt,
          metricsMembers: playerMembers,
        },
        "#CLAN2": {
          clanTag: "#CLAN2",
          capturedAt,
          metricsMembers: [{ tag: "#SECOND", name: "Second", trophies: 4900, donations: 5, donationsReceived: 1 }],
        },
      },
      errorByClanTag: {},
      requestCount: 2,
      batchCount: 1,
    };
  };

  const result = backend.runDonationRefreshCore_({ lockWaitMs: 0 });
  const playerOverlay = backend.decodeFirebaseObjectKeysRecursive_(
    backend.firebaseRequestJson_(
      "donationRefresh/bySeason/" + seasonId + "/byTag/" + backend.encodeFirebaseObjectKey_("#PLAYER"),
      "GET",
    ),
  );
  const activeLedger = backend.decodeFirebaseObjectKeysRecursive_(
    backend.firebaseRequestJson_(
      "activeVersions/source-1/playerMetrics/byTag/" + backend.encodeFirebaseObjectKey_("#PLAYER") + "/donationCycles/" + seasonId,
      "GET",
    ),
  );

  assert.equal(result.status, "ok");
  assert.equal(result.playerCount, 2);
  assert.equal(result.updatedPlayerCount, 2);
  assert.equal(batchWrites.length, 1);
  assert.equal(playerOverlay.donationCycle.cycleTotalDonations, 125);
  assert.equal(playerOverlay.donationCycle.rawDonationsLastSeen, 125);
  assert.equal(playerOverlay.updatedAt, "2026-05-25T00:00:00.000Z");
  const firstMeta = backend.decodeFirebaseObjectKeysRecursive_(
    backend.firebaseRequestJson_("donationRefresh/current", "GET"),
  );
  assert.equal(firstMeta.updatedAt, "2026-05-25T00:00:00.000Z");
  assert.equal(activeLedger.cycleTotalDonations, 100);
  assert.equal(backend.__properties.has("ACTIVE_DATA_LAST_SUCCESSFUL_WRITE_AT"), false);
  assert.equal(donationEnqueues.length, 1);
  assert.equal(retentionEnumerations, 1);

  const originalBatchGet = backend.firebaseBatchGetJson_;
  let activeBaseLedgerPaths = [];
  backend.firebaseBatchGetJson_ = (pathsRaw, optionsRaw) => {
    const paths = Array.isArray(pathsRaw) ? pathsRaw : [];
    activeBaseLedgerPaths.push(...paths.filter((path) => String(path || "").includes("/playerMetrics/byTag/")));
    return originalBatchGet(pathsRaw, optionsRaw);
  };

  currentCapturedAt = "2026-05-25T00:15:00.000Z";
  const secondResult = backend.runDonationRefreshCore_({ lockWaitMs: 0 });
  const secondPlayerOverlay = backend.decodeFirebaseObjectKeysRecursive_(
    backend.firebaseRequestJson_(
      "donationRefresh/bySeason/" + seasonId + "/byTag/" + backend.encodeFirebaseObjectKey_("#PLAYER"),
      "GET",
    ),
  );
  const secondMeta = backend.decodeFirebaseObjectKeysRecursive_(
    backend.firebaseRequestJson_("donationRefresh/current", "GET"),
  );

  assert.equal(secondResult.status, "ok");
  assert.equal(secondResult.updatedPlayerCount, 0);
  assert.equal(secondPlayerOverlay.updatedAt, "2026-05-25T00:00:00.000Z");
  assert.equal(secondMeta.updatedAt, "2026-05-25T00:00:00.000Z");
  assert.equal(activeBaseLedgerPaths.length, 0);
  assert.equal(secondResult.canonicalLedgerReadCount, 0);
  assert.equal(secondResult.canonicalWriteCount, 0);
  assert.equal(batchWrites.length, 1);
  assert.equal(donationEnqueues.length, 1);
  assert.equal(retentionEnumerations, 1);

  backend.markDonationPublicationRecovery_(seasonId, "test-retry");
  failDonationEnqueue = true;
  currentCapturedAt = "2026-05-25T00:20:00.000Z";
  const failedEnqueueRetry = backend.runDonationRefreshCore_({ lockWaitMs: 0 });
  assert.equal(failedEnqueueRetry.canonicalWriteCount, 0);
  assert.equal(donationEnqueues.length, 2);
  assert.equal(JSON.stringify(backend.listDonationPublicationRecoverySeasonIds_()), JSON.stringify([seasonId]));
  failDonationEnqueue = false;
  currentCapturedAt = "2026-05-25T00:25:00.000Z";
  const successfulEnqueueRetry = backend.runDonationRefreshCore_({ lockWaitMs: 0 });
  assert.equal(successfulEnqueueRetry.canonicalWriteCount, 0);
  assert.equal(donationEnqueues.length, 3);
  assert.equal(JSON.stringify(backend.listDonationPublicationRecoverySeasonIds_()), "[]");
  assert.equal(batchWrites.length, 1);
  assert.equal(retentionEnumerations, 1);

  const playerOverlayPath = "donationRefresh/bySeason/" + seasonId + "/byTag/" + backend.encodeFirebaseObjectKey_("#PLAYER");
  const secondOverlayPath = "donationRefresh/bySeason/" + seasonId + "/byTag/" + backend.encodeFirebaseObjectKey_("#SECOND");
  const stalePlayerOverlay = backend.decodeFirebaseObjectKeysRecursive_(backend.firebaseRequestJson_(playerOverlayPath, "GET"));
  stalePlayerOverlay.sourceVersionId = "stale-source";
  backend.firebaseRequestJson_(playerOverlayPath, "PUT", backend.encodeFirebaseObjectKeysRecursive_(stalePlayerOverlay));
  backend.firebaseRequestJson_(secondOverlayPath, "DELETE");
  activeBaseLedgerPaths = [];
  currentCapturedAt = "2026-05-25T00:27:00.000Z";
  const repairedEntries = backend.runDonationRefreshCore_({ lockWaitMs: 0 });
  assert.equal(repairedEntries.canonicalLedgerReadCount, 2);
  assert.equal(activeBaseLedgerPaths.length, 2);
  assert.equal(activeBaseLedgerPaths.every((path) => path.includes("activeVersions/source-1/playerMetrics/byTag/")), true);
  assert.equal(repairedEntries.updatedPlayerCount, 2);
  assert.equal(batchWrites.length, 2);
  assert.equal(donationEnqueues.length, 4);

  const source2Data = clone(data);
  source2Data.playerMetrics.byTag["#PLAYER"].donationCycles[seasonId] = {
    seasonId,
    startsAt: "2026-05-18T05:00:00.000Z",
    endsAt: "2026-06-15T05:00:00.000Z",
    rawDonationsLastSeen: 150,
    rawDonationsReceivedLastSeen: 25,
    cycleTotalDonations: 180,
    cycleTotalDonationsReceived: 25,
    firstSeenAt: "2026-05-20T00:00:00.000Z",
    lastSeenAt: "2026-05-25T00:20:00.000Z",
    lastClanTag: "#CLAN",
    resetCount: 1,
    receivedResetCount: 0,
  };
  const source2Manifest = backend.buildActiveVersionManifestFromValidatedData_("source-2", source2Data, {
    publishedAt: "2026-05-25T00:20:00.000Z",
  });
  backend.firebaseRequestJson_("activeVersions/source-2/manifest", "PUT", backend.encodeFirebaseObjectKeysRecursive_(source2Manifest));
  backend.firebaseRequestJson_("activeVersions/source-2/playerMetrics", "PUT", backend.encodeFirebaseObjectKeysRecursive_(source2Data.playerMetrics));
  backend.firebaseRequestJson_("activePublished/currentVersionId", "PUT", "source-2");

  activeBaseLedgerPaths = [];
  currentCapturedAt = "2026-05-25T00:30:00.000Z";
  currentPlayerDonations = 160;
  const rebasedResult = backend.runDonationRefreshCore_({ lockWaitMs: 0 });
  const rebasedOverlay = backend.decodeFirebaseObjectKeysRecursive_(
    backend.firebaseRequestJson_(
      "donationRefresh/bySeason/" + seasonId + "/byTag/" + backend.encodeFirebaseObjectKey_("#PLAYER"),
      "GET",
    ),
  );
  assert.equal(rebasedResult.sourceVersionId, "source-2");
  assert.equal(rebasedOverlay.donationCycle.rawDonationsLastSeen, 160);
  assert.equal(rebasedOverlay.donationCycle.cycleTotalDonations, 190);
  assert.equal(rebasedOverlay.donationCycle.resetCount, 1);
  assert.equal(rebasedResult.canonicalLedgerReadCount, 2);
  assert.equal(activeBaseLedgerPaths.length, 2);
  assert.equal(activeBaseLedgerPaths.every((path) => path.includes("activeVersions/source-2/playerMetrics/byTag/")), true);
  assert.equal(donationEnqueues.length, 5);

  includePlayer = false;
  currentCapturedAt = "2026-05-25T00:45:00.000Z";
  const leaveResult = backend.runDonationRefreshCore_({ lockWaitMs: 0 });
  const leftOverlay = backend.decodeFirebaseObjectKeysRecursive_(
    backend.firebaseRequestJson_(
      "donationRefresh/bySeason/" + seasonId + "/byTag/" + backend.encodeFirebaseObjectKey_("#PLAYER"),
      "GET",
    ),
  );
  assert.equal(leaveResult.status, "ok");
  assert.equal(leftOverlay.donationCycle.cycleTotalDonations, 190);
  assert.equal(donationEnqueues.length, 6);

  includePlayer = true;
  currentCapturedAt = "2026-05-25T01:00:00.000Z";
  currentPlayerDonations = 170;
  const rejoinResult = backend.runDonationRefreshCore_({ lockWaitMs: 0 });
  const rejoinedOverlay = backend.decodeFirebaseObjectKeysRecursive_(
    backend.firebaseRequestJson_(
      "donationRefresh/bySeason/" + seasonId + "/byTag/" + backend.encodeFirebaseObjectKey_("#PLAYER"),
      "GET",
    ),
  );
  assert.equal(rejoinResult.status, "ok");
  assert.equal(rejoinedOverlay.donationCycle.rawDonationsLastSeen, 170);
  assert.equal(rejoinedOverlay.donationCycle.cycleTotalDonations, 200);
  assert.equal(donationEnqueues.length, 7);

  currentCapturedAt = "2026-05-25T01:10:00.000Z";
  currentPlayerDonations = 10;
  const resetResult = backend.runDonationRefreshCore_({ lockWaitMs: 0 });
  const resetOverlay = backend.decodeFirebaseObjectKeysRecursive_(backend.firebaseRequestJson_(playerOverlayPath, "GET"));
  assert.equal(resetResult.updatedPlayerCount, 1);
  assert.equal(resetOverlay.donationCycle.cycleTotalDonations, 210);
  assert.equal(resetOverlay.donationCycle.resetCount, 2);
  assert.equal(donationEnqueues.length, 8);

  currentCapturedAt = "2026-05-25T01:15:00.000Z";
  currentPlayerDonations = 20;
  const pointerBeforeAtomicFailure = backend.firebaseRequestJson_("donationRefresh/current", "GET");
  const overlayBeforeAtomicFailure = backend.firebaseRequestJson_("donationRefresh/bySeason/" + seasonId, "GET");
  const memoryRequest = backend.firebaseRequestJson_;
  const unexpectedSerialWrites = [];
  backend.firebaseRequestJson_ = (pathRaw, methodRaw = "GET", payloadRaw) => {
    const method = String(methodRaw || "GET").toUpperCase();
    if (method !== "GET") unexpectedSerialWrites.push({ path: String(pathRaw || ""), method });
    return memoryRequest(pathRaw, methodRaw, payloadRaw);
  };
  backend.firebaseBatchPutJson_ = () => {
    throw new Error("simulated atomic donation write failure");
  };

  assert.throws(
    () => backend.runDonationRefreshCore_({ lockWaitMs: 0 }),
    /simulated atomic donation write failure/,
  );
  assert.deepEqual(
    backend.firebaseRequestJson_("donationRefresh/current", "GET"),
    pointerBeforeAtomicFailure,
  );
  assert.deepEqual(
    backend.firebaseRequestJson_("donationRefresh/bySeason/" + seasonId, "GET"),
    overlayBeforeAtomicFailure,
  );
  assert.deepEqual(unexpectedSerialWrites, []);
  assert.equal(JSON.stringify(backend.listDonationPublicationRecoverySeasonIds_()), JSON.stringify([seasonId]));
  assert.equal(donationEnqueues.length, 8);

  backend.firebaseRequestJson_ = memoryRequest;
  backend.firebaseBatchPutJson_ = successfulBatchPut;
  const recoveredAfterAtomicFailure = backend.runDonationRefreshCore_({ lockWaitMs: 0 });
  assert.equal(recoveredAfterAtomicFailure.updatedPlayerCount, 1);
  assert.equal(donationEnqueues.length, 9);
  assert.equal(JSON.stringify(backend.listDonationPublicationRecoverySeasonIds_()), "[]");

  const beforeSourceRace = backend.firebaseRequestJson_("donationRefresh/bySeason/" + seasonId, "GET");
  const writesBeforeSourceRace = batchWrites.length;
  const enqueuesBeforeSourceRace = donationEnqueues.length;
  currentCapturedAt = "2026-05-25T01:30:00.000Z";
  currentPlayerDonations = 30;
  const realReadPublishedVersion = backend.readPublishedActiveVersionId_;
  let selectorReads = 0;
  backend.readPublishedActiveVersionId_ = () => (++selectorReads === 1 ? "source-2" : "source-raced");
  assert.throws(
    () => backend.runDonationRefreshCore_({ lockWaitMs: 0 }),
    (err) => err && err.code === "DONATION_REFRESH_SOURCE_CHANGED",
  );
  backend.readPublishedActiveVersionId_ = realReadPublishedVersion;
  assert.equal(selectorReads, 2);
  assert.equal(batchWrites.length, writesBeforeSourceRace);
  assert.equal(donationEnqueues.length, enqueuesBeforeSourceRace);
  assert.deepEqual(backend.firebaseRequestJson_("donationRefresh/bySeason/" + seasonId, "GET"), beforeSourceRace);
  assert.equal(JSON.stringify(backend.listDonationPublicationRecoverySeasonIds_()), JSON.stringify([seasonId]));
  backend.clearDonationPublicationRecoverySeason_(seasonId);
});

test("queue worker treats existing roster result shards as an idempotent retry", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { runId, taskIds } = setupQueueRun(backend, buildRosterData(), {
    rosterIds: ["main"],
    currentTaskIndex: 1,
    processedTasks: 1,
  });
  const data = backend.validateRosterData_(buildRosterData());
  const roster = data.rosters.find((entry) => entry.id === "main");
  backend.firebaseRequestJson_("activeVersions/run-1/rosters/main", "PUT", backend.encodeFirebaseObjectKeysRecursive_(roster));
  backend.writeAutoRefreshRunShard_(runId, "rosterWrites/main", { rosterId: "main", versionId: runId }, "PUT");
  backend.writeAutoRefreshRunShard_(runId, "warResults/main", { rosterId: "main", rosterShardWritten: true, issues: [] }, "PUT");
  backend.writeAutoRefreshRunShard_(runId, "metricResults/main", { byTag: {}, tags: [] }, "PUT");
  backend.fetchClanMembersSnapshot_ = () => {
    throw new Error("existing result shard should skip fetch");
  };
  backend.processRefreshAllRosterPipelineIntoAccumulator_ = () => {
    throw new Error("existing result shard should skip processing");
  };

  const result = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });
  const task = backend.readAutoRefreshTask_(runId, taskIds[1]);
  const current = backend.readAutoRefreshQueueCurrent_();

  assert.equal(result.inProgress, true);
  assert.equal(task.status, "completed");
  assert.equal(current.processedRosters, 1);
  assert.equal(current.currentTaskIndex, 2);
});

test("roster queue task writes war and metric shards from clan member data", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { runId, current, tasks } = setupQueueRun(backend, buildRosterData(), { rosterIds: ["main"] });
  let fetchCalls = 0;
  let processCalls = 0;
  const originalFirebaseRequestJson = backend.firebaseRequestJson_;
  const rootSourceRosterGets = [];
  backend.firebaseRequestJson_ = (pathRaw, methodRaw = "GET", payloadRaw) => {
    const path = String(pathRaw || "").replace(/^\/+|\/+$/g, "");
    const method = String(methodRaw || "GET").toUpperCase();
    if (method === "GET" && path === "internal/autoRefresh/runs/run-1/source/rosters") {
      rootSourceRosterGets.push(path);
    }
    return originalFirebaseRequestJson(pathRaw, methodRaw, payloadRaw);
  };
  backend.fetchClanMembersSnapshot_ = (clanTag) => {
    fetchCalls++;
    assert.equal(clanTag, "#CLAN");
    return {
      clanTag: "#CLAN",
      capturedAt: "2026-05-25T00:00:00.000Z",
      members: [{ tag: "#PLAYER", name: "Player", townHallLevel: 16 }],
      metricsMembers: [{ tag: "#PLAYER", name: "Player", trophies: 5000, donations: 12, donationsReceived: 3 }],
    };
  };
  backend.processRefreshAllRosterPipelineIntoAccumulator_ = (rosterData, rosterId, options, accumulator) => {
    processCalls++;
    assert.equal(rosterId, "main");
    assert.ok(options.prefetchedClanSnapshotsByTag["#CLAN"]);
    assert.equal(options.ownershipSnapshot.memberTagSetByRosterId.main["#PLAYER"], true);
    assert.equal(rosterData.rosters.length, 1);
    const processed = clone(rosterData);
    processed.playerMetrics.byTag["#PLAYER"] = {
      identity: { tag: "#PLAYER", name: "Player", discordId: "111" },
      latestSnapshot: { tag: "#PLAYER", name: "Player", trophies: 5000 },
      trophyHistoryDaily: [],
      donationCycles: [],
    };
    processed.rosters[0].title = "Main Processed";
    accumulator.perRoster.push({ rosterId: "main", ok: true, issueCount: 0, issues: [] });
    return { rosterData: processed, pipelineResult: { memberTracking: { capturedPlayers: 1 } } };
  };

  const result = backend.executeAutoRefreshRosterTask_(current, firstRosterTask(tasks), Date.now());
  const warResult = backend.readAutoRefreshRunShard_(runId, "warResults/main");
  const metricResult = backend.readAutoRefreshRunShard_(runId, "metricResults/main");
  const activeRosterShard = backend.decodeFirebaseObjectKeysRecursive_(
    backend.firebaseRequestJson_("activeVersions/run-1/rosters/main", "GET"),
  );
  const activeMetricEntry = backend.decodeFirebaseObjectKeysRecursive_(
    backend.firebaseRequestJson_("activeVersions/run-1/playerMetrics/byTag/" + backend.encodeFirebaseObjectKey_("#PLAYER"), "GET"),
  );
  const linkedIndexEntry = backend.firebaseRequestJson_(
    "activeVersions/run-1/indexes/linkedAccountTags/byDiscordId/111/" + backend.encodeFirebaseObjectKey_("#PLAYER"),
    "GET",
  );

  assert.equal(result.rosterId, "main");
  assert.equal(fetchCalls, 1);
  assert.equal(processCalls, 1);
  assert.equal(rootSourceRosterGets.length, 0);
  assert.equal(warResult.rosterShardWritten, true);
  assert.equal(warResult.rosterSummary.trackingMode, "cwl");
  assert.equal(metricResult.metricsStaged, true);
  assert.equal(metricResult.entryCount, 1);
  assert.equal(metricResult.tags.join(","), "#PLAYER");
  assert.equal(backend.readAutoRefreshRunShard_(runId, "rosterWrites/main").playerTags.join(","), "#PLAYER");
  assert.equal(activeMetricEntry.latestSnapshot.trophies, 5000);
  assert.equal(linkedIndexEntry, true);
  assert.equal(activeRosterShard.title, "Main Processed");
});

test("roster queue shards reuse the CWL coordinator view without league or war refetches", () => {
  const backend = installMemoryFirebase(loadBackend(), {
    events: {
      seasonEvents: {
        currentCwl: { eventId: "cwl-active", type: "cwl" },
        byId: {
          "cwl-active": {
            eventId: "cwl-active",
            type: "cwl",
            status: "open",
            cwlTrackingState: "active",
            cwl: { groups: {} },
          },
        },
      },
    },
  });
  const rawData = buildRosterData();
  rawData.rosters[0].connectedClanTag = "#2LUCULP";
  rawData.rosters[0].main[0].tag = "#8CCVV";
  rawData.playerMetrics.byTag = {
    "#8CCVV": {
      identity: { tag: "#8CCVV", name: "Player" },
      trophyHistoryDaily: [],
      donationCycles: [],
    },
  };
  const data = backend.validateRosterData_(rawData);
  const { current, tasks } = setupQueueRun(backend, data, { rosterIds: ["main"] });
  const leaguegroup = {
    state: "inWar",
    season: "2026-07",
    clans: [{ tag: "#2LUCULP" }, { tag: "#9PYLQG" }],
    rounds: [{ warTags: ["#WAR1"] }],
  };
  const war = {
    state: "inWar",
    startTime: "2026-07-04T20:00:00.000Z",
    endTime: "2026-07-05T20:00:00.000Z",
    clan: {
      tag: "#2LUCULP",
      name: "Turtle",
      stars: 3,
      members: [{ tag: "#8CCVV", name: "Player", attacks: [{ defenderTag: "#BASE", stars: 3, destructionPercentage: 100 }] }],
    },
    opponent: {
      tag: "#9PYLQG",
      name: "Opponent",
      stars: 1,
      members: [{ tag: "#BASE", name: "Base", attacks: [] }],
    },
  };
  backend.cocFetchAllByPathEntries_ = (entriesRaw) => {
    const entries = Array.isArray(entriesRaw) ? entriesRaw : [];
    const dataByKey = {};
    for (const entry of entries) {
      if (entry.path.includes("/currentwar/leaguegroup")) dataByKey[entry.key] = leaguegroup;
      else if (entry.path.includes("/clanwarleagues/wars/")) dataByKey[entry.key] = war;
    }
    return { dataByKey, errorByKey: {}, requestCount: entries.length, batchCount: entries.length ? 1 : 0 };
  };
  const cwlTask = tasks.find((task) => task.type === "cwlCoordinator");
  const cwlResult = backend.executeAutoRefreshCwlCoordinatorTask_(current, cwlTask, Date.now());
  let blockedCwlRequestCount = 0;
  backend.cocFetchAllByPathEntries_ = (entriesRaw) => {
    const entries = Array.isArray(entriesRaw) ? entriesRaw : [];
    if (entries.some((entry) => String(entry.path || "").includes("/currentwar/leaguegroup") || String(entry.path || "").includes("/clanwarleagues/wars/"))) {
      blockedCwlRequestCount += entries.length;
      throw new Error("roster shard should use persisted CWL coordinator view");
    }
    return { dataByKey: {}, errorByKey: {}, requestCount: entries.length, batchCount: entries.length ? 1 : 0 };
  };
  backend.fetchClanMembersSnapshot_ = () => ({
    clanTag: "#2LUCULP",
    members: [{ tag: "#8CCVV", name: "Player", townHallLevel: 16 }],
    metricsMembers: [{ tag: "#8CCVV", name: "Player", trophies: 5000 }],
  });
  backend.processRefreshAllRosterPipelineIntoAccumulator_ = (rosterData, rosterId, options, accumulator) => {
    assert.equal(rosterId, "main");
    assert.equal(options.cwlCoordinatorClanView.clanTag, "#2LUCULP");
    assert.equal(options.cwlCoordinatorClanView.currentWar.clanStars, 3);
    assert.equal(options.cwlCoordinatorClanView.currentWar.opponentStars, 1);
    assert.equal(options.cwlCoordinatorClanView.currentWar.endTime, "2026-07-05T20:00:00.000Z");
    const stats = backend.refreshCwlStatsCore_(rosterData, rosterId, options);
    assert.equal(stats.result.source, "cwlRuntime");
    assert.equal(stats.rosterData.rosters[0].cwlStats.byTag["#8CCVV"].starsTotal, 3);
    assert.deepEqual(
      {
        state: stats.rosterData.rosters[0].cwlStats.currentWar.state,
        clanStars: stats.rosterData.rosters[0].cwlStats.currentWar.clanStars,
        opponentStars: stats.rosterData.rosters[0].cwlStats.currentWar.opponentStars,
        starStandingAvailable: stats.rosterData.rosters[0].cwlStats.currentWar.starStandingAvailable,
      },
      { state: "inwar", clanStars: 3, opponentStars: 1, starStandingAvailable: true },
    );
    accumulator.perRoster.push({ rosterId, ok: true, issueCount: 0, issues: [] });
    return { rosterData: stats.rosterData, pipelineResult: { cwlStats: stats.result } };
  };

  const result = backend.executeAutoRefreshRosterTask_(current, firstRosterTask(tasks), Date.now());

  assert.equal(cwlResult.requestCounts.leagueGroup, 1);
  assert.equal(cwlResult.requestCounts.cwlWar, 1);
  assert.equal(result.rosterId, "main");
  assert.equal(blockedCwlRequestCount, 0);
});

test("roster pipeline does not build a full CWL coordinator when a clan view is supplied", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildRosterData());
  backend.buildCwlCoordinatorResult_ = () => {
    throw new Error("pipeline should use the supplied CWL coordinator clan view");
  };
  const pass = (rosterData) => ({ rosterData, result: {} });
  backend.syncClanRosterPoolCore_ = pass;
  backend.detectAndApplyAutomaticTrackingModeTransition_ = pass;
  backend.syncClanTodayLineupCore_ = pass;
  backend.refreshTrackingStatsCore_ = (rosterData) => ({
    rosterData,
    result: { cwlUnavailable: false, statsUnchanged: false },
  });
  backend.computeBenchSuggestionsCore_ = pass;

  const result = backend.runRosterRefreshPipelineCore_(data, "main", {
    cwlCoordinatorClanView: {
      clanTag: "#CLAN",
      eventId: "cwl-active",
      groupStates: [{ groupId: "group-1", state: "active" }],
      rounds: [],
      currentWar: null,
      aggregateByTag: {},
      settledAggregateByTag: {},
      contributions: [],
      seasonContext: {},
      freshness: { discoveryIncomplete: false },
    },
  });

  assert.equal(result.ok, true);
});

test("legacy roster queue task captures missing shared CWL coordinator before processing", () => {
  const backend = installMemoryFirebase(loadBackend(), buildCurrentCwlEventDb());
  const data = backend.validateRosterData_(buildRosterData());
  const { runId, current, tasks } = setupQueueRun(backend, data, { rosterIds: ["main"] });
  const rosterTask = firstRosterTask(tasks);
  current.taskIds = [rosterTask.taskId];
  current.taskCount = 1;
  current.currentTaskIndex = 0;
  backend.writeAutoRefreshQueueCurrent_(current, false);
  const paths = installCwlFetch(backend, () => buildOneRoundCwlWar({ state: "inWar", stars: 3, destruction: 100 }));
  const originalBuildCwlCoordinatorResult = backend.buildCwlCoordinatorResult_;
  let coordinatorCalls = 0;
  backend.buildCwlCoordinatorResult_ = (...args) => {
    coordinatorCalls++;
    return originalBuildCwlCoordinatorResult(...args);
  };
  const originalFirebaseRequestJson = backend.firebaseRequestJson_;
  const getPaths = [];
  backend.firebaseRequestJson_ = (pathRaw, methodRaw = "GET", payloadRaw, queryParamsRaw) => {
    if (String(methodRaw || "GET").toUpperCase() === "GET") getPaths.push(String(pathRaw || "").replace(/^\/+|\/+$/g, ""));
    return originalFirebaseRequestJson(pathRaw, methodRaw, payloadRaw, queryParamsRaw);
  };
  let clanFetchCalls = 0;
  backend.fetchClanMembersSnapshot_ = () => {
    clanFetchCalls++;
    return {
      clanTag: "#CLAN",
      members: [{ tag: "#PLAYER", name: "Player", townHallLevel: 16 }],
      metricsMembers: [{ tag: "#PLAYER", name: "Player", trophies: 5000 }],
    };
  };
  let pipelineCalls = 0;
  backend.processRefreshAllRosterPipelineIntoAccumulator_ = (rosterData, rosterId, options, accumulator) => {
    pipelineCalls++;
    assert.equal(rosterId, "main");
    assert.equal(options.cwlCoordinatorClanView.clanTag, "#CLAN");
    accumulator.perRoster.push({ rosterId, ok: true, issueCount: 0, issues: [] });
    return {
      rosterData,
      pipelineResult: { memberTracking: { capturedPlayers: 1 } },
    };
  };
	backend.executeAutoRefreshFinalizeTask_ = () => ({ deferred: true, reason: "test-stop-after-roster" });

  const preflight = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });
  const summary = backend.readAutoRefreshCwlCoordinatorSummary_(runId);
  const getPathsBeforeRoster = getPaths.slice();

  assert.equal(preflight.inProgress, true);
	assert.equal(preflight.reason, "test-stop-after-roster");
  assert.equal(pipelineCalls, 1);
  assert.equal(coordinatorCalls, 1);
  assert.equal(clanFetchCalls, 1);
  assert.equal(summary.completed, true);
  assert.equal(summary.capturePhase, "early");
  assert.equal(summary.viewClanTags.includes("#CLAN"), true);
  assert.equal(paths.filter((path) => path.includes("/currentwar/leaguegroup")).length, 1);
  assert.equal(paths.filter((path) => path.includes("/clanwarleagues/wars/")).length, 1);
});

test("roster queue task defers before pipeline when pre-process reads consume the budget", () => {
  const backend = installMemoryFirebase(loadBackend());
  const sourceData = buildRosterData();
  sourceData.rosters[0].trackingMode = "regularWar";
  const { runId, current, tasks } = setupQueueRun(backend, sourceData, { rosterIds: ["main"] });
  let processCalls = 0;
  let clanFetchCalls = 0;
  backend.fetchClanMembersSnapshot_ = () => {
    clanFetchCalls++;
    return {
      clanTag: "#CLAN",
      members: [{ tag: "#PLAYER", name: "Player", townHallLevel: 16 }],
      metricsMembers: [{ tag: "#PLAYER", name: "Player", trophies: 5000 }],
    };
  };
  backend.processRefreshAllRosterPipelineIntoAccumulator_ = () => {
    processCalls++;
    throw new Error("pipeline should not start when the worker budget is already low");
  };

  const result = backend.executeAutoRefreshRosterTask_(
    current,
    firstRosterTask(tasks),
    Date.now() - (270 * 1000) + 1000,
  );

  assert.equal(result.deferred, true);
  assert.equal(result.reason, "beforeRosterPhaseBudget");
  assert.equal(processCalls, 0);
  assert.equal(clanFetchCalls, 0);
  assert.equal(backend.readAutoRefreshPreparedRosterInput_(runId, "main"), null);

  backend.fetchClanMembersSnapshot_ = () => {
    clanFetchCalls++;
    return {
      clanTag: "#CLAN",
      members: [{ tag: "#PLAYER", name: "Player", townHallLevel: 16 }],
      metricsMembers: [{ tag: "#PLAYER", name: "Player", trophies: 5000 }],
    };
  };
  backend.processRefreshAllRosterPipelineIntoAccumulator_ = (rosterData, rosterId, _options, accumulator) => {
    processCalls++;
    accumulator.perRoster.push({ rosterId, ok: true, issueCount: 0, issues: [] });
    return {
      rosterData,
      pipelineResult: { memberTracking: { capturedPlayers: 1 } },
    };
  };

  const retry = backend.executeAutoRefreshRosterTask_(current, firstRosterTask(tasks), Date.now());

  assert.equal(retry.rosterId, "main");
  assert.equal(processCalls, 1);
  assert.equal(clanFetchCalls, 1);
});

test("roster queue task resumes from persisted primary snapshot phase after transient failure", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { runId, current, tasks } = setupQueueRun(backend, buildRosterData(), { rosterIds: ["main"] });
  const originalBatchGet = backend.firebaseBatchGetJson_;
  let sourceBatchReads = 0;
  backend.firebaseBatchGetJson_ = (pathsRaw, optionsRaw) => {
    const paths = Array.isArray(pathsRaw) ? pathsRaw : [];
    if (paths.some((path) => String(path).includes("/source/meta"))) sourceBatchReads++;
    return originalBatchGet(pathsRaw, optionsRaw);
  };
  let clanFetchCalls = 0;
  backend.fetchClanMembersSnapshot_ = () => {
    clanFetchCalls++;
    if (clanFetchCalls === 1) throw Object.assign(new Error("temporary clan timeout"), { statusCode: 500 });
    return {
      clanTag: "#CLAN",
      members: [{ tag: "#PLAYER", name: "Player", townHallLevel: 16 }],
      metricsMembers: [{ tag: "#PLAYER", name: "Player", trophies: 5000 }],
    };
  };
  backend.processRefreshAllRosterPipelineIntoAccumulator_ = (rosterData, rosterId, _options, accumulator) => {
    accumulator.perRoster.push({ rosterId, ok: true, issueCount: 0, issues: [] });
    return {
      rosterData,
      pipelineResult: { memberTracking: { capturedPlayers: 1 } },
    };
  };

  const first = backend.executeAutoRefreshRosterTask_(current, firstRosterTask(tasks), Date.now());
  const stateAfterFailure = backend.readAutoRefreshRosterPhaseState_(runId, "main");
  const preparedAfterFailure = backend.readAutoRefreshPreparedRosterInput_(runId, "main");
  const retry = backend.executeAutoRefreshRosterTask_(current, firstRosterTask(tasks), Date.now());

  assert.equal(first.deferred, true);
  assert.equal(first.reason, "clan-members-snapshot");
  assert.equal(stateAfterFailure.phase, "primarySnapshot");
  assert.equal(stateAfterFailure.attemptByPhase.primarySnapshot, 1);
  assert.equal(preparedAfterFailure.sourceMeta.connectedClanTagByRosterId.main, "#CLAN");
  assert.equal(preparedAfterFailure.sourceRoster, null);
  assert.equal(retry.rosterId, "main");
  assert.equal(clanFetchCalls, 2);
  assert.equal(sourceBatchReads, 1);
});

test("roster queue migrates old prepared inputs back to snapshot collection", () => {
  const backend = installMemoryFirebase(loadBackend());
  const sourceData = buildRosterData();
  const { runId, current, tasks } = setupQueueRun(backend, sourceData, { rosterIds: ["main"] });
  const rosterTask = firstRosterTask(tasks);
  rosterTask.phase = "processSnapshot";
  backend.writeAutoRefreshTask_(runId, rosterTask);
  backend.writeAutoRefreshRunShard_(runId, "rosterInputs/main", {
    rosterId: "main",
    sourceMeta: backend.readAutoRefreshRunShard_(runId, "source/meta"),
    sourceRoster: sourceData.rosters[0],
    sourceOwnership: {},
    clanSnapshot: {
      clanTag: "#CLAN",
      members: [{ tag: "#PLAYER", name: "Player", townHallLevel: 16 }],
      metricsMembers: [{ tag: "#PLAYER", name: "Player", trophies: 5000 }],
    },
    sourceMetricByTag: {},
    sourceSeedByTag: {},
  }, "PUT");
  let clanFetchCalls = 0;
  let sawSnapshotPlan = false;
  backend.fetchClanMembersSnapshot_ = () => {
    clanFetchCalls++;
    return {
      clanTag: "#CLAN",
      members: [{ tag: "#PLAYER", name: "Player", townHallLevel: 16 }],
      metricsMembers: [{ tag: "#PLAYER", name: "Player", trophies: 5000 }],
    };
  };
  backend.processRefreshAllRosterPipelineIntoAccumulator_ = (rosterData, rosterId, options, accumulator) => {
    sawSnapshotPlan = Array.isArray(backend.readAutoRefreshPreparedRosterInput_(runId, "main").metricReadTags) &&
      options.autoRefreshSnapshotMode === true;
    accumulator.perRoster.push({ rosterId, ok: true, issueCount: 0, issues: [] });
    return {
      rosterData,
      pipelineResult: { memberTracking: { capturedPlayers: 1 } },
    };
  };

  const result = backend.executeAutoRefreshRosterTask_(current, rosterTask, Date.now());
  const prepared = backend.readAutoRefreshPreparedRosterInput_(runId, "main");

  assert.equal(result.rosterId, "main");
  assert.equal(clanFetchCalls, 1);
  assert.equal(sawSnapshotPlan, true);
  assert.equal(prepared.sourceRoster, null);
});

test("roster queue resumes metric planning from captured primary snapshot without Clash recollect", () => {
  const backend = installMemoryFirebase(loadBackend());
  const sourceData = buildRosterData();
  const { runId, current, tasks } = setupQueueRun(backend, sourceData, { rosterIds: ["main"] });
  const rosterTask = firstRosterTask(tasks);
  rosterTask.phase = "processSnapshot";
  backend.writeAutoRefreshTask_(runId, rosterTask);
  backend.writeAutoRefreshRunShard_(runId, "rosterInputs/main", {
    rosterId: "main",
    sourceMeta: backend.readAutoRefreshRunShard_(runId, "source/meta"),
    sourceRoster: null,
    sourceOwnership: {},
    clanSnapshot: {
      clanTag: "#CLAN",
      members: [{ tag: "#PLAYER", name: "Player", townHallLevel: 16 }],
      metricsMembers: [{ tag: "#PLAYER", name: "Player", trophies: 5000 }],
    },
    currentRegularWarByClanTag: {},
    currentRegularWarErrorByClanTag: {},
    sourceMetricByTag: {},
    sourceSeedByTag: {},
  }, "PUT");
  let clanFetchCalls = 0;
  backend.fetchClanMembersSnapshot_ = () => {
    clanFetchCalls++;
    throw new Error("captured primary snapshot should be reused");
  };
  backend.processRefreshAllRosterPipelineIntoAccumulator_ = (rosterData, rosterId, _options, accumulator) => {
    accumulator.perRoster.push({ rosterId, ok: true, issueCount: 0, issues: [] });
    return {
      rosterData,
      pipelineResult: { memberTracking: { capturedPlayers: 1 } },
    };
  };

  const result = backend.executeAutoRefreshRosterTask_(current, rosterTask, Date.now());
  const state = backend.readAutoRefreshRosterPhaseState_(runId, "main");
  const prepared = backend.readAutoRefreshPreparedRosterInput_(runId, "main");

  assert.equal(result.rosterId, "main");
  assert.equal(clanFetchCalls, 0);
  assert.equal(state.phase, "completed");
  assert.equal(prepared.sourceRoster, null);
  assert.equal(prepared.metricReadTags.join(","), "#PLAYER");
});

test("roster queue resumes a complete RTDB plan when empty optional snapshot maps were elided", () => {
  const backend = installMemoryFirebase(loadBackend());
  const sourceData = buildRosterData();
  const { runId, current, tasks } = setupQueueRun(backend, sourceData, { rosterIds: ["main"] });
  const rosterTask = firstRosterTask(tasks);
  rosterTask.phase = "processSnapshot";
  backend.writeAutoRefreshTask_(runId, rosterTask);
  const metricEntry = sourceData.playerMetrics.byTag["#PLAYER"];
  backend.writeAutoRefreshRunShard_(runId, "rosterInputs/main", {
    rosterId: "main",
    sourceMeta: backend.readAutoRefreshRunShard_(runId, "source/meta"),
    clanSnapshot: {
      clanTag: "#CLAN",
      members: [{ tag: "#PLAYER", name: "Player", townHallLevel: 16 }],
      metricsMembers: [{ tag: "#PLAYER", name: "Player", trophies: 5000 }],
    },
    metricTags: ["#PLAYER"],
    metricReadTags: ["#PLAYER"],
    seedReadTags: ["#PLAYER"],
    targetSeedByTag: { "#PLAYER": { tag: "#PLAYER", name: "Player" } },
    sourceMetricByTag: { "#PLAYER": metricEntry },
    sourceSeedByTag: { "#PLAYER": { tag: "#PLAYER", name: "Player" } },
    // Firebase omits currentRegularWarByClanTag and
    // currentRegularWarErrorByClanTag when those maps are empty.
  }, "PUT");
  let clanFetchCalls = 0;
  backend.fetchClanMembersSnapshot_ = () => {
    clanFetchCalls++;
    throw new Error("a complete persisted snapshot plan must not be recollected");
  };
  backend.processRefreshAllRosterPipelineIntoAccumulator_ = (rosterData, rosterId, options, accumulator) => {
    assert.equal(options.autoRefreshSnapshotMode, true);
    assert.equal(Object.keys(options.prefetchedCurrentRegularWarByClanTag).length, 0);
    assert.equal(Object.keys(options.prefetchedRegularWarErrorByClanTag).length, 0);
    accumulator.perRoster.push({ rosterId, ok: true, issueCount: 0, issues: [] });
    return { rosterData, pipelineResult: { memberTracking: { capturedPlayers: 1 } } };
  };

  const result = backend.executeAutoRefreshRosterTask_(current, rosterTask, Date.now());
  const state = backend.readAutoRefreshRosterPhaseState_(runId, "main");

  assert.equal(result.rosterId, "main");
  assert.equal(clanFetchCalls, 0);
  assert.equal(state.phase, "completed");
});

test("persisted snapshot markers survive RTDB elision when every optional collection is empty", () => {
  const backend = installMemoryFirebase(loadBackend());
  const sourceData = buildRosterData();
  sourceData.rosterOrder = ["main"];
  sourceData.rosters = [Object.assign({}, sourceData.rosters[0], {
    connectedClanTag: "",
    trackingMode: "none",
    main: [],
    subs: [],
    missing: [],
  })];
  sourceData.playerMetrics.byTag = {};
  const { runId, current, tasks } = setupQueueRun(backend, sourceData, { rosterIds: ["main"] });
  const rosterTask = firstRosterTask(tasks);
  rosterTask.phase = "processSnapshot";
  backend.writeAutoRefreshTask_(runId, rosterTask);

  const written = backend.writeAutoRefreshPreparedRosterInput_(runId, "main", {
    sourceMeta: backend.readAutoRefreshRunShard_(runId, "source/meta"),
    primarySnapshotCaptured: true,
    snapshotPlanBuilt: true,
    clanSnapshot: null,
    currentRegularWarByClanTag: {},
    currentRegularWarErrorByClanTag: {},
    regularWarLogByClanTag: {},
    regularWarLogErrorByClanTag: {},
    metricTags: [],
    metricReadTags: [],
    seedReadTags: [],
    targetSeedByTag: {},
    sourceMetricByTag: {},
    sourceSeedByTag: {},
  });
  assert.equal(written.primarySnapshotCaptured, true);
  assert.equal(written.snapshotPlanBuilt, true);

  // Model Firebase's round trip: empty arrays/maps disappear, while the
  // explicit scalar completion evidence remains.
  const elideEmptyCollections = (value) => {
    if (Array.isArray(value)) {
      const entries = value.map(elideEmptyCollections).filter((entry) => entry !== undefined);
      return entries.length ? entries : undefined;
    }
    if (!value || typeof value !== "object") return value;
    const out = {};
    for (const [key, child] of Object.entries(value)) {
      const normalized = elideEmptyCollections(child);
      if (normalized !== undefined) out[key] = normalized;
    }
    return Object.keys(out).length ? out : undefined;
  };
  const elided = elideEmptyCollections(written);
  backend.writeAutoRefreshRunShard_(runId, "rosterInputs/main", elided, "PUT");
  const persisted = backend.readAutoRefreshPreparedRosterInput_(runId, "main");
  assert.equal(persisted.primarySnapshotCaptured, true);
  assert.equal(persisted.snapshotPlanBuilt, true);
  assert.equal(Object.prototype.hasOwnProperty.call(persisted, "metricReadTags"), false);

  let processCalls = 0;
  backend.processRefreshAllRosterPipelineIntoAccumulator_ = (rosterData, rosterId, options, accumulator) => {
    processCalls++;
    assert.equal(options.autoRefreshSnapshotMode, true);
    accumulator.perRoster.push({ rosterId, ok: true, issueCount: 0, issues: [] });
    return { rosterData, pipelineResult: { memberTracking: { capturedPlayers: 0 } } };
  };

  const result = backend.executeAutoRefreshRosterTask_(current, rosterTask, Date.now());
  const finalState = backend.readAutoRefreshRosterPhaseState_(runId, "main");
  assert.equal(result.rosterId, "main");
  assert.equal(processCalls, 1);
  assert.equal(finalState.phase, "completed");
  assert.equal(finalState.attemptByPhase.primarySnapshot || 0, 0);
  assert.equal(finalState.attemptByPhase.warInputs || 0, 0);
  assert.equal(finalState.attemptByPhase.metricSeedInputs || 0, 0);
  assert.equal(finalState.attemptByPhase.processSnapshot, 1);
});

test("roster queue processing is snapshot-only and defers forbidden live fetches", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { runId, current, tasks } = setupQueueRun(backend, buildRosterData(), { rosterIds: ["main"] });
  let sawSnapshotMode = false;
  let sawPrefetchedClan = false;
  backend.fetchClanMembersSnapshot_ = () => ({
    clanTag: "#CLAN",
    members: [{ tag: "#PLAYER", name: "Player", townHallLevel: 16 }],
    metricsMembers: [{ tag: "#PLAYER", name: "Player", trophies: 5000 }],
  });
  backend.processRefreshAllRosterPipelineIntoAccumulator_ = (rosterData, rosterId, options, accumulator) => {
    sawSnapshotMode = options && options.autoRefreshSnapshotMode === true;
    sawPrefetchedClan = !!(options && options.prefetchedClanSnapshotsByTag && options.prefetchedClanSnapshotsByTag["#CLAN"]);
    try {
      backend.fetchClanMembersSnapshot_("#CLAN");
    } catch (err) {
      accumulator.issues.push({ severity: "error", message: String(err && err.message || err) });
    }
    accumulator.perRoster.push({ rosterId, ok: true, issueCount: 0, issues: [] });
    return {
      rosterData,
      pipelineResult: { memberTracking: { capturedPlayers: 1 } },
    };
  };

  const result = backend.executeAutoRefreshRosterTask_(current, firstRosterTask(tasks), Date.now());

  assert.equal(result.deferred, true);
  assert.equal(result.reason, "forbidden-live-fetch");
  assert.equal(sawSnapshotMode, true);
  assert.equal(sawPrefetchedClan, true);
  assert.equal(backend.firebaseRequestJson_("activeVersions/" + runId + "/rosters/main", "GET"), null);
});

test("roster queue defers forbidden live fetches that escape processing directly", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { runId, current, tasks } = setupQueueRun(backend, buildRosterData(), { rosterIds: ["main"] });
  backend.fetchClanMembersSnapshot_ = () => ({
    clanTag: "#CLAN",
    members: [{ tag: "#PLAYER", name: "Player", townHallLevel: 16 }],
    metricsMembers: [{ tag: "#PLAYER", name: "Player", trophies: 5000 }],
  });
  backend.processRefreshAllRosterPipelineIntoAccumulator_ = () => {
    backend.fetchClanMembersSnapshot_("#CLAN");
  };

  const result = backend.executeAutoRefreshRosterTask_(current, firstRosterTask(tasks), Date.now());
  const state = backend.readAutoRefreshRosterPhaseState_(runId, "main");

  assert.equal(result.deferred, true);
  assert.equal(result.reason, "forbidden-live-fetch");
  assert.equal(state.phase, "processSnapshot");
  assert.match(state.error, /forbidden live fetch/i);
  assert.equal(backend.firebaseRequestJson_("activeVersions/" + runId + "/rosters/main", "GET"), null);
});

test("roster queue reads metric and seed inputs in cursor chunks", () => {
  const backend = installMemoryFirebase(loadBackend());
  const sourceData = buildRosterData();
  const metricTags = Array.from({ length: 30 }, (_, index) => "#P" + String(index + 1).padStart(2, "0"));
  const seedTags = Array.from({ length: 30 }, (_, index) => "#L" + String(index + 1).padStart(2, "0"));
  sourceData.rosters[0].main[0].tag = metricTags[0];
  const { runId, current, tasks } = setupQueueRun(backend, sourceData, { rosterIds: ["main"] });
  const metricChunks = [];
  const seedChunks = [];
  backend.fetchClanMembersSnapshot_ = () => ({
    clanTag: "#CLAN",
    members: seedTags.map((tag) => ({ tag, name: tag, townHallLevel: 16 })),
    metricsMembers: metricTags.map((tag) => ({ tag, name: tag, trophies: 5000 })),
  });
  backend.readAutoRefreshSourceMetricEntriesForTags_ = (_runId, tagsRaw, _sourceVersionId, optionsRaw) => {
    const tags = Array.isArray(tagsRaw) ? tagsRaw : [];
    metricChunks.push(tags.slice());
    assert.equal(optionsRaw.disableFirebaseFallback, true);
    return Object.fromEntries(tags.map((tag) => [tag, { latestSnapshot: { tag, trophies: 5000 } }]));
  };
  backend.readAutoRefreshSourcePlayerSeedEntriesForTags_ = (_runId, tagsRaw, optionsRaw) => {
    const tags = Array.isArray(tagsRaw) ? tagsRaw : [];
    seedChunks.push(tags.slice());
    assert.equal(optionsRaw.disableFirebaseFallback, true);
    return Object.fromEntries(tags.map((tag) => [tag, { tag, name: tag, th: 16 }]));
  };
  backend.processRefreshAllRosterPipelineIntoAccumulator_ = (rosterData, rosterId, _options, accumulator) => {
    accumulator.perRoster.push({ rosterId, ok: true, issueCount: 0, issues: [] });
    return {
      rosterData,
      pipelineResult: { memberTracking: { capturedPlayers: 1 } },
    };
  };

  const result = backend.executeAutoRefreshRosterTask_(current, firstRosterTask(tasks), Date.now());
  const state = backend.readAutoRefreshRosterPhaseState_(runId, "main");

  assert.equal(result.rosterId, "main");
  assert.deepEqual(metricChunks.map((chunk) => chunk.length), [25, 5]);
  assert.deepEqual(seedChunks.map((chunk) => chunk.length), [25, 5]);
  assert.equal(state.phase, "completed");
});

test("roster queue chunk progress does not consume metric seed retry attempts", () => {
  const backend = installMemoryFirebase(loadBackend());
  const sourceData = buildRosterData();
  const metricTags = Array.from({ length: 80 }, (_, index) => "#M" + String(index + 1).padStart(3, "0"));
  const seedTags = Array.from({ length: 80 }, (_, index) => "#S" + String(index + 1).padStart(3, "0"));
  sourceData.rosters[0].main[0].tag = metricTags[0];
  const { runId, current, tasks } = setupQueueRun(backend, sourceData, { rosterIds: ["main"] });
  const metricChunks = [];
  const seedChunks = [];
  let preparedInputReads = 0;
  const originalReadPreparedInput = backend.readAutoRefreshPreparedRosterInput_;
  backend.readAutoRefreshPreparedRosterInput_ = (...args) => {
    preparedInputReads++;
    return originalReadPreparedInput(...args);
  };
  backend.fetchClanMembersSnapshot_ = () => ({
    clanTag: "#CLAN",
    members: seedTags.map((tag) => ({ tag, name: tag, townHallLevel: 16 })),
    metricsMembers: metricTags.map((tag) => ({ tag, name: tag, trophies: 5000 })),
  });
  backend.readAutoRefreshSourceMetricEntriesForTags_ = (_runId, tagsRaw) => {
    const tags = Array.isArray(tagsRaw) ? tagsRaw : [];
    metricChunks.push(tags.slice());
    return Object.fromEntries(tags.map((tag) => [tag, { latestSnapshot: { tag, trophies: 5000 } }]));
  };
  backend.readAutoRefreshSourcePlayerSeedEntriesForTags_ = (_runId, tagsRaw) => {
    const tags = Array.isArray(tagsRaw) ? tagsRaw : [];
    seedChunks.push(tags.slice());
    return Object.fromEntries(tags.map((tag) => [tag, { tag, name: tag, th: 16 }]));
  };
  backend.processRefreshAllRosterPipelineIntoAccumulator_ = (rosterData, rosterId, _options, accumulator) => {
    accumulator.perRoster.push({ rosterId, ok: true, issueCount: 0, issues: [] });
    return {
      rosterData,
      pipelineResult: { memberTracking: { capturedPlayers: 1 } },
    };
  };

  const result = backend.executeAutoRefreshRosterTask_(current, firstRosterTask(tasks), Date.now());
  const state = backend.readAutoRefreshRosterPhaseState_(runId, "main");

  assert.equal(result.rosterId, "main");
  assert.deepEqual(metricChunks.map((chunk) => chunk.length), [25, 25, 25, 5]);
  assert.deepEqual(seedChunks.map((chunk) => chunk.length), [25, 25, 25, 5]);
  assert.equal(preparedInputReads, 1);
  assert.equal(state.phase, "completed");
  assert.equal(state.attemptByPhase.metricSeedInputs, 1);
});

test("roster queue task validates the staged roster shard before writing it", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { current, tasks } = setupQueueRun(backend, buildRosterData(), { rosterIds: ["main"] });
  backend.fetchClanMembersSnapshot_ = () => ({
    clanTag: "#CLAN",
    members: [{ tag: "#PLAYER", name: "Player", townHallLevel: 16 }],
    metricsMembers: [{ tag: "#PLAYER", name: "Player", trophies: 5000 }],
  });
  backend.processRefreshAllRosterPipelineIntoAccumulator_ = (rosterData, rosterId, _options, accumulator) => {
    const processed = clone(rosterData);
    processed.rosters[0].main[0].latestSnapshot = { tag: "#PLAYER", trophies: 5000 };
    accumulator.perRoster.push({ rosterId, ok: true, issueCount: 0, issues: [] });
    return {
      rosterData: processed,
      pipelineResult: { memberTracking: { capturedPlayers: 1 } },
    };
  };

  assert.throws(
    () => backend.executeAutoRefreshRosterTask_(current, firstRosterTask(tasks), Date.now()),
    /metric-like field 'latestSnapshot' is not allowed/,
  );
  assert.equal(backend.firebaseRequestJson_("activeVersions/run-1/rosters/main", "GET"), null);
  assert.equal(backend.readAutoRefreshRunShard_("run-1", "rosterWrites/main"), null);
});

test("queue finalization publishes completed shards through the active version pointer", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildRosterData());
  const { runId, current, tasks } = setupQueueRun(backend, data, {
    rosterIds: ["main", "second"],
    currentTaskIndex: 3,
    processedTasks: 3,
    processedRosters: 2,
  });
  for (const roster of data.rosters) {
    const stagedRoster = clone(roster);
    if (stagedRoster.id === "main") stagedRoster.main[0].tag = "#8CCVV";
    backend.firebaseRequestJson_("activeVersions/run-1/rosters/" + roster.id, "PUT", backend.encodeFirebaseObjectKeysRecursive_(stagedRoster));
    backend.writeAutoRefreshRunShard_(runId, "rosterWrites/" + roster.id, {
      rosterId: roster.id,
      versionId: runId,
      playerTags: backend.collectAutoRefreshRosterPlayerTags_(stagedRoster),
    }, "PUT");
    backend.writeAutoRefreshRunShard_(runId, "warResults/" + roster.id, { rosterId: roster.id, rosterShardWritten: true, issues: [] }, "PUT");
    backend.writeAutoRefreshRunShard_(runId, "metricResults/" + roster.id, { byTag: {}, tags: [] }, "PUT");
  }
  backend.readActiveRosterSnapshot_ = () => ({ rosterData: data, text: JSON.stringify(data) });
  backend.updateActiveRosterDataCaches_ = () => null;
  backend.tryReconcileRegularWarFinalizationTriggerStateValidated_ = () => null;
  backend.tryReconcileCurrentSeasonEventsForAutoRefresh_ = () => null;
  installCloudflareMirrorSuccess(backend);

  const finalizeTask = tasks.find((task) => task.type === "finalize");
  const result = backend.executeAutoRefreshFinalizeTask_(current, finalizeTask, Date.now());
  const publishedVersion = backend.readPublishedActiveVersionId_();
  const manifest = backend.decodeFirebaseObjectKeysRecursive_(backend.firebaseRequestJson_("activeVersions/run-1/manifest", "GET"));
  const activeRosterShard = backend.decodeFirebaseObjectKeysRecursive_(backend.firebaseRequestJson_("activeVersions/run-1/rosters/main", "GET"));
  const linkedIndexManifest = backend.decodeFirebaseObjectKeysRecursive_(backend.firebaseRequestJson_("activeVersions/run-1/indexes/linkedAccountTags/manifest", "GET"));
  const lastJob = backend.decodeFirebaseObjectKeysRecursive_(backend.firebaseRequestJson_("internal/autoRefresh/lastJob", "GET"));

  assert.equal(result.status, "completed");
  assert.equal(publishedVersion, runId);
  assert.equal(manifest.rosterIds.length, 2);
  assert.deepEqual(Array.from(manifest.rosterPlayerTags), ["#8CCVV", "#PLAYER"]);
  assert.equal(linkedIndexManifest.complete, true);
  assert.equal(linkedIndexManifest.versionId, runId);
  assert.equal(activeRosterShard.id, "main");
  assert.deepEqual(playerTags(activeRosterShard.missing), ["#PLAYER"]);
  assert.equal(lastJob.status, "completed");
  assert.equal(backend.readAutoRefreshQueueCurrent_(), null);
  assert.equal(backend.firebaseRequestJson_("internal/autoRefresh/runs/run-1", "GET"), null);
  assert.equal(backend.firebaseRequestJson_("activeVersions/run-1", "GET") !== null, true);
});

test("queue finalization completes without waiting for Cloudflare public data", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildRosterData());
  const { runId, current, tasks } = setupQueueRun(backend, data, {
    rosterIds: ["main"],
    currentTaskIndex: 2,
    processedTasks: 2,
    processedRosters: 1,
  });
  backend.firebaseRequestJson_("activeVersions/run-1/rosters/main", "PUT", backend.encodeFirebaseObjectKeysRecursive_(data.rosters[0]));
  backend.writeAutoRefreshRunShard_(runId, "rosterWrites/main", { rosterId: "main", versionId: runId }, "PUT");
  backend.writeAutoRefreshRunShard_(runId, "warResults/main", { rosterId: "main", rosterShardWritten: true, issues: [] }, "PUT");
  backend.writeAutoRefreshRunShard_(runId, "metricResults/main", { byTag: {}, tags: [] }, "PUT");
  backend.readActiveRosterSnapshot_ = () => ({ rosterData: data, text: JSON.stringify(data) });
  backend.updateActiveRosterDataCaches_ = () => null;
  backend.tryReconcileRegularWarFinalizationTriggerStateValidated_ = () => null;
  backend.tryReconcileCurrentSeasonEventsForAutoRefresh_ = () => null;
  backend.publishCloudflarePublicDataSnapshot_ = () => ({
    ok: true,
    active: {
      ok: true,
      versionId: runId,
      publicResult: { ok: true, putCount: 6 },
      botResult: { ok: true, putCount: 4 },
    },
    cwlLeagueSignups: { ok: true, putCount: 1 },
    seasonEvents: { ok: true, putCount: 3, deleteCount: 1 },
  });
  backend.verifyCloudflarePublicActiveVersionId_ = () => ({
    ok: false,
    expectedVersionId: runId,
    actualVersionId: "old-version",
    error: "Cloudflare active version pointer mismatch.",
  });
  const finalizeTask = tasks.find((task) => task.type === "finalize");

  const result = backend.executeAutoRefreshFinalizeTask_(current, finalizeTask, Date.now());
  const queue = backend.readAutoRefreshQueueCurrent_();

  assert.equal(result.status, "completed");
  assert.equal(backend.readPublishedActiveVersionId_(), runId);
  assert.equal(queue, null);
  assert.equal(backend.__properties.get("AUTO_REFRESH_LAST_RUN_STATUS"), "ok");
  assert.equal(backend.firebaseRequestJson_("internal/autoRefresh/runs/run-1", "GET"), null);
  assert.equal(backend.firebaseRequestJson_("internal/autoRefresh/lastJob", "GET") !== null, true);
});

test("staged queue finalization does not gate canonical completion on side-phase verification", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildRosterData());
  const { runId, current, tasks } = setupQueueRun(backend, data, {
    rosterIds: ["main"],
    currentTaskIndex: 2,
    processedTasks: 2,
    processedRosters: 1,
    sourceVersionId: "source-1",
  });
  backend.firebaseRequestJson_("activePublished/currentVersionId", "PUT", "source-1");
  stageCompletedRosterOutputs(backend, runId, data, ["main"]);
  backend.readActiveRosterSnapshot_ = () => {
    throw new Error("staged finalization should not read the full active payload");
  };
  backend.runAutoRefreshRequiredFinalPhases_ = () => ({ ok: true, status: "skipped" });
  const finalizeTask = tasks.find((task) => task.type === "finalize");

  const result = backend.executeAutoRefreshFinalizeTask_(current, finalizeTask, Date.now());
  const queue = backend.readAutoRefreshQueueCurrent_();

	assert.equal(result.status, "completed");
  assert.equal(backend.readPublishedActiveVersionId_(), runId);
	assert.equal(queue, null);
	assert.equal(backend.firebaseRequestJson_("internal/autoRefresh/runs/run-1", "GET"), null);
	assert.equal(backend.firebaseRequestJson_("internal/autoRefresh/lastJob", "GET") !== null, true);
	assert.equal(backend.__triggers.filter((trigger) => trigger.handler === "autoRefreshWorkerTick").length, 0);
});

test("scheduled refresh keeps clanless accounts and refuses to publish an incomplete copy", () => {
  const backend = installMemoryFirebase(loadBackend());
  const source = buildRosterData();
  source.rosters = [source.rosters[0]];
  source.rosterOrder = ["main"];
  const discordId = "1234567890123456789";
  const tags = ["#8CCVV", "#9PYLQG"];
  for (const tag of tags) {
    source.playerMetrics.byTag[tag] = {
      identity: { tag, discordId, discordUsername: "imported.user", discordSource: "discord-xlsx-import" },
    };
  }
  backend.writeActiveRosterVersionShards_("source-1", source, { publish: true });
  const copiedEntries = backend.firebaseRequestJson_("activeVersions/source-1/playerMetrics/byTag", "GET");
  const lightweightSource = clone(source);
  delete lightweightSource.playerMetrics;
  const { runId, current, tasks } = setupQueueRun(backend, lightweightSource, {
    sourceVersionId: "source-1",
    metricCopyKeys: Object.keys(copiedEntries),
    processedRosters: 1,
  });
  installMetricRangeResponse(backend, copiedEntries);
  backend.executeAutoRefreshMetricCopyTask_(current, tasks.find((task) => task.type === "metricCopy"), Date.now());
  stageCompletedRosterOutputs(backend, runId, source);
  backend.runAutoRefreshRequiredFinalPhases_ = () => ({ ok: true, status: "skipped" });
  const finalizeTask = tasks.find((task) => task.type === "finalize");

  const encodedTag = backend.encodeFirebaseObjectKey_(tags[0]);
  const targetPath = "activeVersions/" + runId + "/playerMetrics/byTag/";
  backend.firebaseRequestJson_(targetPath + encodedTag, "DELETE");
  backend.firebaseRequestJson_(targetPath + backend.encodeFirebaseObjectKey_("#2GRRR"), "PUT", {
    identity: { tag: "#2GRRR" },
    latestSnapshot: { tag: "#2GRRR", trophies: 1000 },
  });
  assert.throws(
    () => backend.executeAutoRefreshFinalizeTask_(current, finalizeTask, Date.now()),
    /missing copied metrics records in the new version \(1\)/,
  );
  assert.equal(backend.readPublishedActiveVersionId_(), "source-1");

  backend.firebaseRequestJson_(targetPath + encodedTag, "PUT", copiedEntries[encodedTag]);
  const result = backend.executeAutoRefreshFinalizeTask_(current, finalizeTask, Date.now());
  assert.equal(result.status, "completed");
  assert.equal(backend.readPublishedActiveVersionId_(), runId);
  const accounts = backend.readSeasonEventLinkedAccountsForDiscordUser_({ id: discordId, username: "imported.user" });
  assert.deepEqual(Array.from(accounts, (account) => account.tag).sort(), tags);
});

test("queue finalization uses source version guard without reading the active payload", () => {
  const backend = installMemoryFirebase(loadBackend());
  backend.__properties.set("AUTO_REFRESH_ENABLED", "true");
  const data = backend.validateRosterData_(buildRosterData());
  const { runId, current, tasks } = setupQueueRun(backend, data, {
    rosterIds: ["main"],
    currentTaskIndex: 2,
    processedTasks: 2,
    processedRosters: 1,
    sourceVersionId: "source-1",
  });
  backend.firebaseRequestJson_("activePublished/currentVersionId", "PUT", "source-1");
  backend.firebaseRequestJson_("activeVersions/run-1/rosters/main", "PUT", backend.encodeFirebaseObjectKeysRecursive_(data.rosters[0]));
  backend.writeAutoRefreshRunShard_(runId, "rosterWrites/main", { rosterId: "main", versionId: runId, playerTags: ["#PLAYER"] }, "PUT");
  const dueAt = "2030-01-01T18:02:00.000Z";
  backend.writeAutoRefreshRunShard_(runId, "warResults/main", {
    rosterId: "main", rosterShardWritten: true, issues: [], regularWarFinalizationDueAt: dueAt,
  }, "PUT");
  backend.writeAutoRefreshRunShard_(runId, "metricResults/main", { byTag: {}, tags: [] }, "PUT");
  let activePayloadReads = 0;
  let targetRosterReads = 0;
  const originalFirebaseRequestJson = backend.firebaseRequestJson_;
  backend.firebaseRequestJson_ = (pathRaw, methodRaw = "GET", payloadRaw, queryParamsRaw) => {
    const path = String(pathRaw || "").replace(/^\/+|\/+$/g, "");
    const method = String(methodRaw || "GET").toUpperCase();
    if (method === "GET" && path === "activeVersions/run-1/rosters/main") {
      targetRosterReads++;
      throw new Error("finalization should not read target roster shards in staged metrics mode");
    }
    if (method === "GET" && path === "internal/autoRefresh/runs/run-1/metricResults/main/byTag") {
      throw new Error("finalization should not read full metric result payloads");
    }
    return originalFirebaseRequestJson(pathRaw, methodRaw, payloadRaw, queryParamsRaw);
  };
  backend.readActiveRosterSnapshot_ = () => {
    activePayloadReads++;
    throw new Error("finalization should not read the active payload");
  };
  backend.updateActiveRosterDataCaches_ = () => null;
  backend.tryReconcileRegularWarFinalizationTriggerStateValidated_ = () => null;
  backend.tryReconcileCurrentSeasonEventsForAutoRefresh_ = () => null;
  installCloudflareMirrorSuccess(backend);
  const finalizeTask = tasks.find((task) => task.type === "finalize");

  const result = backend.executeAutoRefreshFinalizeTask_(current, finalizeTask, Date.now());

  assert.equal(result.status, "completed");
  assert.equal(activePayloadReads, 0);
  assert.equal(targetRosterReads, 0);
  assert.equal(backend.readPublishedActiveVersionId_(), runId);
  assert.equal(backend.__properties.get("REGULAR_WAR_FINALIZATION_TRIGGER_AT"), dueAt);
  assert.equal(backend.__triggers.filter(trigger => trigger.handler === "regularWarFinalizationTick").length, 1);
});

test("queue finalization refreshes a waiting CWL season event from staged source metadata", () => {
  const backend = installMemoryFirebase(loadBackend(), {
    events: {
      seasonEvents: {
        currentCwl: { eventId: "cwl-waiting", type: "cwl" },
        byId: {
          "cwl-waiting": {
            eventId: "cwl-waiting",
            type: "cwl",
            status: "open",
            visibility: "public",
            signupsOpen: true,
            startsAt: "",
            endsAt: "",
            cwlTrackingState: "waiting",
            cwl: { groups: {} },
            participantsByDiscordId: {
              "100": {
                discordId: "100",
                discordUsername: "alpha",
                discordDisplayName: "Alpha",
                status: "signed_up",
                accounts: [{ tag: "#PLAYER", name: "Player" }],
              },
            },
          },
        },
      },
    },
  });
  const data = backend.validateRosterData_(buildRosterData());
  const { runId, current, tasks } = setupQueueRun(backend, data, {
    rosterIds: ["main"],
    currentTaskIndex: 2,
    processedTasks: 2,
    processedRosters: 1,
    sourceVersionId: "source-1",
  });
  backend.firebaseRequestJson_("activePublished/currentVersionId", "PUT", "source-1");
  const publishedRoster = { ...data.rosters[0], subs: [{ slot: 1, name: "New Sub", tag: "#9PYLQG", th: 16, notes: [] }] };
  backend.firebaseRequestJson_(`activeVersions/${runId}/rosters/main`, "PUT", backend.encodeFirebaseObjectKeysRecursive_(publishedRoster));
  backend.writeAutoRefreshRunShard_(runId, "rosterWrites/main", { rosterId: "main", versionId: runId, playerTags: ["#PLAYER", "#9PYLQG"] }, "PUT");
  backend.writeAutoRefreshRunShard_(runId, "warResults/main", { rosterId: "main", rosterShardWritten: true, issues: [] }, "PUT");
  backend.writeAutoRefreshRunShard_(runId, "metricResults/main", { metricResultMode: "activeVersionPatches", metricsStaged: true, tags: [] }, "PUT");
  const leaguegroup = {
    state: "inWar",
    season: "2026-07",
    clans: [{ tag: "#CLAN", name: "Main", warLeague: { name: "Champion I" } }, { tag: "#OPP", name: "Opponent" }],
    rounds: [{ warTags: ["#WAR1"] }],
  };
  const war = {
    state: "inWar",
    startTime: "2026-07-04T20:00:00.000Z",
    endTime: "2026-07-05T20:00:00.000Z",
    clan: {
      tag: "#CLAN",
      members: [{ tag: "#PLAYER", name: "Player", attacks: [{ defenderTag: "#BASE", stars: 3, destructionPercentage: 100 }] }],
    },
    opponent: {
      tag: "#OPP",
      members: [{ tag: "#BASE", name: "Base", attacks: [] }],
    },
  };
  const paths = [];
  backend.cocFetchAllByPathEntries_ = (entriesRaw) => {
    const entries = Array.isArray(entriesRaw) ? entriesRaw : [];
    const dataByKey = {};
    const errorByKey = {};
    for (const entry of entries) {
      paths.push(entry.path);
      if (entry.path.endsWith("/members")) dataByKey[entry.key] = { items: [] };
      else if (entry.path.includes("/currentwar/leaguegroup")) dataByKey[entry.key] = leaguegroup;
      else if (entry.path.includes("/clanwarleagues/wars/")) dataByKey[entry.key] = war;
      else if (entry.path.endsWith("/currentwar")) errorByKey[entry.key] = Object.assign(new Error("not in war"), { statusCode: 404 });
    }
    return { dataByKey, errorByKey, requestCount: entries.length, batchCount: entries.length ? 1 : 0 };
  };
  backend.readActiveRosterSnapshot_ = () => {
    throw new Error("staged CWL event refresh should not read the full active payload");
  };
  backend.tryReconcileRegularWarFinalizationTriggerStateValidated_ = () => null;
  backend.tryReconcileCurrentSeasonEventsForAutoRefresh_ = () => null;
  installCloudflareMirrorSuccess(backend);
  const cwlTask = tasks.find((task) => task.type === "cwlCoordinator");
  const cwlResult = backend.executeAutoRefreshCwlCoordinatorTask_(current, cwlTask, Date.now());
  assert.equal(cwlResult.requestCounts.leagueGroup, 1);
  assert.equal(cwlResult.requestCounts.cwlWar, 1);
  assert.equal(paths.filter((path) => path.includes("/currentwar/leaguegroup")).length, 1);
  assert.equal(paths.filter((path) => path.includes("/clanwarleagues/wars/")).length, 1);
  paths.length = 0;
  const finalizeTask = tasks.find((task) => task.type === "finalize");

  const result = backend.executeAutoRefreshFinalizeTask_(current, finalizeTask, Date.now());
  const event = backend.readSeasonEventById_("cwl-waiting");
  const live = backend.readCwlSeasonEventAggregate_("cwl-waiting", "live");
  const leaderboard = backend.buildSeasonEventLeaderboard_(event, data, { nowIso: "2026-07-05T00:00:00.000Z" });
  const lastJob = backend.decodeFirebaseObjectKeysRecursive_(backend.firebaseRequestJson_("internal/autoRefresh/lastJob", "GET"));

  assert.equal(result.status, "completed");
  assert.equal(event.cwlTrackingState, "active", JSON.stringify({ result, event, summary: backend.readAutoRefreshCwlCoordinatorSummary_(runId) }));
  assert.equal(event.startsAt, "2026-07-04T20:00:00.000Z");
  assert.equal(event.endsAt, "2026-07-05T20:00:00.000Z");
  assert.deepEqual(Array.from(event.cwl.target.eligibleAccountTags), ["#PLAYER", "#9PYLQG"]);
  assert.equal(event.activeParticipantCount || backend.summarizeSeasonEvent_(event).activeParticipantCount, 1);
  assert.equal(live.byTag["#PLAYER"].starsTotal, 3);
  assert.equal(JSON.stringify(live.rankedTags), JSON.stringify(["#PLAYER"]));
  assert.equal(leaderboard.event.activeParticipantCount, 1);
  assert.equal(leaderboard.leaderboard.length, 1);
  assert.equal(leaderboard.leaderboard[0].tag, "#PLAYER");
  assert.equal(lastJob.cwlSeasonEventRefresh.status, "active");
  assert.equal(lastJob.cwlSeasonEventRefresh.requestCounts.leagueGroup, 1);
  assert.equal(lastJob.cwlSeasonEventRefresh.requestCounts.cwlWar, 1);
  assert.equal(paths.filter((path) => path.includes("/currentwar/leaguegroup")).length, 1);
  assert.equal(paths.filter((path) => path.includes("/clanwarleagues/wars/")).length, 1);
  assert.equal(lastJob.cwlFinalCoordinatorCapture.status, "captured");
});

test("queue finalization recaptures CWL after roster processing and publishes the latest aggregate once", () => {
  const backend = installMemoryFirebase(loadBackend(), buildCurrentCwlEventDb());
  const data = backend.validateRosterData_(buildRosterData());
  const { runId, current, tasks } = setupQueueRun(backend, data, {
    rosterIds: ["main"],
    currentTaskIndex: 3,
    processedTasks: 3,
    processedRosters: 1,
    sourceVersionId: "source-1",
  });
  backend.firebaseRequestJson_("activePublished/currentVersionId", "PUT", "source-1");
  stageCompletedRosterOutputs(backend, runId, data, ["main"]);
  let war = buildOneRoundCwlWar({ state: "inWar", stars: 1, destruction: 40 });
  installCwlFetch(backend, () => war);
  backend.readActiveRosterSnapshot_ = () => {
    throw new Error("late CWL finalization should not read the full active payload");
  };
  backend.tryReconcileRegularWarFinalizationTriggerStateValidated_ = () => null;
  backend.tryReconcileCurrentSeasonEventsForAutoRefresh_ = () => null;
  let publishCalls = 0;
  backend.publishCloudflarePublicDataSnapshot_ = () => {
    publishCalls++;
    const versionId = backend.readPublishedActiveVersionId_();
    return {
      ok: true,
      active: { ok: true, versionId, publicResult: { ok: true, putCount: 6 }, botResult: { ok: true, putCount: 4 } },
      cwlLeagueSignups: { ok: true, putCount: 1 },
      seasonEvents: { ok: true, putCount: 3, deleteCount: 0 },
    };
  };
  backend.verifyCloudflarePublicActiveVersionId_ = (versionId) => ({ ok: true, statusCode: 200, expectedVersionId: versionId, actualVersionId: versionId });
  backend.executeAutoRefreshCwlCoordinatorTask_(current, tasks.find((task) => task.type === "cwlCoordinator"), Date.now());
  const earlySummary = backend.readAutoRefreshRunShard_(runId, "cwl/summary");
  war = buildOneRoundCwlWar({ state: "inWar", stars: 3, destruction: 100 });

  const result = backend.executeAutoRefreshFinalizeTask_(current, tasks.find((task) => task.type === "finalize"), Date.now());
  const live = backend.readCwlSeasonEventAggregate_("cwl-active", "live");
  const lastJob = backend.decodeFirebaseObjectKeysRecursive_(backend.firebaseRequestJson_("internal/autoRefresh/lastJob", "GET"));

  assert.equal(result.status, "completed");
  assert.equal(publishCalls, 0);
  assert.equal(live.byTag["#PLAYER"].starsTotal, 3);
  assert.notEqual(live.hash, earlySummary.aggregateHash);
  assert.equal(lastJob.cwlFinalCoordinatorCapture.status, "captured");
  assert.equal(lastJob.cwlFinalCoordinatorCapture.aggregateHash, live.hash);
});

test("queue finalization forces final CWL capture for runs without the new task", () => {
  const backend = installMemoryFirebase(loadBackend(), buildCurrentCwlEventDb());
  const data = backend.validateRosterData_(buildRosterData());
  const { runId, current, tasks } = setupQueueRun(backend, data, {
    rosterIds: ["main"],
    currentTaskIndex: 2,
    processedTasks: 2,
    processedRosters: 1,
    sourceVersionId: "source-1",
  });
  backend.firebaseRequestJson_("activePublished/currentVersionId", "PUT", "source-1");
  stageCompletedRosterOutputs(backend, runId, data, ["main"]);
  const legacyTaskIds = current.taskIds.filter((taskId) => backend.readAutoRefreshTask_(runId, taskId).type !== "cwlFinalCoordinator");
  current.taskIds = legacyTaskIds;
  current.taskCount = legacyTaskIds.length;
  current.currentTaskIndex = legacyTaskIds.findIndex((taskId) => backend.readAutoRefreshTask_(runId, taskId).type === "finalize");
  backend.writeAutoRefreshQueueCurrent_(current, false);
  const paths = installCwlFetch(backend, () => buildOneRoundCwlWar({ state: "inWar", stars: 2, destruction: 90 }));
  backend.readActiveRosterSnapshot_ = () => {
    throw new Error("legacy finalization should use source metadata and run shards");
  };
  backend.tryReconcileRegularWarFinalizationTriggerStateValidated_ = () => null;
  backend.tryReconcileCurrentSeasonEventsForAutoRefresh_ = () => null;
  installCloudflareMirrorSuccess(backend);

  const result = backend.executeAutoRefreshFinalizeTask_(current, tasks.find((task) => task.type === "finalize"), Date.now());
  const lastJob = backend.decodeFirebaseObjectKeysRecursive_(backend.firebaseRequestJson_("internal/autoRefresh/lastJob", "GET"));

  assert.equal(result.status, "completed");
  assert.equal(lastJob.cwlFinalCoordinatorCapture.status, "captured");
  assert.equal(paths.filter((path) => path.includes("/currentwar/leaguegroup")).length, 1);
  assert.equal(paths.filter((path) => path.includes("/clanwarleagues/wars/")).length, 1);
});

test("queue worker records final CWL capture without a standalone main-queue continuation", () => {
  const backend = installMemoryFirebase(loadBackend(), buildCurrentCwlEventDb());
  const data = backend.validateRosterData_(buildRosterData());
  const { runId, current, tasks } = setupQueueRun(backend, data, {
    rosterIds: ["main"],
    sourceVersionId: "source-1",
  });
  backend.firebaseRequestJson_("activePublished/currentVersionId", "PUT", "source-1");
  stageCompletedRosterOutputs(backend, runId, data, ["main"]);
  const finalizeTask = tasks.find((task) => task.type === "finalize");
  current.taskIds = [finalizeTask.taskId];
  current.taskCount = 1;
  current.currentTaskIndex = 0;
  current.processedTasks = 0;
  current.processedRosters = 1;
  backend.writeAutoRefreshQueueCurrent_(current, false);
  installCwlFetch(backend, () => buildOneRoundCwlWar({ state: "inWar", stars: 2, destruction: 90 }));
  let publishCalls = 0;
  backend.publishCloudflarePublicDataSnapshot_ = () => {
    publishCalls++;
    return { ok: true };
  };

  const result = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });
	const lastJob = backend.decodeFirebaseObjectKeysRecursive_(backend.firebaseRequestJson_("internal/autoRefresh/lastJob", "GET"));
  const updatedCurrent = backend.readAutoRefreshQueueCurrent_();

	assert.equal(result.status, "completed");
	assert.equal(lastJob.cwlFinalCoordinatorCapture.status, "reused");
	assert.equal(updatedCurrent, null);
	assert.equal(backend.__triggers.filter((trigger) => trigger.handler === "autoRefreshWorkerTick").length, 0);
  assert.equal(publishCalls, 0);
});

test("final CWL capture freshness uses persisted write time after slow collection", () => {
  const backend = loadBackend();
  const nowMs = Date.parse("2026-05-25T12:04:00.000Z");
  const summary = {
    completed: true,
    finalCapture: true,
    eventId: "cwl-active",
    capturedAt: "2026-05-25T11:56:00.000Z",
    writtenAt: "2026-05-25T12:00:30.000Z",
  };

  assert.equal(
    backend.isAutoRefreshFinalCwlCoordinatorSummaryFresh_(summary, { eventId: "cwl-active" }, nowMs),
    true,
  );
  assert.equal(
    backend.isAutoRefreshFinalCwlCoordinatorSummaryFresh_(
      Object.assign({}, summary, { writtenAt: "2026-05-25T11:53:30.000Z" }),
      { eventId: "cwl-active" },
      nowMs,
    ),
    false,
  );
});

test("regular-war-only final phases publish canonically and defer stale CWL to independent recovery", () => {
  const backend = installMemoryFirebase(loadBackend());
  backend.getCurrentCwlSeasonEventRefreshNeed_ = () => ({ needsCwl: true, eventId: "cwl-stale" });
  let coordinatorCalls = 0;
  backend.buildCwlCoordinatorResult_ = () => {
    coordinatorCalls++;
    throw new Error("regular-war finalization must not collect CWL");
  };
  backend.ensureAutoRefreshCloudflarePublicDataPublished_ = (_current, label) => ({
    ok: true,
    status: "queued",
    summary: { ok: true, status: "queued", versionId: "run-regular", label },
  });
  backend.tryReconcileCurrentSeasonEventsForAutoRefresh_ = () => null;
  const current = {
    runId: "run-regular",
    kind: "auto-refresh-queue",
    status: "finalizing",
    cwlSideWorkEnabled: false,
    rosterIds: ["main"],
    taskIds: ["finalize"],
    taskCount: 1,
  };

  const result = backend.runAutoRefreshRequiredFinalPhases_(current, null, "complete", Date.now());
  const scope = backend.buildCwlRuntimeRecoveryScope_("cwl-stale");
  const marker = backend.readRuntimeRecoveryMarker_();

  assert.equal(result.ok, true);
  assert.equal(result.cloudflarePublicDataPublish.status, "queued");
  assert.equal(result.cwlFinalCoordinatorCapture.status, "deferred");
  assert.equal(result.cwlFinalCoordinatorCapture.reason, "regular-war-only-run");
  assert.equal(result.cwlFinalOutcome.retryPending, true);
  assert.equal(coordinatorCalls, 0);
  assert.ok(marker.scopes[scope]);
});

test("a deferred final capture schedules independent recovery for every current CWL roster event", () => {
  const backend = installMemoryFirebase(loadBackend());
  backend.getCurrentCwlSeasonEventRefreshNeed_ = () => ({
    needsCwl: true,
    eventId: "cwl-main",
    events: [
      { eventId: "cwl-main", rosterId: "main" },
      { eventId: "cwl-second", rosterId: "second" },
    ],
  });
  backend.ensureAutoRefreshCloudflarePublicDataPublished_ = (_current, label) => ({
    ok: true,
    status: "queued",
    summary: { ok: true, status: "queued", versionId: "run-multi-deferred", label },
  });
  backend.tryReconcileCurrentSeasonEventsForAutoRefresh_ = () => null;

  const result = backend.runAutoRefreshRequiredFinalPhases_({
    runId: "run-multi-deferred",
    kind: "auto-refresh-queue",
    status: "finalizing",
    cwlSideWorkEnabled: false,
    rosterIds: ["main", "second"],
    taskIds: ["finalize"],
    taskCount: 1,
  }, null, "complete", Date.now());
  const marker = backend.readRuntimeRecoveryMarker_();

  assert.deepEqual(clone(result.cwlSeasonEventRefresh.eventIds), ["cwl-main", "cwl-second"]);
  assert.deepEqual(clone(result.cwlFinalOutcome.eventOutcomes.map((outcome) => outcome.eventId)), ["cwl-main", "cwl-second"]);
  assert.equal(result.cwlFinalOutcome.eventOutcomes.every((outcome) => outcome.status === "deferred"), true);
  assert.ok(marker.scopes[backend.buildCwlRuntimeRecoveryScope_("cwl-main")]);
  assert.ok(marker.scopes[backend.buildCwlRuntimeRecoveryScope_("cwl-second")]);
});

test("a failed secondary CWL refresh does not poison the successful primary event outcome", () => {
  const backend = installMemoryFirebase(loadBackend());
  backend.ensureAutoRefreshCloudflarePublicDataPublished_ = (_current, label) => ({
    ok: true,
    status: "queued",
    summary: { ok: true, status: "queued", versionId: "run-multi-mixed", label },
  });
  backend.ensureAutoRefreshFinalCwlCoordinatorCapture_ = () => ({
    ok: true,
    status: "captured",
    eventId: "cwl-main",
    aggregateOk: true,
    aggregateHash: "main-hash",
  });
  backend.refreshCwlSeasonEventForAutoRefreshQueue_ = () => ({
    ok: false,
    status: "partial-error",
    eventId: "cwl-main",
    eventIds: ["cwl-main", "cwl-second"],
    results: [
      { ok: true, status: "active", eventId: "cwl-main", aggregateHash: "main-hash" },
      { ok: false, status: "stale", eventId: "cwl-second", reason: "second-roster-fetch-failed" },
    ],
  });
  backend.tryReconcileCurrentSeasonEventsForAutoRefresh_ = () => null;

  const result = backend.runAutoRefreshRequiredFinalPhases_({
    runId: "run-multi-mixed",
    kind: "auto-refresh-queue",
    status: "finalizing",
    cwlSideWorkEnabled: true,
    rosterIds: ["main", "second"],
    taskIds: ["finalize"],
    taskCount: 1,
  }, null, "complete", Date.now());
  const outcomes = Object.fromEntries(result.cwlFinalOutcome.eventOutcomes.map((outcome) => [outcome.eventId, outcome]));
  const marker = backend.readRuntimeRecoveryMarker_();

  assert.equal(result.cwlFinalCoordinatorCapture.aggregateOk, true);
  assert.equal(outcomes["cwl-main"].status, "successful");
  assert.equal(outcomes["cwl-main"].retryPending, false);
  assert.equal(outcomes["cwl-second"].status, "stale");
  assert.equal(outcomes["cwl-second"].retryPending, true);
  assert.equal(marker.scopes[backend.buildCwlRuntimeRecoveryScope_("cwl-main")], undefined);
  assert.ok(marker.scopes[backend.buildCwlRuntimeRecoveryScope_("cwl-second")]);
});

test("multi-event finalization acknowledges every completed CWL runtime", () => {
  const backend = loadBackend();
  const acknowledged = [];
  backend.ackAutoRefreshFinalizedCwlRuntimeBestEffort_ = (eventId, _rosterData, runId) => {
    acknowledged.push({ eventId, runId });
    return { ok: true, source: "test", eventId };
  };

  const result = backend.ackAutoRefreshCompletedCwlRuntimesBestEffort_({
    ok: true,
    status: "multiple-refreshed",
    results: [
      { ok: true, status: "completed", eventId: "cwl-main" },
      { ok: true, status: "active", eventId: "cwl-second" },
      { ok: true, status: "completed", eventId: "cwl-third" },
    ],
  }, { rosters: [] }, "run-multi-ack");

  assert.equal(result.ok, true);
  assert.deepEqual(acknowledged, [
    { eventId: "cwl-main", runId: "run-multi-ack" },
    { eventId: "cwl-third", runId: "run-multi-ack" },
  ]);
});

test("regular-war-only final phases do not create recovery when no CWL event needs work", () => {
  const backend = installMemoryFirebase(loadBackend());
  backend.getCurrentCwlSeasonEventRefreshNeed_ = () => ({ needsCwl: false });
  backend.ensureAutoRefreshCloudflarePublicDataPublished_ = (_current, label) => ({
    ok: true,
    status: "queued",
    summary: { ok: true, status: "queued", versionId: "run-regular-idle", label },
  });
  backend.tryReconcileCurrentSeasonEventsForAutoRefresh_ = () => null;

  const result = backend.runAutoRefreshRequiredFinalPhases_({
    runId: "run-regular-idle",
    kind: "auto-refresh-queue",
    status: "finalizing",
    cwlSideWorkEnabled: false,
    rosterIds: ["main"],
    taskIds: ["finalize"],
    taskCount: 1,
  }, null, "complete", Date.now());

  assert.equal(result.ok, true);
  assert.equal(result.cloudflarePublicDataPublish.status, "queued");
  assert.equal(result.cwlFinalCoordinatorCapture.status, "no-current-cwl-event");
  assert.equal(result.cwlFinalOutcome.retryPending, false);
  assert.deepEqual(clone(backend.readRuntimeRecoveryMarker_().scopes), {});
  assert.equal(backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "cwlSeasonEventRecoveryTick").length, 0);
});

test("queue finalization records failed final CWL refresh and completes the canonical run", () => {
  const initial = buildCurrentCwlEventDb();
  initial.events.seasonEvents.byId["cwl-active"].cwl.groups = {
    "grp-existing": { groupId: "grp-existing", clanTags: ["#CLAN"], warTags: ["#WAR1"], expectedRounds: 1 },
  };
  const backend = installMemoryFirebase(loadBackend(), initial);
  const data = backend.validateRosterData_(buildRosterData());
  const { runId, current, tasks } = setupQueueRun(backend, data, {
    rosterIds: ["main"],
    currentTaskIndex: 3,
    processedTasks: 3,
    processedRosters: 1,
    sourceVersionId: "source-1",
  });
  backend.firebaseRequestJson_("activePublished/currentVersionId", "PUT", "source-1");
  stageCompletedRosterOutputs(backend, runId, data, ["main"]);
  installCwlFetch(backend, () => buildOneRoundCwlWar(), { warError: true });
  backend.readActiveRosterSnapshot_ = () => {
    throw new Error("failed final CWL refresh should not read full active payload");
  };
  backend.tryReconcileRegularWarFinalizationTriggerStateValidated_ = () => null;
  let publishCalls = 0;
  backend.publishCloudflarePublicDataSnapshot_ = () => {
    publishCalls++;
    return { ok: true };
  };

  const result = backend.executeAutoRefreshFinalizeTask_(current, tasks.find((task) => task.type === "finalize"), Date.now());
  const queue = backend.readAutoRefreshQueueCurrent_();
	const event = backend.readSeasonEventById_("cwl-active");
	const lastJob = backend.decodeFirebaseObjectKeysRecursive_(backend.firebaseRequestJson_("internal/autoRefresh/lastJob", "GET"));

	assert.equal(result.status, "completed");
  assert.equal(backend.readPublishedActiveVersionId_(), runId);
	assert.equal(queue, null);
	assert.equal(lastJob.cwlFinalCoordinatorCapture.aggregateOk, false);
	assert.equal(["stale", "deferred", "failed"].includes(lastJob.cwlFinalOutcome.status), true);
	assert.notEqual(event.cwlTrackingState, "completed");
	assert.equal(backend.firebaseRequestJson_("internal/autoRefresh/runs/run-1", "GET"), null);
  assert.equal(publishCalls, 0);
});

test("production-shaped stuck finalization self-heals without reopening roster or CWL work", () => {
  const backend = installMemoryFirebase(loadBackend(), buildCurrentCwlEventDb());
  const data = backend.validateRosterData_(buildRosterData());
  const { runId, current, tasks } = setupQueueRun(backend, data, {
    rosterIds: ["main"],
    currentTaskIndex: 3,
    processedTasks: 3,
    processedRosters: 1,
    sourceVersionId: "source-1",
    status: "finalizing",
  });
  stageCompletedRosterOutputs(backend, runId, data, ["main"]);
  backend.writeActiveRosterVersionShards_(runId, data, {
    source: "auto-refresh",
    runId,
    publishedAt: "2026-07-11T00:00:00.000Z",
    publish: true,
  });
  backend.writeAutoRefreshRunShard_(runId, "cwl/summary", {
    completed: true,
    finalCapture: true,
    eventId: "cwl-active",
    capturedAt: "2026-07-11T00:00:00.000Z",
    writtenAt: "2026-07-11T00:00:01.000Z",
    aggregateHash: "same-aggregate",
    eventAggregateResult: { ok: false, status: "partial-cwl-refresh" },
    requestCounts: { leagueGroup: 1, cwlWar: 1, total: 2 },
  }, "PUT");
  backend.writeAutoRefreshRunShard_(runId, "final/cwlSeasonEventRefresh", {
    completed: true,
    ok: true,
    status: "active",
    eventId: "cwl-active",
    aggregateHash: "same-aggregate",
    writtenAt: "2026-07-11T00:00:02.000Z",
  }, "PUT");
  current.status = "finalizing";
  current.phase = "cwl-season-event-refresh";
  backend.writeAutoRefreshQueueCurrent_(current, false);
  backend.scheduleAutoRefreshJobResume_();
  backend.scheduleAutoRefreshJobWatchdog_();
  let enqueueAttempts = 0;
  backend.enqueueCloudflareActiveTarget_ = (versionId) => {
    enqueueAttempts++;
    return { ok: true, pending: true, queued: true, scheduled: true, versionId };
  };

  const recovered = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });
  const lastJob = backend.decodeFirebaseObjectKeysRecursive_(backend.firebaseRequestJson_("internal/autoRefresh/lastJob", "GET"));
  const event = backend.readSeasonEventById_("cwl-active");

  assert.equal(recovered.status, "completed");
  assert.equal(recovered.alreadyPublished, true);
  assert.equal(enqueueAttempts, 1);
  assert.equal(lastJob.cwlFinalCoordinatorCapture.aggregateOk, false);
  assert.equal(lastJob.cwlSeasonEventRefresh.status, "active");
  assert.equal(lastJob.cwlFinalOutcome.status, "failed");
  assert.equal(event.cwlTrackingState, "active");
  assert.equal(backend.readAutoRefreshQueueCurrent_(), null);
  assert.equal(backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshWorkerTick").length, 0);

  const repeated = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });
  assert.equal(repeated.reason, "noRun");
  assert.equal(enqueueAttempts, 1);
  backend.isRecentSuccessfulActiveWrite_ = () => true;
  backend.getCurrentCwlSeasonEventRefreshNeed_ = () => ({ needsCwl: false });
  const nextCoordinator = backend.startAutoRefreshQueueCoordinator_({ executionStartMs: Date.now() });
  assert.notEqual(nextCoordinator.reason, "existingRun");
});

test("CWL side outcomes never block canonical roster completion or falsely complete an event", () => {
  const cases = [
    { name: "waiting", capture: { ok: true, status: "captured", aggregateOk: true }, refresh: { ok: true, status: "waiting", eventId: "cwl-active" } },
    { name: "finalizing", capture: { ok: true, status: "captured", aggregateOk: true }, refresh: { ok: true, status: "finalizing", eventId: "cwl-active" } },
    { name: "stale", capture: { ok: true, status: "captured", aggregateOk: false }, refresh: { ok: false, status: "stale", eventId: "cwl-active", reason: "partial" } },
    { name: "bootstrap-incomplete", capture: { ok: true, status: "captured", aggregateOk: false }, refresh: { ok: false, status: "bootstrap-incomplete", eventId: "cwl-active" } },
    { name: "fetch-failure", capture: { ok: true, status: "captured", aggregateOk: false }, refresh: { ok: false, status: "error", eventId: "cwl-active", error: "fetch failed" } },
    { name: "deadline", capture: { ok: false, status: "deferred", reason: "executionDeadline", eventId: "cwl-active" }, refresh: null },
  ];
  for (const scenario of cases) {
    const initial = buildCurrentCwlEventDb();
    initial.events.seasonEvents.byId["cwl-active"].cwlTrackingState = scenario.name === "finalizing" ? "finalizing" : "active";
    const backend = installMemoryFirebase(loadBackend(), initial);
    const data = backend.validateRosterData_(buildRosterData());
    const { runId, current, tasks } = setupQueueRun(backend, data, {
      rosterIds: ["main"],
      currentTaskIndex: 3,
      processedTasks: 3,
      processedRosters: 1,
      sourceVersionId: "source-1",
    });
    backend.firebaseRequestJson_("activePublished/currentVersionId", "PUT", "source-1");
    stageCompletedRosterOutputs(backend, runId, data, ["main"]);
    backend.ensureAutoRefreshFinalCwlCoordinatorCapture_ = () => clone(scenario.capture);
    backend.refreshCwlSeasonEventForAutoRefreshQueue_ = () => scenario.refresh ? clone(scenario.refresh) : (() => { throw new Error("lifecycle refresh must not run after deferred capture"); })();
    backend.tryReconcileRegularWarFinalizationTriggerStateValidated_ = () => null;
    backend.tryReconcileCurrentSeasonEventsForAutoRefresh_ = () => null;
    backend.enqueueCloudflareActiveTarget_ = () => ({ ok: true, pending: true, queued: true, scheduled: true });

    const result = backend.executeAutoRefreshFinalizeTask_(current, tasks.find((task) => task.type === "finalize"), Date.now());
    const event = backend.readSeasonEventById_("cwl-active");
    const lastJob = backend.decodeFirebaseObjectKeysRecursive_(backend.firebaseRequestJson_("internal/autoRefresh/lastJob", "GET"));
    assert.equal(result.status, "completed", scenario.name);
    assert.equal(backend.readPublishedActiveVersionId_(), runId, scenario.name);
    assert.equal(backend.readAutoRefreshQueueCurrent_(), null, scenario.name);
    assert.notEqual(event.cwlTrackingState, "completed", scenario.name);
    assert.equal(["successful", "stale", "deferred", "failed"].includes(lastJob.cwlFinalOutcome.status), true, scenario.name);
  }
});

test("Cloudflare degraded scheduling completes the roster run and records repair state", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildRosterData());
  const { runId, current, tasks } = setupQueueRun(backend, data, {
    rosterIds: ["main"],
    currentTaskIndex: 2,
    processedTasks: 2,
    processedRosters: 1,
    sourceVersionId: "source-1",
  });
  backend.firebaseRequestJson_("activePublished/currentVersionId", "PUT", "source-1");
  stageCompletedRosterOutputs(backend, runId, data, ["main"]);
  backend.enqueueCloudflareActiveTarget_ = () => ({ ok: true, pending: true, queued: true, scheduled: false, degradedScheduling: true });
  const result = backend.executeAutoRefreshFinalizeTask_(current, tasks.find((task) => task.type === "finalize"), Date.now());
  const lastJob = backend.decodeFirebaseObjectKeysRecursive_(backend.firebaseRequestJson_("internal/autoRefresh/lastJob", "GET"));
  assert.equal(result.status, "completed");
  assert.equal(lastJob.cloudflarePublicDataPublish.degradedScheduling, true);
  assert.equal(lastJob.cloudflarePublicDataPublish.repairPending, true);
  assert.equal(backend.readAutoRefreshQueueCurrent_(), null);
});

test("CWL recovery scheduling replaces overdue one-shots, deduplicates healthy intent, and preserves a path on failure", () => {
  const backend = installMemoryFirebase(loadBackend());
  backend.markRuntimeRecoveryNeeded_(backend.buildCwlRuntimeRecoveryScope_("cwl-stale"), "test", { eventId: "cwl-stale" });

  const initial = backend.scheduleCwlSeasonEventRecovery_();
  const initialId = initial.triggerId;
  backend.ScriptApp.newTrigger("cwlSeasonEventRecoveryTick").timeBased().after(60000).create();
  const reused = backend.scheduleCwlSeasonEventRecovery_();
  let recoveryTriggers = backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "cwlSeasonEventRecoveryTick");

  assert.equal(initial.scheduled, true);
  assert.equal(reused.reused, true);
  assert.equal(reused.triggerId, initialId);
  assert.equal(reused.duplicateCount, 1);
  assert.equal(recoveryTriggers.length, 1);

  backend.__properties.set(
    "CWL_RECOVERY_TRIGGER_AT",
    String(Date.now() - backend.CWL_RECOVERY_TRIGGER_MAX_OVERDUE_MS - 1000),
  );
  const replaced = backend.repairCwlSeasonEventRecoverySchedulingFromPermanentWatchdog_();
  const replacementId = replaced.detail.triggerId;
  recoveryTriggers = backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "cwlSeasonEventRecoveryTick");

  assert.equal(replaced.scheduled, true);
  assert.equal(replaced.detail.reused, false);
  assert.notEqual(replacementId, initialId);
  assert.equal(backend.__properties.get("CWL_RECOVERY_TRIGGER_ID"), replacementId);
  assert.equal(recoveryTriggers.length, 1);
  assert.equal(recoveryTriggers[0].getUniqueId(), replacementId);

  backend.__properties.set(
    "CWL_RECOVERY_TRIGGER_AT",
    String(Date.now() - backend.CWL_RECOVERY_TRIGGER_MAX_OVERDUE_MS - 1000),
  );
  backend.__failNextTriggerCreates(1);
  const failed = backend.scheduleCwlSeasonEventRecovery_();
  recoveryTriggers = backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "cwlSeasonEventRecoveryTick");

  assert.equal(failed.scheduled, false);
  assert.equal(failed.reason, "create-failed");
  assert.equal(failed.preservedTriggerId, replacementId);
  assert.equal(backend.__properties.get("CWL_RECOVERY_TRIGGER_ID"), replacementId);
  assert.equal(recoveryTriggers.length, 1);
  assert.equal(recoveryTriggers[0].getUniqueId(), replacementId);
});

test("fired CWL recovery cleanup is locked and cannot clear a newer trigger identity", () => {
  const backend = installMemoryFirebase(loadBackend());
  backend.markRuntimeRecoveryNeeded_(backend.buildCwlRuntimeRecoveryScope_("cwl-race"), "test", { eventId: "cwl-race" });
  const oldSchedule = backend.scheduleCwlSeasonEventRecovery_();
  const oldId = oldSchedule.triggerId;
  const replacement = backend.ScriptApp.newTrigger("cwlSeasonEventRecoveryTick").timeBased().after(60000).create();
  const replacementId = replacement.getUniqueId();
  backend.__properties.set("CWL_RECOVERY_TRIGGER_ID", replacementId);
  backend.__properties.set("CWL_RECOVERY_TRIGGER_AT", String(Date.now() + 60000));

  let lockHeld = false;
  let lockAcquisitions = 0;
  backend.LockService.getScriptLock = () => ({
    tryLock() { lockAcquisitions++; lockHeld = true; return true; },
    releaseLock() { lockHeld = false; },
  });
  backend.PropertiesService.getScriptProperties = () => ({
    getProperty(key) {
      if (key === "CWL_RECOVERY_TRIGGER_ID" || key === "CWL_RECOVERY_TRIGGER_AT") assert.equal(lockHeld, true);
      return backend.__properties.has(key) ? backend.__properties.get(key) : null;
    },
    setProperty(key, value) { backend.__properties.set(key, String(value)); },
    deleteProperty(key) {
      if (key === "CWL_RECOVERY_TRIGGER_ID" || key === "CWL_RECOVERY_TRIGGER_AT") assert.equal(lockHeld, true);
      backend.__properties.delete(key);
    },
  });

  const consumed = backend.consumeCwlSeasonEventRecoveryTrigger_({ triggerUid: oldId });
  const recoveryTriggers = backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "cwlSeasonEventRecoveryTick");

  assert.equal(lockAcquisitions, 1);
  assert.equal(lockHeld, false);
  assert.equal(consumed.consumed, true);
  assert.equal(consumed.owned, false);
  assert.equal(backend.__properties.get("CWL_RECOVERY_TRIGGER_ID"), replacementId);
  assert.equal(backend.__properties.get("CWL_RECOVERY_TRIGGER_AT") != null, true);
  assert.equal(recoveryTriggers.some((trigger) => trigger.getUniqueId() === oldId), false);
  assert.equal(recoveryTriggers.some((trigger) => trigger.getUniqueId() === replacementId), true);
});

test("failed CWL side work gets an independent retry whose marker survives scheduling failure and clears on success", () => {
  const backend = installMemoryFirebase(loadBackend(), {
    events: { seasonEvents: { currentCwl: { eventId: "cwl-retry" }, current: { cwl: { eventId: "cwl-retry" } }, byId: { "cwl-retry": { eventId: "cwl-retry", type: "cwl", status: "open", cwlTrackingState: "active", cwl: {}, participantsByDiscordId: {}, participantsByTag: {} } } } },
  });
  const scope = backend.buildCwlRuntimeRecoveryScope_("cwl-retry");
  backend.markRuntimeRecoveryNeeded_(scope, "side-phase-failed", { eventId: "cwl-retry" });
  backend.__failNextTriggerCreates(1);
  const failedSchedule = backend.scheduleCwlSeasonEventRecovery_();
  assert.equal(failedSchedule.scheduled, false);
  assert.ok(backend.readRuntimeRecoveryMarker_().scopes[scope]);

  const watchdogRepair = backend.repairCwlSeasonEventRecoverySchedulingFromPermanentWatchdog_();
  assert.equal(watchdogRepair.scheduled, true);
  const configuredTriggerId = backend.__properties.get("CWL_RECOVERY_TRIGGER_ID");
  backend.refreshCurrentCwlSeasonEventCore_ = () => ({ ok: true, status: "active", eventId: "cwl-retry" });
  const recovered = backend.runOneCwlSeasonEventRecovery_();
  assert.equal(recovered.cleared, true);
  assert.equal(backend.readRuntimeRecoveryMarker_().scopes[scope], undefined);
  assert.equal(backend.readAutoRefreshQueueCurrent_(), null);

  backend.markRuntimeRecoveryNeeded_("cwl-refresh", "legacy-side-marker", { eventId: "cwl-retry" });
  const migratedLegacy = backend.runOneCwlSeasonEventRecovery_();
  assert.equal(migratedLegacy.cleared, true);
  assert.equal(backend.readRuntimeRecoveryMarker_().scopes["cwl-refresh"], undefined);

  const otherScope = backend.buildCwlRuntimeRecoveryScope_("cwl-other");
  backend.markRuntimeRecoveryNeeded_(otherScope, "other-event-failed", { eventId: "cwl-other" });
  backend.recordAutoRefreshCwlFinalOutcomeRecovery_("deleted-run", { eventId: "cwl-retry", status: "successful", retryPending: false });
  assert.ok(backend.readRuntimeRecoveryMarker_().scopes[otherScope]);
  assert.equal(backend.runOneCwlSeasonEventRecovery_.toString().includes("readAutoRefreshRunShard_"), false);

  const foreignConsume = backend.consumeCwlSeasonEventRecoveryTrigger_({ triggerUid: "another-owner" });
  assert.equal(foreignConsume.owned, false);
  assert.equal(backend.__properties.get("CWL_RECOVERY_TRIGGER_ID"), configuredTriggerId);
});

test("auto-refresh reconciliation queues exact new push and donation events while roster completion stays independent", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildRosterData());
  const { runId, current, tasks } = setupQueueRun(backend, data, {
    rosterIds: ["main"], currentTaskIndex: 2, processedTasks: 2, processedRosters: 1, sourceVersionId: "source-1",
  });
  backend.firebaseRequestJson_("activePublished/currentVersionId", "PUT", "source-1");
  stageCompletedRosterOutputs(backend, runId, data, ["main"]);
  backend.getCurrentCwlSeasonEventRefreshNeed_ = () => ({ needsCwl: false });
  backend.enqueueCloudflareActiveTarget_ = () => ({ ok: false, queued: true, scheduled: false, degradedScheduling: true });
  let exactMutation = null;
  let broadRepairs = 0;
  backend.enqueueCloudflareSeasonEventReconciliation_ = (mutation) => { exactMutation = clone(mutation); return { ok: false, scheduled: false, repairPending: true }; };
  backend.enqueueCloudflareRelevantSeasonPublication_ = () => { broadRepairs++; return { ok: true }; };

  const result = backend.executeAutoRefreshFinalizeTask_(current, tasks.find((task) => task.type === "finalize"), Date.now());
  assert.equal(result.status, "completed");
  assert.equal(backend.readAutoRefreshQueueCurrent_(), null);
  assert.deepEqual(exactMutation.eventIds.map((id) => id.split("-")[0]).sort(), ["donation", "push"]);
  assert.equal(exactMutation.pointerPaths.length, 4);
  assert.equal(broadRepairs, 0);
});

test("continuation and watchdog replacement failures preserve the previously owned recovery triggers", () => {
  const backend = loadBackend();
  const oldContinuation = backend.scheduleAutoRefreshJobResume_();
  const continuationId = oldContinuation.triggerId;
  backend.__properties.set("AUTO_REFRESH_JOB_TRIGGER_AT", String(Date.now() + 10 * 60 * 1000));
  backend.__failNextTriggerCreates(1);
  const continuationFailure = backend.scheduleAutoRefreshJobResume_();
  assert.equal(continuationFailure.scheduled, false);
  assert.equal(continuationFailure.preservedTriggerId, continuationId);
  assert.equal(backend.__triggers.some((trigger) => trigger.getUniqueId() === continuationId), true);

  const oldWatchdog = backend.scheduleAutoRefreshJobWatchdog_();
  const watchdogId = oldWatchdog.triggerId;
  backend.__properties.set("AUTO_REFRESH_JOB_WATCHDOG_TRIGGER_AT", String(Date.now() + 1000));
  backend.__failNextTriggerCreates(1);
  const watchdogFailure = backend.scheduleAutoRefreshJobWatchdog_();
  assert.equal(watchdogFailure.scheduled, false);
  assert.equal(watchdogFailure.preservedTriggerId, watchdogId);
  assert.equal(backend.__triggers.some((trigger) => trigger.getUniqueId() === watchdogId), true);
});

test("positively incomplete selected version records repair without rolling back the selector", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildRosterData());
  backend.writeActiveRosterVersionShards_("source-1", data, { source: "test-source", publishedAt: "2026-07-10T00:00:00.000Z", publish: true });
  const { runId, current, tasks } = setupQueueRun(backend, data, {
    rosterIds: ["main"],
    currentTaskIndex: 3,
    processedTasks: 3,
    processedRosters: 1,
    sourceVersionId: "source-1",
    status: "finalizing",
  });
  backend.writeActiveRosterVersionShards_(runId, data, { source: "test", runId, publish: true });
  backend.firebaseRequestJson_(`activeVersions/${runId}/rosters/main`, "DELETE");
  let enqueues = 0;
  backend.enqueueCloudflareActiveTarget_ = () => { enqueues++; return { ok: true }; };

  const result = backend.executeAutoRefreshFinalizeTask_(current, tasks.find((task) => task.type === "finalize"), Date.now());
  assert.equal(result.terminal, true);
  assert.equal(result.status, "failed");
  assert.equal(result.canonicalRepair.status, "repair-required");
  assert.equal(backend.readPublishedActiveVersionId_(), runId);
  assert.equal(backend.readAutoRefreshQueueCurrent_(), null);
  assert.equal(backend.firebaseRequestJson_(`activeVersions/${runId}/rosters/main`, "GET"), null);
  assert.equal(enqueues, 0);
  assert.equal(backend.firebaseRequestJson_(`internal/autoRefresh/canonicalRepairs/${runId}`, "GET").status, "repair-required");
  const repeated = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });
  assert.equal(repeated.reason, "noRun");
  assert.equal(backend.readPublishedActiveVersionId_(), runId);
  assert.equal(enqueues, 0);

  const repaired = backend.runCanonicalRepairMarker_(runId);
  assert.equal(repaired.ok, true);
  assert.equal(repaired.repaired, true);
  assert.notEqual(repaired.versionId, runId);
  assert.notEqual(repaired.versionId, "source-1");
  assert.equal(backend.readPublishedActiveVersionId_(), repaired.versionId);
  assert.equal(backend.inspectActiveVersionCanonicalContents_(repaired.versionId, { requirePublishedManifest: true }).status, "complete");
  assert.equal(backend.firebaseRequestJson_(`activeVersions/${runId}/rosters/main`, "GET"), null);
  assert.equal(backend.firebaseRequestJson_(`internal/autoRefresh/canonicalRepairs/${runId}`, "GET"), null);
  assert.equal(enqueues, 1);
  const idempotent = backend.runCanonicalRepairMarker_(runId);
  assert.equal(idempotent.reason, "missing-marker");
  assert.equal(enqueues, 1);
});

test("canonical repair marker for a selected complete version is consumed without reopening it", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildRosterData());
  backend.writeActiveRosterVersionShards_("complete-selected", data, { source: "test", publishedAt: "2026-07-12T00:00:00.000Z", publish: true });
  backend.firebaseRequestJson_("internal/autoRefresh/canonicalRepairs/complete-selected", "PUT", {
    runId: "complete-selected", status: "repair-required", sourceVersionId: "older-source", reason: "stale-marker",
  });
  let enqueues = 0;
  backend.enqueueCloudflareActiveTarget_ = () => { enqueues += 1; return { ok: true }; };

  const result = backend.runCanonicalRepairMarker_("complete-selected");

  assert.equal(result.ok, true);
  assert.equal(result.reason, "selected-version-complete");
  assert.equal(backend.readPublishedActiveVersionId_(), "complete-selected");
  assert.equal(backend.firebaseRequestJson_("internal/autoRefresh/canonicalRepairs/complete-selected", "GET"), null);
  assert.equal(enqueues, 0);
});

test("transient canonical inspection is indeterminate and never changes selector or writes repair", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildRosterData());
  const { runId, current, tasks } = setupQueueRun(backend, data, {
    rosterIds: ["main"], currentTaskIndex: 3, processedTasks: 3, processedRosters: 1, sourceVersionId: "source-1", status: "finalizing",
  });
  backend.writeActiveRosterVersionShards_(runId, data, { source: "test", runId, publish: true });
  const originalBatchGet = backend.firebaseBatchGetJson_;
  backend.firebaseBatchGetJson_ = () => { throw new Error("Firebase Realtime Database request failed (503): temporary"); };

  const inspection = backend.inspectAlreadyPublishedAutoRefreshCanonicalCompletion_(current);
  assert.equal(inspection.status, "indeterminate");
  const result = backend.executeAutoRefreshFinalizeTask_(current, tasks.find((task) => task.type === "finalize"), Date.now());

  assert.equal(result.deferred, true);
  assert.equal(result.reason, "canonical-inspection-indeterminate");
  assert.equal(backend.readPublishedActiveVersionId_(), runId);
  assert.equal(backend.firebaseRequestJson_(`internal/autoRefresh/canonicalRepairs/${runId}`, "GET"), null);
  assert.ok(backend.readAutoRefreshQueueCurrent_());
  backend.firebaseBatchGetJson_ = originalBatchGet;
});

test("a failed current-state DELETE preserves cleanup recovery until the deletion is confirmed", () => {
  const backend = installMemoryFirebase(loadBackend());
  const run = setupQueueRun(backend, buildRosterData(), { rosterIds: ["main"] });
  backend.scheduleAutoRefreshJobResume_();
  backend.scheduleAutoRefreshJobWatchdog_();
  const request = backend.firebaseRequestJson_;
  const retention = backend.buildFirebaseStorageRetentionState_;
  let retentionCalls = 0;
  backend.buildFirebaseStorageRetentionState_ = () => { retentionCalls++; return {}; };
  backend.firebaseRequestJson_ = (path, method, ...args) => {
    if (path === "internal/autoRefresh/current" && method === "DELETE") {
      const error = new Error("Execution deadline before queue DELETE");
      error.code = "EXECUTION_DEADLINE";
      throw error;
    }
    return request(path, method, ...args);
  };
  backend.archiveAndClearAutoRefreshQueueStateBestEffort_(run.current, "completed", "done", "", "deadline-cleanup");
  assert.equal(backend.readAutoRefreshQueueCurrent_().runId, run.runId);
  assert.equal(backend.__triggers.filter(trigger => trigger.getHandlerFunction() === "autoRefreshWorkerTick").length, 2);
  assert.equal(retentionCalls, 0, "no further Firebase cleanup is admitted after the failed DELETE");

  backend.firebaseRequestJson_ = request;
  backend.buildFirebaseStorageRetentionState_ = retention;
  backend.archiveAndClearAutoRefreshQueueStateBestEffort_(run.current, "completed", "done", "", "cleanup-retry");
  assert.equal(backend.readAutoRefreshQueueCurrent_(), null);
  assert.equal(backend.__triggers.filter(trigger => trigger.getHandlerFunction() === "autoRefreshWorkerTick").length, 0);
});

test("unconfirmed queue cleanup preserves a newer retry intent and its not-before time", () => {
  const backend = installMemoryFirebase(loadBackend());
  const run = setupQueueRun(backend, buildRosterData(), { rosterIds: ["main"] });
  const pending = backend.markAutoRefreshFreshRetryPending_("newerDue", Date.now() + 20 * 60_000, { phase: "retry" });
  const request = backend.firebaseRequestJson_;
  backend.firebaseRequestJson_ = (path, method, ...args) => {
    if (path === "internal/autoRefresh/current" && method === "GET") throw new Error("Firebase unavailable during cleanup read");
    return request(path, method, ...args);
  };
  backend.archiveAndClearAutoRefreshQueueStateBestEffort_(run.current, "completed", "done", "", "cleanup-read-failure");
  backend.firebaseRequestJson_ = request;
  assert.equal(backend.readAutoRefreshQueueCurrent_().runId, run.runId);
  assert.equal(backend.readAutoRefreshFreshRetryPending_().attemptId, pending.attemptId);
  assert.ok(Number(backend.__properties.get("AUTO_REFRESH_JOB_TRIGGER_AT")) >= pending.notBeforeMs);
  assert.ok(backend.__properties.get("AUTO_REFRESH_JOB_WATCHDOG_TRIGGER_ID"));
});

test("terminal cleanup preserves a newer run and its owned dynamic triggers", () => {
  const backend = installMemoryFirebase(loadBackend());
  const oldRun = setupQueueRun(backend, buildRosterData(), { runId: "old-run", rosterIds: ["main"] });
  backend.scheduleAutoRefreshJobResume_();
  backend.scheduleAutoRefreshJobWatchdog_();
  const triggerIds = backend.__triggers.map((trigger) => trigger.getUniqueId()).sort();
  const newer = Object.assign({}, oldRun.current, { runId: "new-run", status: "running" });
  backend.writeAutoRefreshQueueCurrent_(newer, false);

  backend.archiveAndClearAutoRefreshQueueStateBestEffort_(oldRun.current, "completed", "old complete", "", "ownership-test");

  assert.equal(backend.readAutoRefreshQueueCurrent_().runId, "new-run");
  assert.deepEqual(backend.__triggers.map((trigger) => trigger.getUniqueId()).sort(), triggerIds);
});

test("terminal cleanup retains a newer due intent and schedules its continuation", () => {
  const backend = installMemoryFirebase(loadBackend());
  const oldRun = setupQueueRun(backend, buildRosterData(), { runId: "old-run", rosterIds: ["main"] });
  const due = backend.markAutoRefreshFreshRetryPending_("newerDue", Date.now() + 60_000, { phase: "retry" });
  backend.scheduleAutoRefreshJobWatchdog_();

  backend.archiveAndClearAutoRefreshQueueStateBestEffort_(oldRun.current, "completed", "old complete", "", "newer-intent-test");

  assert.equal(backend.readAutoRefreshQueueCurrent_(), null);
  assert.equal(backend.readAutoRefreshFreshRetryPending_().attemptId, due.attemptId);
  assert.ok(backend.__properties.get("AUTO_REFRESH_JOB_TRIGGER_ID"));
  assert.equal(backend.__properties.get("AUTO_REFRESH_JOB_WATCHDOG_TRIGGER_ID"), undefined);
});

test("a failed older queue keeps the newer refresh deadline and retry count", () => {
  const backend = installMemoryFirebase(loadBackend());
  backend.__properties.set("AUTO_REFRESH_ENABLED", "1");
  setupQueueRun(backend, buildRosterData(), { runId: "older-run", rosterIds: ["main"] });
  const pending = backend.markAutoRefreshFreshRetryPending_("newerDue", Date.now() + 20 * 60_000, {
    phase: "retry", failureRetry: true, attempt: 2,
  });
  backend.continueAutoRefreshQueueWorker_ = () => { throw new Error("older queue failed"); };

  const result = backend.autoRefreshWorkerTickInternal_();
  const retained = backend.readAutoRefreshFreshRetryPending_();

  assert.equal(result.retry.preservedNewerIntent, true);
  assert.equal(retained.attemptId, pending.attemptId);
  assert.equal(retained.notBeforeMs, pending.notBeforeMs);
  assert.equal(retained.attempt, 2);
});

test("a committed pre-queue run is recognized without starting a duplicate refresh", () => {
  const backend = installMemoryFirebase(loadBackend());
  installPublishedActiveVersion(backend, buildRosterData());
  const intent = backend.markAutoRefreshFreshRetryPending_("staging", 0, { runId: "source-1", phase: "staging" });
  let queued = 0;
  backend.enqueueCloudflareActiveTarget_ = (versionId) => { queued++; return { ok: true, versionId }; };
  backend.readAutoRefreshCoordinatorSourceSnapshot_ = () => assert.fail("committed recovery must not reread roster source");

  const result = backend.startAutoRefreshQueueCoordinator_();

  assert.equal(result.reason, "alreadyCommitted");
  assert.equal(queued, 1);
  assert.equal(backend.readAutoRefreshQueueCurrent_(), null);
  assert.equal(backend.readAutoRefreshFreshRetryPending_(), null);
  assert.ok(backend.__properties.get("AUTO_REFRESH_LAST_CANONICAL_COMMIT_AT"));
  assert.ok(intent.attemptId);
});

test("queue finalization completes canonically while Cloudflare publication is unavailable", () => {
  const backend = installMemoryFirebase(loadBackend(), buildCurrentCwlEventDb());
  const data = backend.validateRosterData_(buildRosterData());
  const { runId, current, tasks } = setupQueueRun(backend, data, {
    rosterIds: ["main"],
    currentTaskIndex: 3,
    processedTasks: 3,
    processedRosters: 1,
    sourceVersionId: "source-1",
  });
  backend.firebaseRequestJson_("activePublished/currentVersionId", "PUT", "source-1");
  stageCompletedRosterOutputs(backend, runId, data, ["main"]);
  const paths = installCwlFetch(backend, () => buildOneRoundCwlWar({ state: "inWar", stars: 3, destruction: 100 }));
  let activeSnapshotReads = 0;
  backend.readActiveRosterSnapshot_ = () => {
    activeSnapshotReads++;
    throw new Error("already-published recovery should not read the full active snapshot");
  };
  backend.tryReconcileRegularWarFinalizationTriggerStateValidated_ = () => null;
  backend.tryReconcileCurrentSeasonEventsForAutoRefresh_ = () => null;
  let enqueueAttempts = 0;
  backend.enqueueCloudflareActiveTarget_ = (versionId, label) => {
    enqueueAttempts++;
    return { ok: false, skipped: true, reason: "cloudflare-unavailable", versionId, label };
  };

  const first = backend.executeAutoRefreshFinalizeTask_(current, tasks.find((task) => task.type === "finalize"), Date.now());
  const firstCwlRequests = paths.filter((path) => path.includes("/currentwar/leaguegroup") || path.includes("/clanwarleagues/wars/")).length;
  const lastJob = backend.decodeFirebaseObjectKeysRecursive_(backend.firebaseRequestJson_("internal/autoRefresh/lastJob", "GET"));

  assert.equal(first.status, "completed");
  assert.equal(firstCwlRequests, 2);
  assert.equal(enqueueAttempts, 1);
  assert.equal(activeSnapshotReads, 0);
  assert.equal(lastJob.cwlSeasonEventRefresh.status, "active");
  assert.equal(backend.readAutoRefreshQueueCurrent_(), null);
  assert.equal(backend.firebaseRequestJson_("internal/autoRefresh/runs/run-1", "GET"), null);
});

test("queue finalization skips CWL collection when there is no current CWL event", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildRosterData());
  const { runId, current, tasks } = setupQueueRun(backend, data, {
    rosterIds: ["main"],
    currentTaskIndex: 3,
    processedTasks: 3,
    processedRosters: 1,
    sourceVersionId: "source-1",
  });
  backend.firebaseRequestJson_("activePublished/currentVersionId", "PUT", "source-1");
  stageCompletedRosterOutputs(backend, runId, data, ["main"]);
  let cwlRequests = 0;
  backend.cocFetchAllByPathEntries_ = (entriesRaw) => {
    const entries = Array.isArray(entriesRaw) ? entriesRaw : [];
    cwlRequests += entries.filter((entry) => String(entry.path || "").includes("/currentwar/leaguegroup") || String(entry.path || "").includes("/clanwarleagues/wars/")).length;
    return { dataByKey: {}, errorByKey: {}, requestCount: entries.length, batchCount: entries.length ? 1 : 0 };
  };
  backend.readActiveRosterSnapshot_ = () => {
    throw new Error("no-current-CWL finalization should not read full active payload");
  };
  backend.tryReconcileRegularWarFinalizationTriggerStateValidated_ = () => null;
  backend.tryReconcileCurrentSeasonEventsForAutoRefresh_ = () => null;
  let publishCalls = 0;
  backend.publishCloudflarePublicDataSnapshot_ = () => {
    publishCalls++;
    const versionId = backend.readPublishedActiveVersionId_();
    return {
      ok: true,
      active: { ok: true, versionId, publicResult: { ok: true, putCount: 6 }, botResult: { ok: true, putCount: 4 } },
      cwlLeagueSignups: { ok: true, putCount: 0 },
      seasonEvents: { ok: true, putCount: 0, deleteCount: 0 },
    };
  };
  backend.verifyCloudflarePublicActiveVersionId_ = (versionId) => ({ ok: true, statusCode: 200, expectedVersionId: versionId, actualVersionId: versionId });

  const finalCwlTaskResult = backend.executeAutoRefreshFinalCwlCoordinatorTask_(current, tasks.find((task) => task.type === "cwlFinalCoordinator"), Date.now());
  const result = backend.executeAutoRefreshFinalizeTask_(current, tasks.find((task) => task.type === "finalize"), Date.now());
  const lastJob = backend.decodeFirebaseObjectKeysRecursive_(backend.firebaseRequestJson_("internal/autoRefresh/lastJob", "GET"));

  assert.equal(finalCwlTaskResult.skipped, true);
  assert.equal(finalCwlTaskResult.reason, "no-current-cwl-event");
  assert.equal(result.status, "completed");
  assert.equal(cwlRequests, 0);
  assert.equal(publishCalls, 0);
  assert.equal(lastJob.cwlFinalCoordinatorCapture.status, "no-current-cwl-event");
  assert.equal(lastJob.cwlSeasonEventRefresh.status, "no-current-cwl-event");
});

test("queue finalization refuses duplicate player tags before publishing staged active version", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildRosterData());
  const { runId, current, tasks } = setupQueueRun(backend, data, {
    rosterIds: ["main", "second"],
    currentTaskIndex: 3,
    processedTasks: 3,
    processedRosters: 2,
    sourceVersionId: "source-1",
  });
  backend.firebaseRequestJson_("activePublished/currentVersionId", "PUT", "source-1");
  for (const roster of data.rosters) {
    backend.firebaseRequestJson_("activeVersions/run-1/rosters/" + roster.id, "PUT", backend.encodeFirebaseObjectKeysRecursive_(roster));
    backend.writeAutoRefreshRunShard_(runId, "warResults/" + roster.id, { rosterId: roster.id, rosterShardWritten: true, issues: [] }, "PUT");
    backend.writeAutoRefreshRunShard_(runId, "metricResults/" + roster.id, { metricsStaged: true, tags: [] }, "PUT");
  }
  backend.writeAutoRefreshRunShard_(runId, "rosterWrites/main", { rosterId: "main", versionId: runId, playerTags: ["#DUP"] }, "PUT");
  backend.writeAutoRefreshRunShard_(runId, "rosterWrites/second", { rosterId: "second", versionId: runId, playerTags: ["#DUP"] }, "PUT");
  backend.readActiveRosterSnapshot_ = () => {
    throw new Error("duplicate marker validation should not read the active payload");
  };
  const finalizeTask = tasks.find((task) => task.type === "finalize");

  assert.throws(
    () => backend.executeAutoRefreshFinalizeTask_(current, finalizeTask, Date.now()),
    /Duplicate player tag in output: #DUP/,
  );
  assert.equal(backend.readPublishedActiveVersionId_(), "source-1");
});

test("queue finalization marks stale source version mismatch without reading the active payload", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildRosterData());
  const { runId, current, tasks } = setupQueueRun(backend, data, {
    rosterIds: ["main"],
    currentTaskIndex: 2,
    processedTasks: 2,
    processedRosters: 1,
    sourceVersionId: "source-1",
  });
  backend.firebaseRequestJson_("activePublished/currentVersionId", "PUT", "source-2");
  backend.firebaseRequestJson_("activeVersions/run-1/rosters/main", "PUT", backend.encodeFirebaseObjectKeysRecursive_(data.rosters[0]));
  backend.writeAutoRefreshRunShard_(runId, "rosterWrites/main", { rosterId: "main", versionId: runId }, "PUT");
  backend.writeAutoRefreshRunShard_(runId, "warResults/main", { rosterId: "main", rosterShardWritten: true, issues: [] }, "PUT");
  backend.writeAutoRefreshRunShard_(runId, "metricResults/main", { byTag: {}, tags: [] }, "PUT");
  let activePayloadReads = 0;
  backend.readActiveRosterSnapshot_ = () => {
    activePayloadReads++;
    throw new Error("stale finalization should not read the active payload");
  };
  backend.tryReconcileRegularWarFinalizationTriggerStateValidated_ = () => null;
  const finalizeTask = tasks.find((task) => task.type === "finalize");

  const result = backend.executeAutoRefreshFinalizeTask_(current, finalizeTask, Date.now());

  assert.equal(result.status, "stale");
  assert.equal(activePayloadReads, 0);
  assert.equal(backend.readPublishedActiveVersionId_(), "source-2");
  assert.equal(backend.firebaseRequestJson_("internal/autoRefresh/runs/run-1", "GET"), null);
  assert.equal(backend.firebaseRequestJson_("activeVersions/run-1", "GET"), null);
});

test("queue finalization refuses to publish when a metric shard is missing", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildRosterData());
  const { runId, current, tasks } = setupQueueRun(backend, data, {
    rosterIds: ["main"],
    currentTaskIndex: 2,
    processedTasks: 2,
    processedRosters: 1,
  });
  backend.firebaseRequestJson_("activeVersions/run-1/rosters/main", "PUT", backend.encodeFirebaseObjectKeysRecursive_(data.rosters[0]));
  backend.writeAutoRefreshRunShard_(runId, "rosterWrites/main", { rosterId: "main", versionId: runId }, "PUT");
  backend.writeAutoRefreshRunShard_(runId, "warResults/main", { rosterId: "main", rosterShardWritten: true, issues: [] }, "PUT");
  backend.readActiveRosterSnapshot_ = () => ({ rosterData: data, text: JSON.stringify(data) });
  const finalizeTask = tasks.find((task) => task.type === "finalize");

  assert.throws(
    () => backend.executeAutoRefreshFinalizeTask_(current, finalizeTask, Date.now()),
    /missing metric result shard: main/,
  );
  assert.equal(backend.firebaseRequestJson_("activePublished/currentVersionId", "GET"), null);
});

test("queue finalization aborts when the active source fingerprint changed", () => {
  const backend = installMemoryFirebase(loadBackend());
  const sourceData = backend.validateRosterData_(buildRosterData());
  const changedSource = backend.validateRosterData_(Object.assign({}, buildRosterData(), { pageTitle: "Changed" }));
  const { runId, current, tasks } = setupQueueRun(backend, sourceData, {
    rosterIds: ["main"],
    currentTaskIndex: 2,
    processedTasks: 2,
    processedRosters: 1,
  });
  backend.firebaseRequestJson_("activeVersions/run-1/rosters/main", "PUT", backend.encodeFirebaseObjectKeysRecursive_(sourceData.rosters[0]));
  backend.writeAutoRefreshRunShard_(runId, "rosterWrites/main", { rosterId: "main", versionId: runId }, "PUT");
  backend.writeAutoRefreshRunShard_(runId, "warResults/main", { rosterId: "main", rosterShardWritten: true, issues: [] }, "PUT");
  backend.writeAutoRefreshRunShard_(runId, "metricResults/main", { byTag: {}, tags: [] }, "PUT");
  backend.readActiveRosterSnapshot_ = () => ({ rosterData: changedSource, text: JSON.stringify(changedSource) });
  backend.tryReconcileRegularWarFinalizationTriggerStateValidated_ = () => null;
  const finalizeTask = tasks.find((task) => task.type === "finalize");

  const result = backend.executeAutoRefreshFinalizeTask_(current, finalizeTask, Date.now());

  assert.equal(result.stale, true);
  assert.equal(backend.firebaseRequestJson_("activePublished/currentVersionId", "GET"), null);
  assert.equal(backend.readAutoRefreshQueueCurrent_(), null);
  assert.equal(backend.__properties.get("AUTO_REFRESH_LAST_RUN_STATUS"), "stale");
  assert.equal(backend.firebaseRequestJson_("internal/autoRefresh/runs/run-1", "GET"), null);
  assert.equal(backend.firebaseRequestJson_("activeVersions/run-1", "GET"), null);
});

test("selected complete canonical version terminalizes with missing internal task and source markers", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildRosterData());
  const { runId, current, tasks } = setupQueueRun(backend, data, {
    rosterIds: ["main"],
    currentTaskIndex: 3,
    processedTasks: 2,
    processedRosters: 1,
  });
  backend.writeActiveRosterVersionShards_(runId, data, { source: "auto-refresh", runId, publishedAt: "2026-05-25T00:00:00.000Z", publish: true });
  backend.firebaseRequestJson_(`internal/autoRefresh/runs/${runId}/source`, "DELETE");
  backend.firebaseRequestJson_(`internal/autoRefresh/runs/${runId}/tasks`, "DELETE");
  backend.firebaseRequestJson_(`internal/autoRefresh/runs/${runId}/results`, "DELETE");
  backend.firebaseRequestJson_(`internal/autoRefresh/runs/${runId}/rosterWrites`, "DELETE");
  let activeReads = 0;
  let cloudflarePublishSawClearedQueue = false;
  backend.readActiveRosterSnapshot_ = () => {
    activeReads++;
    throw new Error("active read intentionally skipped in test");
  };
  const publishOptions = [];
  backend.publishCloudflarePublicDataSnapshot_ = (options) => {
    publishOptions.push(clone(options));
    cloudflarePublishSawClearedQueue = backend.readAutoRefreshQueueCurrent_() === null;
    return {
      ok: true,
      active: {
        ok: true,
        versionId: runId,
        publicResult: { ok: true, putCount: 6 },
        botResult: { ok: true, putCount: 4 },
      },
      cwlLeagueSignups: { ok: true, putCount: 1 },
      seasonEvents: { ok: true, putCount: 3, deleteCount: 1 },
    };
  };
  backend.verifyCloudflarePublicActiveVersionId_ = (versionId) => ({
    ok: true,
    statusCode: 200,
    expectedVersionId: versionId,
    actualVersionId: versionId,
  });
  const finalizeTask = tasks.find((task) => task.type === "finalize");

  const result = backend.executeAutoRefreshFinalizeTask_(current, finalizeTask, Date.now());

  assert.equal(result.status, "completed");
  assert.equal(result.alreadyPublished, true);
  assert.equal(activeReads, 0);
  assert.equal(publishOptions.length, 0);
  assert.equal(cloudflarePublishSawClearedQueue, false);
  assert.equal(result.skipPostTickMirrorRepair, true);
  assert.equal(backend.readAutoRefreshQueueCurrent_(), null);
  assert.equal(backend.firebaseRequestJson_("internal/autoRefresh/runs/run-1", "GET"), null);
});

test("queue worker recovers after partial completion by continuing at the next pending task", () => {
  const backend = installMemoryFirebase(loadBackend());
  const { runId, taskIds } = setupQueueRun(backend, buildRosterData(), {
    rosterIds: ["main", "second"],
    currentTaskIndex: 1,
    processedTasks: 1,
    processedRosters: 1,
  });
  const data = backend.validateRosterData_(buildRosterData());
  backend.firebaseRequestJson_("activeVersions/run-1/rosters/main", "PUT", backend.encodeFirebaseObjectKeysRecursive_(data.rosters[0]));
  backend.writeAutoRefreshRunShard_(runId, "rosterWrites/main", { rosterId: "main", versionId: runId }, "PUT");
  backend.writeAutoRefreshRunShard_(runId, "warResults/main", { rosterId: "main", rosterShardWritten: true, issues: [] }, "PUT");
  backend.writeAutoRefreshRunShard_(runId, "metricResults/main", { byTag: {}, tags: [] }, "PUT");
  const mainTask = backend.readAutoRefreshTask_(runId, taskIds[1]);
  mainTask.status = "completed";
  mainTask.completedAt = "2026-05-25T00:00:00.000Z";
  backend.writeAutoRefreshTask_(runId, mainTask);
  let processedRosterId = "";
  backend.fetchClanMembersSnapshot_ = () => ({ clanTag: "#CLAN2", members: [], metricsMembers: [] });
  backend.processRefreshAllRosterPipelineIntoAccumulator_ = (rosterData, rosterId, _options, accumulator) => {
    processedRosterId = rosterId;
    accumulator.perRoster.push({ rosterId, ok: true, issueCount: 0, issues: [] });
    return { rosterData, pipelineResult: { memberTracking: { capturedPlayers: 0 } } };
  };

  const result = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });
  const current = backend.readAutoRefreshQueueCurrent_();

  assert.equal(result.inProgress, true);
  assert.equal(processedRosterId, "second");
  assert.equal(current.currentTaskIndex, 3);
  assert.equal(current.processedRosters, 2);
});

test("queue worker retries a stale running roster task instead of waiting", () => {
  const backend = installMemoryFirebase(loadBackend());
  const sourceData = buildRosterData();
  sourceData.rosters[0].trackingMode = "regularWar";
  const { runId, current, tasks } = setupQueueRun(backend, sourceData, {
    rosterIds: ["main"],
  });
  const rosterTask = firstRosterTask(tasks);
  const staleAt = new Date(Date.now() - 20 * 60 * 1000).toISOString();
  rosterTask.status = "running";
  rosterTask.startedAt = staleAt;
  rosterTask.updatedAt = staleAt;
  rosterTask.attempts = 1;
  backend.writeAutoRefreshRunShard_(runId, "tasks/" + backend.encodeFirebaseObjectKey_(rosterTask.taskId), rosterTask, "PUT");
  current.currentTaskIndex = rosterTask.index;
  current.processedTasks = rosterTask.index;
  backend.writeAutoRefreshQueueCurrent_(current, false);
  let pipelineCalls = 0;
  backend.fetchClanMembersSnapshot_ = () => ({
    clanTag: "#CLAN",
    members: [{ tag: "#PLAYER", name: "Player", townHallLevel: 16 }],
    metricsMembers: [{ tag: "#PLAYER", name: "Player", trophies: 5000 }],
  });
  backend.processRefreshAllRosterPipelineIntoAccumulator_ = (rosterData, rosterId, _options, accumulator) => {
    pipelineCalls++;
    accumulator.perRoster.push({ rosterId, ok: true, issueCount: 0, issues: [] });
    return {
      rosterData,
      pipelineResult: { memberTracking: { capturedPlayers: 1 } },
    };
  };

  const result = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });
  const updatedTask = backend.readAutoRefreshTask_(runId, rosterTask.taskId);
  const updatedCurrent = backend.readAutoRefreshQueueCurrent_();

  assert.equal(result.inProgress, true);
  assert.notEqual(result.reason, "taskRunning");
  assert.equal(pipelineCalls, 1);
  assert.equal(updatedTask.status, "completed");
  assert.equal(updatedCurrent.processedRosters, 1);
});

test("queue worker synthesizes finalization when persisted task list has no finalize task", () => {
  const backend = installMemoryFirebase(loadBackend());
  const data = backend.validateRosterData_(buildRosterData());
  const { runId, current } = setupQueueRun(backend, data, {
    rosterIds: ["main"],
    sourceVersionId: "source-1",
  });
  backend.firebaseRequestJson_("activePublished/currentVersionId", "PUT", "source-1");
  stageCompletedRosterOutputs(backend, runId, data, ["main"]);
  const keptTaskIds = [];
  for (const taskId of current.taskIds) {
    const task = backend.readAutoRefreshTask_(runId, taskId);
    if (task.type === "finalize") continue;
    task.status = "completed";
    task.completedAt = "2026-05-25T00:00:00.000Z";
    backend.writeAutoRefreshTask_(runId, task);
    keptTaskIds.push(taskId);
  }
  current.taskIds = keptTaskIds;
  current.taskCount = keptTaskIds.length;
  current.currentTaskIndex = keptTaskIds.length;
  current.processedTasks = keptTaskIds.length;
  current.processedRosters = 1;
  backend.writeAutoRefreshQueueCurrent_(current, false);
  backend.readActiveRosterSnapshot_ = () => {
    throw new Error("synthetic finalization should use source metadata and run shards");
  };
  backend.tryReconcileRegularWarFinalizationTriggerStateValidated_ = () => null;
  backend.tryReconcileCurrentSeasonEventsForAutoRefresh_ = () => null;
  installCloudflareMirrorSuccess(backend);

  const result = backend.continueAutoRefreshQueueWorker_({ executionStartMs: Date.now() });

  assert.equal(result.status, "completed");
  assert.equal(backend.readPublishedActiveVersionId_(), runId);
  assert.equal(backend.readAutoRefreshQueueCurrent_(), null);
  assert.equal(backend.firebaseRequestJson_("internal/autoRefresh/runs/run-1", "GET"), null);
});

test("queue worker clears stale auto-refresh lock after timeout-shaped finalization", () => {
  const backend = installMemoryFirebase(loadBackend());
  backend.__properties.set("AUTO_REFRESH_ENABLED", "true");
  const { runId, current, tasks } = setupQueueRun(backend, buildRosterData(), {
    rosterIds: ["main"],
    currentTaskIndex: 3,
    processedTasks: 2,
    processedRosters: 1,
    status: "finalizing",
  });
  const finalizeTask = tasks.find((task) => task.type === "finalize");
  finalizeTask.status = "running";
  finalizeTask.startedAt = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  finalizeTask.updatedAt = finalizeTask.startedAt;
  backend.writeAutoRefreshRunShard_(runId, "tasks/" + backend.encodeFirebaseObjectKey_(finalizeTask.taskId), finalizeTask, "PUT");
  current.status = "finalizing";
  current.phase = "cloudflare-publish";
  current.taskSummary = {
    taskId: finalizeTask.taskId,
    type: "finalize",
    startedAt: finalizeTask.startedAt,
    updatedAt: finalizeTask.updatedAt,
  };
  backend.writeAutoRefreshQueueCurrent_(current, false);
  backend.__properties.set("ACTIVE_ROSTER_JOB_LOCK", JSON.stringify({
    token: "stale-auto-refresh",
    owner: "auto-refresh-worker",
    expiresAt: Date.now() + 10 * 60 * 1000,
  }));

  const result = backend.autoRefreshWorkerTick();

  assert.equal(result.inProgress, true);
  assert.equal(result.reason, "overlap");
  assert.equal(result.lockRecovery.cleared, true);
  assert.equal(result.lockRecovery.taskId, finalizeTask.taskId);
  assert.equal(backend.__properties.get("ACTIVE_ROSTER_JOB_LOCK"), undefined);
  assert.equal(backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshWorkerTick").length, 1);
});

test("expired lock and stale worker triggers are cleaned up", () => {
  const backend = installMemoryFirebase(loadBackend());
  backend.__properties.set("AUTO_REFRESH_ENABLED", "true");
  backend.__properties.set("ACTIVE_ROSTER_JOB_LOCK", JSON.stringify({
    token: "stale",
    owner: "previous-worker",
    expiresAt: Date.now() - 1,
  }));
  backend.scheduleAutoRefreshJobResume_();

  const result = backend.autoRefreshWorkerTick();
  const resumeTriggers = backend.__triggers.filter((trigger) => trigger.getHandlerFunction() === "autoRefreshWorkerTick");

  assert.equal(result.skipped, true);
  assert.equal(result.reason, "noRun");
  assert.equal(backend.__properties.get("ACTIVE_ROSTER_JOB_LOCK"), undefined);
  assert.equal(resumeTriggers.length, 0);
  assert.equal(backend.__properties.get("AUTO_REFRESH_JOB_TRIGGER_ID"), undefined);
});

test("the regular-war end trigger commits captured player evidence before publishing its roster update", () => {
  const backend = installMemoryFirebase(loadBackend());
  backend.__properties.set("AUTO_REFRESH_ENABLED", "true");
  const sourceData = buildRosterData();
  sourceData.playerWarPerformance = backend.createEmptyPlayerWarPerformanceStore_({ stage: "active" });
  const candidate = backend.buildPlayerWarEventCandidate_({
    kind: "regular",
    warKey: "regular-war-ended-1",
    clanTag: "#CLAN",
    rosterId: "main",
    observedAt: "2026-08-13T10:02:00.000Z",
    authorityLevel: "authoritative",
    complete: true,
    classification: "exact",
    contributionsByTag: {
      "#PLAYER": {
        stats: { possibleAttacks: 2, usedAttacks: 1, attacksMade: 1, attacksMissed: 1 },
        form: { possibleAttacks: 2, usedAttacks: 1, attacksMade: 1, attacksMissed: 1, countedAttacks: 1, starsTotal: 2, totalDestruction: 80 },
      },
    },
  });
  let publishedRosterData = null;
  let finalizedCandidates = [];

  backend.readActiveRosterSnapshot_ = () => ({ rosterData: clone(sourceData) });
  backend.listDueRegularWarRosterIdsValidated_ = () => ["main"];
  backend.reconcileRegularWarFinalizationTriggerStateValidated_ = () => null;
  backend.reconcileRegularWarFinalizationTriggerState_ = () => null;
  backend.finalizePlayerWarEventCandidatesToCurrent_ = (_sourceStore, candidates) => {
    finalizedCandidates = clone(candidates);
    const store = backend.createEmptyPlayerWarPerformanceStore_({ stage: "active" });
    store.byTag["#PLAYER"] = { marker: "committed" };
    return { store };
  };
  backend.writeAutoRefreshedActiveRosterData_ = (_source, refreshed) => {
    publishedRosterData = clone(refreshed);
    return { changed: true, rosterData: clone(refreshed) };
  };
  backend.runRefreshAllRostersCore_ = (_reader, options) => {
    backend.emitPlayerWarEventCandidate_(candidate);
    const result = { rosterData: clone(sourceData), processedRosters: 1, issueCount: 0 };
    options.onAfterRun(result);
    return result;
  };

  const result = backend.regularWarFinalizationTickInternal_();

  assert.equal(result.ok, true);
  assert.equal(finalizedCandidates.length, 1);
  assert.equal(finalizedCandidates[0].eventId, candidate.eventId);
  assert.equal(publishedRosterData.playerWarPerformance.byTag["#PLAYER"].marker, "committed");
});

test("captured regular-war evidence commits once and replays idempotently", () => {
  const backend = installMemoryFirebase(loadBackend());
  const sourceStore = backend.createEmptyPlayerWarPerformanceStore_({ stage: "active" });
  const candidate = backend.buildPlayerWarEventCandidate_({
    kind: "regular",
    warKey: "regular-war-idempotent-1",
    clanTag: "#CLAN",
    rosterId: "main",
    observedAt: "2026-08-13T11:02:00.000Z",
    authorityLevel: "authoritative",
    complete: true,
    classification: "exact",
    contributionsByTag: {
      "#PLAYER": {
        stats: { possibleAttacks: 2, usedAttacks: 1, attacksMade: 1, attacksMissed: 1 },
        form: { possibleAttacks: 2, usedAttacks: 1, attacksMade: 1, attacksMissed: 1, countedAttacks: 1, starsTotal: 2, totalDestruction: 80 },
      },
    },
  });

  const first = backend.finalizePlayerWarEventCandidatesToCurrent_(sourceStore, [candidate], {
    stage: "active",
    nowIso: "2026-08-13T11:03:00.000Z",
  });
  const second = backend.finalizePlayerWarEventCandidatesToCurrent_(sourceStore, [candidate], {
    stage: "active",
    nowIso: "2026-08-13T11:04:00.000Z",
  });
  const persisted = backend.decodeFirebaseObjectKeysRecursive_(
    backend.firebaseRequestJson_("private/playerWarPerformance/current", "GET"),
  );

  assert.equal(first.acceptedCount, 1);
  assert.equal(second.acceptedCount, 0);
  assert.equal(second.results[0].idempotent, true);
  assert.equal(persisted.meta.eventCount, 1);
  assert.equal(persisted.byTag["#PLAYER"].regular.possibleAttacks, 2);
  assert.equal(persisted.byTag["#PLAYER"].regular.attacksMissed, 1);
  assert.equal(persisted.byTag["#PLAYER"].recentRegularWarForm.length, 1);
});
