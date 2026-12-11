// War domain models, aggregation, finalization, and repair helpers.

const REGULAR_WAR_ATTACK_CONTEXT_SCHEMA_VERSION = 1;
const REGULAR_WAR_ATTACK_CONTEXT_MAX_ATTACKS = 4;
const WAR_ATTACK_HISTORY_LIMIT = 16;

// Reminder evidence belongs to one API observation of one war, never a season
// aggregate. Missing attack arrays mean zero attacks in the Clash API; malformed
// arrays, incomplete lineups and inconsistent totals must fail closed.
function buildAttackReminderWarSnapshot_(warRaw, clanTagRaw, mode, warTagRaw, observedAtRaw) {
	const war = warRaw && typeof warRaw === "object" ? warRaw : {};
	const meta = war.currentWarMeta || war;
	const sides = getWarSidesForClan_(war, normalizeTag_(clanTagRaw));
	if (!sides || (mode !== "regular" && mode !== "cwl")) return null;
	const state = normalizeWarState_(meta.state || war.state);
	const teamSize = Number(meta.teamSize);
	const allowed = mode === "cwl" ? 1 : Number(meta.attacksPerMember);
	const startMs = parseIsoToMs_(meta.startTime);
	const endMs = parseIsoToMs_(meta.endTime);
	const observedMs = parseIsoToMs_(observedAtRaw || war._warObservedAt);
	if (["preparation", "inwar", "warended"].indexOf(state) < 0 ||
		!Number.isInteger(teamSize) || teamSize < 1 || teamSize > 100 ||
		!Number.isInteger(allowed) || allowed < 1 || allowed > 4 ||
		!startMs || endMs <= startMs || !observedMs) return null;
	const byTag = {};
	const seenTags = {};
	for (const side of [sides.side, sides.opponentSide]) {
		if (!side || !Array.isArray(side.members) || side.members.length !== teamSize) return null;
		let totalAttacks = 0;
		for (const member of side.members) {
			const tag = normalizeTag_(member && member.tag);
			if (!isValidPlayerTag_(tag) || seenTags[tag] ||
				(member.attacks !== undefined && !Array.isArray(member.attacks))) return null;
			seenTags[tag] = true;
			const attacks = member.attacks || [];
			if (attacks.length > allowed) return null;
			const orders = {};
			for (const attack of attacks) {
				if (!attack || typeof attack !== "object" || Array.isArray(attack) ||
					!isValidPlayerTag_(attack.defenderTag) ||
					!Number.isInteger(attack.stars) || attack.stars < 0 || attack.stars > 3 ||
					(attack.attackerTag != null && normalizeTag_(attack.attackerTag) !== tag)) return null;
				if (attack.order != null) {
					if (!Number.isInteger(attack.order) || attack.order < 1 || orders[attack.order]) return null;
					orders[attack.order] = true;
				}
			}
			totalAttacks += attacks.length;
			if (side === sides.side) byTag[tag] = {
				name: String(member.name || tag).replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 80),
				attacksUsed: attacks.length,
			};
		}
		if ((state !== "preparation" || side.attacks != null) &&
			(!Number.isInteger(side.attacks) || side.attacks !== totalAttacks)) return null;
	}
	return sanitizeAttackReminderWarSnapshot_({
		mode: mode, warId: mode === "cwl" ? normalizeTag_(warTagRaw) : getStableRegularWarKey_(war, clanTagRaw),
		clanTag: normalizeTag_(sides.side.tag), clanName: String(sides.side.name || ""),
		state: state, startTime: new Date(startMs).toISOString(), endTime: new Date(endMs).toISOString(),
		observedAt: new Date(observedMs).toISOString(), teamSize: teamSize, attacksAllowed: allowed,
		complete: true, authoritative: true, byTag: byTag,
	});
}

function sanitizeAttackReminderWarSnapshot_(raw) {
	if (!raw || raw.complete !== true || raw.authoritative !== true ||
		(raw.mode !== "regular" && raw.mode !== "cwl")) return null;
	const clanTag = normalizeTag_(raw.clanTag);
	const warId = String(raw.warId || "").trim();
	const state = normalizeWarState_(raw.state);
	const startMs = parseIsoToMs_(raw.startTime), endMs = parseIsoToMs_(raw.endTime), observedMs = parseIsoToMs_(raw.observedAt);
	const allowed = raw.attacksAllowed, size = raw.teamSize;
	if (!isValidClanTag_(clanTag) || !warId || warId.length > 240 ||
		(raw.mode === "cwl" && !isValidPlayerTag_(warId)) ||
		(raw.mode === "regular" && warId.split("|")[0] !== clanTag) ||
		["preparation", "inwar", "warended"].indexOf(state) < 0 || !startMs || endMs <= startMs || !observedMs ||
		!Number.isInteger(size) || size < 1 || size > 100 ||
		!Number.isInteger(allowed) || allowed < 1 || allowed > 4 || (raw.mode === "cwl" && allowed !== 1) ||
		!raw.byTag || typeof raw.byTag !== "object" || Array.isArray(raw.byTag)) return null;
	const byTag = {};
	for (const key of Object.keys(raw.byTag)) {
		const tag = normalizeTag_(key), entry = raw.byTag[key];
		if (!isValidPlayerTag_(tag) || byTag[tag] || !entry || !Number.isInteger(entry.attacksUsed) ||
			entry.attacksUsed < 0 || entry.attacksUsed > allowed) return null;
		byTag[tag] = { name: String(entry.name || tag).slice(0, 80), attacksUsed: entry.attacksUsed,
			attacksAllowed: allowed, attacksRemaining: allowed - entry.attacksUsed };
	}
	if (Object.keys(byTag).length !== size) return null;
	return { mode: raw.mode, warId: warId, clanTag: clanTag, clanName: String(raw.clanName || "").slice(0, 80),
		state: state, startTime: new Date(startMs).toISOString(), endTime: new Date(endMs).toISOString(),
		observedAt: new Date(observedMs).toISOString(), teamSize: size, attacksAllowed: allowed,
		complete: true, authoritative: true, byTag: byTag };
}

// Keep at most one result per war. Pending attacks have no result and cannot
// become missed-attack evidence before the war ends.
function sanitizeCwlAttackResults_(resultsRaw) {
	const byWar = {};
	const results = Array.isArray(resultsRaw) ? resultsRaw : [];
	for (let i = 0; i < results.length; i++) {
		const result = results[i];
		if (!result || typeof result !== "object") continue;
		const warId = String(result.warId || "").trim().slice(0, 180);
		if (!warId || (result.missed !== true && (!Number.isInteger(result.stars) || result.stars < 0 || result.stars > 3))) continue;
		const delta = result.townHallDelta;
		const endedMs = parseIsoToMs_(result.endedAt);
		byWar[warId] = {
			warId: warId,
			endedAt: endedMs > 0 ? new Date(endedMs).toISOString() : "",
			missed: result.missed === true,
			stars: result.missed === true ? 0 : result.stars,
			destruction: Math.min(100, toNonNegativeInt_(result.destruction)),
			townHallDelta: Number.isInteger(delta) ? Math.max(-18, Math.min(18, delta)) : null,
		};
		if (result.moderationComparable === true && !byWar[warId].missed && delta === 0) {
			byWar[warId].moderationComparable = true;
		}
	}
	return Object.keys(byWar).map(function (key) { return byWar[key]; })
		.sort(function (a, b) { return b.endedAt.localeCompare(a.endedAt) || a.warId.localeCompare(b.warId); }).slice(0, 8);
}

// Create an empty CWL stat entry.
function createEmptyCwlStatEntry_() {
	return {
		starsTotal: 0,
		daysInLineup: 0,
		resolvedWarDays: 0,
		attacksMade: 0,
		missedAttacks: 0,
		threeStarCount: 0,
		totalDestruction: 0,
		countedAttacks: 0,
		currentWarAttackPending: 0,
		hitUpCount: 0,
		hitDownCount: 0,
		sameThHitCount: 0,
		defenseAttacksReceived: 0,
		successfulDefensiveAttacks: 0,
		attackedDefenseDays: 0,
		defenseHolds: 0,
		threeStarAttacksConceded: 0,
		defenseStarsConceded: 0,
		bestStarsConceded: 0,
		bestDestructionConceded: 0,
		unattackedDefenseDays: 0,
	};
}

// Create an empty regular war current entry.
function createEmptyRegularWarCurrentEntry_(attacksAllowedRaw) {
	const attacksAllowed = toNonNegativeInt_(attacksAllowedRaw);
	return {
		inWar: false,
		mapPosition: null,
		townHallLevel: 0,
		attacksAllowed: attacksAllowed,
		attacksUsed: 0,
		attacksRemaining: attacksAllowed,
		starsTotal: 0,
		totalDestruction: 0,
		countedAttacks: 0,
		threeStarCount: 0,
		opponentAttacks: 0,
		missedAttacks: 0,
		hitUpCount: 0,
		sameThHitCount: 0,
		hitDownCount: 0,
	};
}

// Create an empty regular war aggregate entry.
function createEmptyRegularWarAggregateEntry_() {
	return {
		warsInLineup: 0,
		attacksMade: 0,
		attacksMissed: 0,
		starsTotal: 0,
		totalDestruction: 0,
		countedAttacks: 0,
		threeStarCount: 0,
		hitUpCount: 0,
		sameThHitCount: 0,
		hitDownCount: 0,
	};
}

// Sanitize regular war current entry.
function sanitizeRegularWarCurrentEntry_(entryRaw, attacksAllowedRaw) {
	const entry = entryRaw && typeof entryRaw === "object" ? entryRaw : {};
	const out = createEmptyRegularWarCurrentEntry_(entry.attacksAllowed != null ? entry.attacksAllowed : attacksAllowedRaw);
	out.inWar = toBooleanFlag_(entry.inWar);
	out.mapPosition = entry.mapPosition == null ? null : toNonNegativeInt_(entry.mapPosition);
	out.townHallLevel = toNonNegativeInt_(entry.townHallLevel);
	out.attacksAllowed = toNonNegativeInt_(entry.attacksAllowed != null ? entry.attacksAllowed : attacksAllowedRaw);
	out.attacksUsed = toNonNegativeInt_(entry.attacksUsed);
	out.attacksRemaining = toNonNegativeInt_(entry.attacksRemaining != null ? entry.attacksRemaining : Math.max(0, out.attacksAllowed - out.attacksUsed));
	out.starsTotal = toNonNegativeInt_(entry.starsTotal);
	out.totalDestruction = toNonNegativeInt_(entry.totalDestruction);
	out.countedAttacks = toNonNegativeInt_(entry.countedAttacks);
	out.threeStarCount = toNonNegativeInt_(entry.threeStarCount);
	out.opponentAttacks = toNonNegativeInt_(entry.opponentAttacks);
	out.missedAttacks = toNonNegativeInt_(entry.missedAttacks);
	out.hitUpCount = toNonNegativeInt_(entry.hitUpCount);
	out.sameThHitCount = toNonNegativeInt_(entry.sameThHitCount);
	out.hitDownCount = toNonNegativeInt_(entry.hitDownCount);
	return out;
}

// Sanitize regular war aggregate entry.
function sanitizeRegularWarAggregateEntry_(entryRaw) {
	const entry = entryRaw && typeof entryRaw === "object" ? entryRaw : {};
	const out = createEmptyRegularWarAggregateEntry_();
	out.warsInLineup = toNonNegativeInt_(entry.warsInLineup);
	out.attacksMade = toNonNegativeInt_(entry.attacksMade);
	out.attacksMissed = toNonNegativeInt_(entry.attacksMissed);
	out.starsTotal = toNonNegativeInt_(entry.starsTotal);
	out.totalDestruction = toNonNegativeInt_(entry.totalDestruction);
	out.countedAttacks = toNonNegativeInt_(entry.countedAttacks);
	out.threeStarCount = toNonNegativeInt_(entry.threeStarCount);
	out.hitUpCount = toNonNegativeInt_(entry.hitUpCount);
	out.sameThHitCount = toNonNegativeInt_(entry.sameThHitCount);
	out.hitDownCount = toNonNegativeInt_(entry.hitDownCount);
	return out;
}

// Create an empty war-performance stats entry.
function createEmptyWarPerformanceStats_() {
	return {
		warsInLineup: 0,
		daysInLineup: 0,
		resolvedWarDays: 0,
		possibleAttacks: 0,
		usedAttacks: 0,
		attacksMade: 0,
		attacksMissed: 0,
		starsTotal: 0,
		totalDestruction: 0,
		countedAttacks: 0,
		formEligibleAttacks: 0,
		threeStarCount: 0,
		hitUpCount: 0,
		sameThHitCount: 0,
		hitDownCount: 0,
	};
}

// Create an empty war performance entry.
function createEmptyWarPerformanceEntry_() {
	return {
		overall: createEmptyWarPerformanceStats_(),
		regular: createEmptyWarPerformanceStats_(),
		cwl: createEmptyWarPerformanceStats_(),
	};
}

// Create an empty form-eligible war-performance entry.
function createEmptyFormWarPerformanceEntry_() {
	return {
		overall: createEmptyWarPerformanceStats_(),
		regular: createEmptyWarPerformanceStats_(),
		cwl: createEmptyWarPerformanceStats_(),
	};
}

// Create an empty regular war membership entry.
function createEmptyRegularWarMembershipEntry_() {
	return {
		firstSeenAt: "",
		lastSeenAt: "",
		missingSince: "",
		status: "active",
	};
}

// Create an empty regular war lifecycle state.
function createEmptyRegularWarLifecycleState_() {
	return {
		activeWarKey: "",
		activeWarState: "notinwar",
		activeWarLastSeenAt: "",
		activeWarEndTime: "",
		finalizationStatus: "idle",
		finalizationDueAt: "",
		finalizationAttemptCount: 0,
		lastFinalizationAttemptAt: "",
		lastFinalizationError: "",
		lastFinalizedWarKey: "",
		lastFinalizedAt: "",
		lastFinalizationSource: "",
		lastFinalizationIncomplete: false,
	};
}

// Sanitize war performance stats entry.
function sanitizeWarPerformanceStatsEntry_(entryRaw) {
	const entry = entryRaw && typeof entryRaw === "object" ? entryRaw : {};
	const out = createEmptyWarPerformanceStats_();
	out.warsInLineup = toNonNegativeInt_(entry.warsInLineup);
	out.daysInLineup = toNonNegativeInt_(entry.daysInLineup);
	out.resolvedWarDays = toNonNegativeInt_(entry.resolvedWarDays);
	out.possibleAttacks = toNonNegativeInt_(
		entry.possibleAttacks != null
			? entry.possibleAttacks
			: toNonNegativeInt_(entry.attacksMade) + toNonNegativeInt_(entry.attacksMissed),
	);
	out.usedAttacks = toNonNegativeInt_(entry.usedAttacks != null ? entry.usedAttacks : entry.attacksMade);
	out.attacksMade = toNonNegativeInt_(entry.attacksMade);
	out.attacksMissed = toNonNegativeInt_(entry.attacksMissed);
	out.starsTotal = toNonNegativeInt_(entry.starsTotal);
	out.totalDestruction = toNonNegativeInt_(entry.totalDestruction);
	out.countedAttacks = toNonNegativeInt_(entry.countedAttacks);
	out.formEligibleAttacks = toNonNegativeInt_(entry.formEligibleAttacks != null ? entry.formEligibleAttacks : entry.countedAttacks);
	out.threeStarCount = toNonNegativeInt_(entry.threeStarCount);
	out.hitUpCount = toNonNegativeInt_(entry.hitUpCount);
	out.sameThHitCount = toNonNegativeInt_(entry.sameThHitCount);
	out.hitDownCount = toNonNegativeInt_(entry.hitDownCount);
	// Older aggregates did not retain every attack outcome. An absent count
	// leaves that part of the star breakdown unknown.
	const counts = entry.starCounts;
	if (Array.isArray(counts) && counts.length === 4 && counts.every((count) => Number.isSafeInteger(count) && count >= 0) &&
		counts.reduce((sum, count) => sum + count, 0) <= out.countedAttacks && counts.some(Boolean)) {
		out.starCounts = counts.slice();
	}
	if (isWarAttackStarSequence_(entry.attackStars) && entry.attackStars.length === out.countedAttacks) {
		out.attackStars = entry.attackStars.slice();
	}
	return out;
}

function isWarAttackStarSequence_(stars) {
	return Array.isArray(stars) && stars.length > 0 && stars.length <= REGULAR_WAR_ATTACK_CONTEXT_MAX_ATTACKS &&
		stars.every((value) => Number.isInteger(value) && value >= 0 && value <= 3);
}

function sanitizeRecentWarAttacks_(historyRaw) {
	const history = Array.isArray(historyRaw) ? historyRaw : [];
	return history.filter((war) => war && war.warId && parseIsoToMs_(war.endedAt) > 0 && isWarAttackStarSequence_(war.stars))
		.map((war) => ({ warId: String(war.warId), endedAt: new Date(parseIsoToMs_(war.endedAt)).toISOString(), stars: war.stars.slice() }))
		.sort((left, right) => right.endedAt.localeCompare(left.endedAt) || left.warId.localeCompare(right.warId))
		.slice(0, WAR_ATTACK_HISTORY_LIMIT);
}

function sanitizeWarAttackHistory_(entry, historyRaw) {
	const history = historyRaw && typeof historyRaw === "object" ? historyRaw : {};
	const regular = sanitizeRecentWarAttacks_(history.regular);
	const cwl = sanitizeRecentWarAttacks_(history.cwl);
	if (regular.length || cwl.length) entry.recentAttacks = { regular: regular, cwl: cwl };
}

function updateRecentWarAttacks_(entry, mode, warId, endedAt, stars) {
	const history = entry.recentAttacks || {};
	const existing = history[mode] || [];
	const next = existing.filter((war) => war.warId !== warId);
	if (isWarAttackStarSequence_(stars) && parseIsoToMs_(endedAt) > 0) next.push({ warId: warId, endedAt: endedAt, stars: stars });
	if (!next.length && !existing.length) return;
	history[mode] = sanitizeRecentWarAttacks_(next);
	if (history.regular?.length || history.cwl?.length) entry.recentAttacks = history;
	else delete entry.recentAttacks;
}

// Sanitize one compact regular-war attack context item. Context is deliberately
// numeric and tag-free because it is projected into the bounded public read
// model; raw opponent rosters remain only in the transient Clash response.
function sanitizeRegularWarAttackContextAttack_(entryRaw) {
	const entry = entryRaw && typeof entryRaw === "object" ? entryRaw : {};
	const signed = function (valueRaw) {
		const value = Number(valueRaw);
		return isFinite(value) ? Math.max(-100, Math.min(100, Math.trunc(value))) : 0;
	};
	return {
		attackNumber: Math.min(REGULAR_WAR_ATTACK_CONTEXT_MAX_ATTACKS, toNonNegativeInt_(entry.attackNumber)),
		order: Math.min(10000, toNonNegativeInt_(entry.order)),
		ownAttackOrdinal: Math.min(1000, toNonNegativeInt_(entry.ownAttackOrdinal)),
		targetMapPosition: Math.min(100, toNonNegativeInt_(entry.targetMapPosition)),
		targetTownHallLevel: Math.min(100, toNonNegativeInt_(entry.targetTownHallLevel)),
		mapUp: signed(entry.mapUp),
		townHallDelta: signed(entry.townHallDelta),
		mirrorStarsBefore: Math.min(3, toNonNegativeInt_(entry.mirrorStarsBefore)),
		targetStarsBefore: Math.min(3, toNonNegativeInt_(entry.targetStarsBefore)),
		reasonableTargetsAvailable: Math.min(100, toNonNegativeInt_(entry.reasonableTargetsAvailable)),
		stars: Math.min(3, toNonNegativeInt_(entry.stars)),
		destruction: Math.min(100, toNonNegativeInt_(entry.destruction)),
		newStars: Math.min(3, toNonNegativeInt_(entry.newStars)),
		formEligible: toBooleanFlag_(entry.formEligible),
		mirrorResolved: toBooleanFlag_(entry.mirrorResolved),
		targetResolved: toBooleanFlag_(entry.targetResolved),
		hitMirror: toBooleanFlag_(entry.hitMirror),
		forcedHardTarget: toBooleanFlag_(entry.forcedHardTarget),
	};
}

// Sanitize one player's bounded regular-war context.
function sanitizeRegularWarAttackContext_(contextRaw) {
	const context = contextRaw && typeof contextRaw === "object" ? contextRaw : {};
	const medianRaw = Number(context.lineupMedianTownHall);
	return {
		schemaVersion: REGULAR_WAR_ATTACK_CONTEXT_SCHEMA_VERSION,
		teamSize: Math.min(100, toNonNegativeInt_(context.teamSize)),
		attacksPerMember: Math.min(REGULAR_WAR_ATTACK_CONTEXT_MAX_ATTACKS, toNonNegativeInt_(context.attacksPerMember)),
		playerMapPosition: Math.min(100, toNonNegativeInt_(context.playerMapPosition)),
		playerTownHallLevel: Math.min(100, toNonNegativeInt_(context.playerTownHallLevel)),
		mirrorTownHallLevel: Math.min(100, toNonNegativeInt_(context.mirrorTownHallLevel)),
		lineupMedianTownHall: isFinite(medianRaw) && medianRaw > 0 ? Math.min(100, Math.round(medianRaw * 2) / 2) : 0,
		totalOwnAttacksMade: Math.min(1000, toNonNegativeInt_(context.totalOwnAttacksMade)),
		maxOwnAttacks: Math.min(1000, toNonNegativeInt_(context.maxOwnAttacks)),
		attacks: (Array.isArray(context.attacks) ? context.attacks : [])
			.slice(0, REGULAR_WAR_ATTACK_CONTEXT_MAX_ATTACKS)
			.map(sanitizeRegularWarAttackContextAttack_),
	};
}

// Sanitize player-tag keyed context without retaining any unbounded payload.
function sanitizeRegularWarAttackContextByTag_(contextByTagRaw) {
	const contextByTag = contextByTagRaw && typeof contextByTagRaw === "object" ? contextByTagRaw : {};
	const out = {};
	const tags = Object.keys(contextByTag);
	for (let i = 0; i < tags.length; i++) {
		const tag = normalizeTag_(tags[i]);
		if (!tag) continue;
		const context = sanitizeRegularWarAttackContext_(contextByTag[tags[i]]);
		if (!context.playerMapPosition && !context.playerTownHallLevel && !context.attacks.length) continue;
		out[tag] = context;
	}
	return out;
}

// Sanitize war performance entry.
function sanitizeWarPerformanceEntry_(entryRaw) {
	const entry = entryRaw && typeof entryRaw === "object" ? entryRaw : {};
	const out = createEmptyWarPerformanceEntry_();
	out.overall = sanitizeWarPerformanceStatsEntry_(entry.overall);
	out.regular = sanitizeWarPerformanceStatsEntry_(entry.regular);
	out.cwl = sanitizeWarPerformanceStatsEntry_(entry.cwl);
	sanitizeWarAttackHistory_(out, entry.recentAttacks);
	const formStatsRaw = entry.formStats && typeof entry.formStats === "object" ? entry.formStats : null;
	if (formStatsRaw) {
		const formStats = createEmptyFormWarPerformanceEntry_();
		formStats.overall = sanitizeWarPerformanceStatsEntry_(formStatsRaw.overall);
		formStats.regular = sanitizeWarPerformanceStatsEntry_(formStatsRaw.regular);
		formStats.cwl = sanitizeWarPerformanceStatsEntry_(formStatsRaw.cwl);
		if (
			hasWarPerformanceStatsData_(formStats.overall) ||
			hasWarPerformanceStatsData_(formStats.regular) ||
			hasWarPerformanceStatsData_(formStats.cwl)
		) {
			out.formStats = formStats;
		}
	}
	return out;
}

// Sanitize regular war lifecycle state.
function sanitizeRegularWarLifecycleState_(rawState) {
	const state = rawState && typeof rawState === "object" ? rawState : {};
	const finalizationStatusRaw = String(state.finalizationStatus == null ? "" : state.finalizationStatus)
		.trim()
		.toLowerCase();
	const finalizationStatus =
		finalizationStatusRaw === "tracking" ||
		finalizationStatusRaw === "retrying" ||
		finalizationStatusRaw === "finalized" ||
		finalizationStatusRaw === "provisional" ||
		finalizationStatusRaw === "exhausted"
			? finalizationStatusRaw
			: "idle";
	return {
		activeWarKey: String(state.activeWarKey == null ? "" : state.activeWarKey).trim(),
		activeWarState:
			String(state.activeWarState == null ? "" : state.activeWarState)
				.trim()
				.toLowerCase() || "notinwar",
		activeWarLastSeenAt: typeof state.activeWarLastSeenAt === "string" ? state.activeWarLastSeenAt : "",
		activeWarEndTime: typeof state.activeWarEndTime === "string" ? state.activeWarEndTime : "",
		finalizationStatus: finalizationStatus,
		finalizationDueAt: typeof state.finalizationDueAt === "string" ? state.finalizationDueAt : "",
		finalizationAttemptCount: toNonNegativeInt_(state.finalizationAttemptCount),
		lastFinalizationAttemptAt: typeof state.lastFinalizationAttemptAt === "string" ? state.lastFinalizationAttemptAt : "",
		lastFinalizationError: typeof state.lastFinalizationError === "string" ? state.lastFinalizationError : "",
		lastFinalizedWarKey: String(state.lastFinalizedWarKey == null ? "" : state.lastFinalizedWarKey).trim(),
		lastFinalizedAt: typeof state.lastFinalizedAt === "string" ? state.lastFinalizedAt : "",
		lastFinalizationSource: typeof state.lastFinalizationSource === "string" ? state.lastFinalizationSource : "",
		lastFinalizationIncomplete: toBooleanFlag_(state.lastFinalizationIncomplete),
	};
}

// Build the first scheduled finalization attempt time from a live war end time.
function buildRegularWarFinalizationInitialDueAt_(endTimeRaw) {
	const endMs = parseIsoToMs_(endTimeRaw);
	if (!(endMs > 0)) return "";
	return new Date(endMs + REGULAR_WAR_FINALIZATION_INITIAL_DELAY_MS).toISOString();
}

// Build the next retry attempt time after an unsuccessful authoritative finalization attempt.
function buildRegularWarFinalizationRetryDueAt_(attemptCountRaw, nowIsoRaw) {
	const attemptCount = toNonNegativeInt_(attemptCountRaw);
	const delayIndex = attemptCount - 1;
	if (delayIndex < 0 || delayIndex >= REGULAR_WAR_FINALIZATION_RETRY_DELAYS_MS.length) return "";
	const nowMs = parseIsoToMs_(nowIsoRaw) || Date.now();
	const delayMs = Math.max(0, toNonNegativeInt_(REGULAR_WAR_FINALIZATION_RETRY_DELAYS_MS[delayIndex]));
	return new Date(nowMs + delayMs).toISOString();
}

// Return whether a scheduled regular-war finalization attempt is due now.
function isRegularWarFinalizationDue_(lifecycleRaw, nowIsoRaw) {
	const lifecycle = sanitizeRegularWarLifecycleState_(lifecycleRaw);
	const dueMs = parseIsoToMs_(lifecycle.finalizationDueAt);
	if (!(dueMs > 0)) return false;
	const nowMs = parseIsoToMs_(nowIsoRaw) || Date.now();
	return nowMs >= dueMs;
}

// Return whether the lifecycle still has scheduled authoritative retry budget.
function hasRegularWarFinalizationRetryBudget_(lifecycleRaw) {
	const lifecycle = sanitizeRegularWarLifecycleState_(lifecycleRaw);
	return toNonNegativeInt_(lifecycle.finalizationAttemptCount) < REGULAR_WAR_FINALIZATION_RETRY_DELAYS_MS.length;
}

// Reset scheduling fields when a new live war is first observed.
function resetRegularWarFinalizationLifecycleForLiveWar_(lifecycleRaw, liveWarMetaRaw) {
	const lifecycle = sanitizeRegularWarLifecycleState_(lifecycleRaw);
	const warMeta = sanitizeRegularWarCurrentWar_(liveWarMetaRaw);
	lifecycle.activeWarEndTime = warMeta.endTime || "";
	lifecycle.finalizationStatus = "tracking";
	lifecycle.finalizationDueAt = buildRegularWarFinalizationInitialDueAt_(warMeta.endTime);
	lifecycle.finalizationAttemptCount = 0;
	lifecycle.lastFinalizationAttemptAt = "";
	lifecycle.lastFinalizationError = "";
	return lifecycle;
}

// Advance to the next scheduled finalization retry after a non-authoritative result.
function recordRegularWarFinalizationRetry_(lifecycleRaw, nowIsoRaw, reasonRaw) {
	const lifecycle = sanitizeRegularWarLifecycleState_(lifecycleRaw);
	const nowIso = typeof nowIsoRaw === "string" && nowIsoRaw ? nowIsoRaw : new Date().toISOString();
	lifecycle.finalizationAttemptCount = toNonNegativeInt_(lifecycle.finalizationAttemptCount) + 1;
	lifecycle.lastFinalizationAttemptAt = nowIso;
	lifecycle.lastFinalizationError = String(reasonRaw == null ? "" : reasonRaw).trim();
	lifecycle.finalizationDueAt = buildRegularWarFinalizationRetryDueAt_(lifecycle.finalizationAttemptCount, nowIso);
	lifecycle.finalizationStatus = lifecycle.finalizationDueAt ? "retrying" : "exhausted";
	return lifecycle;
}

// Sanitize war performance meta.
function sanitizeWarPerformanceMeta_(rawMeta) {
	const meta = rawMeta && typeof rawMeta === "object" ? rawMeta : {};
	const out = {};
	const keys = Object.keys(meta);
	for (let i = 0; i < keys.length; i++) {
		const key = keys[i];
		const value = meta[key];
		if (typeof value === "string") out[key] = value;
		else if (typeof value === "boolean") out[key] = value;
		else if (typeof value === "number" && isFinite(value)) out[key] = Math.floor(value);
	}

	out.finalizedRegularWarCount = toNonNegativeInt_(meta.finalizedRegularWarCount != null ? meta.finalizedRegularWarCount : out.finalizedRegularWarCount);
	out.finalizedCwlWarCount = toNonNegativeInt_(meta.finalizedCwlWarCount != null ? meta.finalizedCwlWarCount : out.finalizedCwlWarCount);
	out.regularWarLegacyBaselineWarCount = toNonNegativeInt_(meta.regularWarLegacyBaselineWarCount != null ? meta.regularWarLegacyBaselineWarCount : out.regularWarLegacyBaselineWarCount);
	out.lastFinalizationReason = typeof meta.lastFinalizationReason === "string" ? meta.lastFinalizationReason : String(out.lastFinalizationReason || "");
	out.lastFinalizationSource = typeof meta.lastFinalizationSource === "string" ? meta.lastFinalizationSource : String(out.lastFinalizationSource || "");
	out.lastSuccessfulLongTermFinalizationAt = typeof meta.lastSuccessfulLongTermFinalizationAt === "string" ? meta.lastSuccessfulLongTermFinalizationAt : String(out.lastSuccessfulLongTermFinalizationAt || "");
	out.lastRegularWarFinalizedAt = typeof meta.lastRegularWarFinalizedAt === "string" ? meta.lastRegularWarFinalizedAt : String(out.lastRegularWarFinalizedAt || "");
	out.lastRegularWarFinalizationSource = typeof meta.lastRegularWarFinalizationSource === "string" ? meta.lastRegularWarFinalizationSource : String(out.lastRegularWarFinalizationSource || "");
	out.lastRegularWarFinalizationReason = typeof meta.lastRegularWarFinalizationReason === "string" ? meta.lastRegularWarFinalizationReason : String(out.lastRegularWarFinalizationReason || "");
	out.lastRegularWarFinalizationWarKey = typeof meta.lastRegularWarFinalizationWarKey === "string" ? meta.lastRegularWarFinalizationWarKey : String(out.lastRegularWarFinalizationWarKey || "");
	out.lastRegularWarFinalizationIncomplete = toBooleanFlag_(meta.lastRegularWarFinalizationIncomplete != null ? meta.lastRegularWarFinalizationIncomplete : out.lastRegularWarFinalizationIncomplete);
	out.lastRegularWarFinalizationAttemptAt = typeof meta.lastRegularWarFinalizationAttemptAt === "string" ? meta.lastRegularWarFinalizationAttemptAt : String(out.lastRegularWarFinalizationAttemptAt || "");
	out.lastRegularWarFinalizationStatus = typeof meta.lastRegularWarFinalizationStatus === "string" ? meta.lastRegularWarFinalizationStatus : String(out.lastRegularWarFinalizationStatus || "");
	out.unresolvedRegularWarCount = toNonNegativeInt_(meta.unresolvedRegularWarCount != null ? meta.unresolvedRegularWarCount : out.unresolvedRegularWarCount);
	out.pendingRegularWarRepairCount = toNonNegativeInt_(meta.pendingRegularWarRepairCount != null ? meta.pendingRegularWarRepairCount : out.pendingRegularWarRepairCount);
	out.oldestUnresolvedRegularWarAt = typeof meta.oldestUnresolvedRegularWarAt === "string" ? meta.oldestUnresolvedRegularWarAt : String(out.oldestUnresolvedRegularWarAt || "");
	out.lastRegularWarRepairAttemptAt = typeof meta.lastRegularWarRepairAttemptAt === "string" ? meta.lastRegularWarRepairAttemptAt : String(out.lastRegularWarRepairAttemptAt || "");
	out.lastRegularWarRepairSuccessAt = typeof meta.lastRegularWarRepairSuccessAt === "string" ? meta.lastRegularWarRepairSuccessAt : String(out.lastRegularWarRepairSuccessAt || "");
	const statusLevelRaw = String(meta.regularWarStatusLevel == null ? "" : meta.regularWarStatusLevel)
		.trim()
		.toLowerCase();
	out.regularWarStatusLevel = statusLevelRaw === "warning" || statusLevelRaw === "info" ? statusLevelRaw : "";
	out.regularWarStatusMessage = typeof meta.regularWarStatusMessage === "string" ? meta.regularWarStatusMessage : String(out.regularWarStatusMessage || "");
	out.lastCwlWarFinalizedAt = typeof meta.lastCwlWarFinalizedAt === "string" ? meta.lastCwlWarFinalizedAt : String(out.lastCwlWarFinalizedAt || "");
	out.lastCwlWarFinalizedTag = typeof meta.lastCwlWarFinalizedTag === "string" ? meta.lastCwlWarFinalizedTag : String(out.lastCwlWarFinalizedTag || "");
	return out;
}

// Create an empty regular war history entry.
function createEmptyRegularWarHistoryEntry_(warKeyRaw) {
	const warKey = String(warKeyRaw == null ? "" : warKeyRaw).trim();
	return {
		warKey: warKey,
		finalizedAt: "",
		lastUpdatedAt: "",
		source: "",
		reason: "",
		incomplete: false,
		authoritative: false,
		firstIncompleteAt: "",
		lastRepairAttemptAt: "",
		repairedAt: "",
		statsByTag: {},
		formStatsByTag: {},
	};
}

// Sanitize regular war history stats by tag.
function sanitizeRegularWarHistoryStatsByTag_(statsByTagRaw) {
	const statsByTag = statsByTagRaw && typeof statsByTagRaw === "object" ? statsByTagRaw : {};
	const out = {};
	const keys = Object.keys(statsByTag);
	for (let i = 0; i < keys.length; i++) {
		const tag = normalizeTag_(keys[i]);
		if (!tag) continue;
		const stats = sanitizeWarPerformanceStatsEntry_(statsByTag[keys[i]]);
		if (!hasWarPerformanceStatsData_(stats)) continue;
		out[tag] = stats;
	}
	return out;
}

// Sanitize regular war history entry.
function sanitizeRegularWarHistoryEntry_(entryRaw, warKeyRaw) {
	const entry = entryRaw && typeof entryRaw === "object" ? entryRaw : {};
	const fallbackWarKey = String(warKeyRaw == null ? "" : warKeyRaw).trim();
	const warKey = String(entry.warKey == null ? fallbackWarKey : entry.warKey).trim();
	if (!warKey) return null;

	const out = createEmptyRegularWarHistoryEntry_(warKey);
	out.finalizedAt = typeof entry.finalizedAt === "string" ? entry.finalizedAt : "";
	out.lastUpdatedAt = typeof entry.lastUpdatedAt === "string" ? entry.lastUpdatedAt : "";
	out.source = typeof entry.source === "string" ? entry.source : "";
	out.reason = typeof entry.reason === "string" ? entry.reason : "";
	out.incomplete = toBooleanFlag_(entry.incomplete);
	out.authoritative = toBooleanFlag_(entry.authoritative);
	if (out.authoritative) out.incomplete = false;
	out.firstIncompleteAt = typeof entry.firstIncompleteAt === "string" ? entry.firstIncompleteAt : "";
	out.lastRepairAttemptAt = typeof entry.lastRepairAttemptAt === "string" ? entry.lastRepairAttemptAt : "";
	out.repairedAt = typeof entry.repairedAt === "string" ? entry.repairedAt : "";
	out.statsByTag = sanitizeRegularWarHistoryStatsByTag_(entry.statsByTag);
	out.formStatsByTag = sanitizeRegularWarHistoryStatsByTag_(entry.formStatsByTag);
	const timing = sanitizeRegularWarModerationTiming_(entry.moderationTiming);
	if (out.authoritative && timing) out.moderationTiming = timing;
	if (!out.lastUpdatedAt) out.lastUpdatedAt = out.finalizedAt;
	if (out.incomplete && !out.firstIncompleteAt) out.firstIncompleteAt = out.finalizedAt || out.lastUpdatedAt;
	return out;
}

function sanitizeRegularWarModerationTiming_(raw) {
	const preparation = parseIsoToMs_(raw && raw.preparationStartTime);
	const end = parseIsoToMs_(raw && raw.endTime);
	return preparation > 0 && end > preparation ? {
		preparationStartTime: new Date(preparation).toISOString(),
		endTime: new Date(end).toISOString(),
	} : null;
}

function buildModerationFinalWarSnapshot_(war, clanTag, mode, warTag, nowIso) {
	const snapshot = buildAttackReminderWarSnapshot_(war, clanTag, mode, warTag, nowIso);
	return snapshot && snapshot.state === "warended" &&
		parseIsoToMs_(snapshot.endTime) <= parseIsoToMs_(snapshot.observedAt) ? snapshot : null;
}

// Sanitize regular war history by key.
function sanitizeRegularWarHistoryByKey_(historyRaw) {
	const history = historyRaw && typeof historyRaw === "object" ? historyRaw : {};
	const out = {};
	const keys = Object.keys(history);
	for (let i = 0; i < keys.length; i++) {
		const key = String(keys[i] == null ? "" : keys[i]).trim();
		if (!key) continue;
		const sanitized = sanitizeRegularWarHistoryEntry_(history[key], key);
		if (!sanitized) continue;
		out[sanitized.warKey] = sanitized;
	}
	return out;
}

// Sanitize regular war legacy baseline by tag.
function sanitizeRegularWarLegacyBaselineByTag_(baselineRaw) {
	const baseline = baselineRaw && typeof baselineRaw === "object" ? baselineRaw : {};
	const out = {};
	const keys = Object.keys(baseline);
	for (let i = 0; i < keys.length; i++) {
		const tag = normalizeTag_(keys[i]);
		if (!tag) continue;
		const stats = sanitizeWarPerformanceStatsEntry_(baseline[keys[i]]);
		if (!hasWarPerformanceStatsData_(stats)) continue;
		out[tag] = stats;
	}
	return out;
}

// Sanitize CWL pre-season baseline by tag.
function sanitizeCwlPreSeasonBaselineByTag_(baselineRaw) {
	const baseline = baselineRaw && typeof baselineRaw === "object" ? baselineRaw : {};
	const out = {};
	const keys = Object.keys(baseline);
	for (let i = 0; i < keys.length; i++) {
		const tag = normalizeTag_(keys[i]);
		if (!tag) continue;
		const stats = sanitizeWarPerformanceStatsEntry_(baseline[keys[i]]);
		if (!hasWarPerformanceStatsData_(stats)) continue;
		out[tag] = stats;
	}
	return out;
}

// Normalize CWL history status.
function normalizeCwlHistoryStatus_(statusRaw) {
	const status = String(statusRaw == null ? "" : statusRaw)
		.trim()
		.toLowerCase();
	if (status === "cleanpreseason" || status === "clean_preseason") return "cleanPreSeason";
	if (status === "activeseasoncontaminated" || status === "active_season_contaminated" || status === "contaminated") {
		return "activeSeasonContaminated";
	}
	if (status === "none" || status === "missing") return "none";
	return "";
}

// Build a CWL aggregate baseline from the existing war-performance aggregate.
function buildCwlPreSeasonBaselineFromWarPerformanceByTag_(warPerformanceRaw) {
	const warPerformance = warPerformanceRaw && typeof warPerformanceRaw === "object" ? warPerformanceRaw : {};
	const byTagRaw = warPerformance.byTag && typeof warPerformance.byTag === "object" ? warPerformance.byTag : {};
	const out = {};
	const tags = Object.keys(byTagRaw);
	for (let i = 0; i < tags.length; i++) {
		const tag = normalizeTag_(tags[i]);
		if (!tag) continue;
		const entry = byTagRaw[tags[i]] && typeof byTagRaw[tags[i]] === "object" ? byTagRaw[tags[i]] : {};
		const cwlStats = sanitizeWarPerformanceStatsEntry_(entry.cwl);
		if (!hasWarPerformanceStatsData_(cwlStats)) continue;
		out[tag] = cwlStats;
	}
	return out;
}

// Return whether roster CWL stats prove that the current season is already active.
function hasCurrentSeasonCwlStatsData_(cwlStatsRaw, seasonRaw) {
	const season = String(seasonRaw == null ? "" : seasonRaw).trim();
	const cwlStats = cwlStatsRaw && typeof cwlStatsRaw === "object" ? cwlStatsRaw : {};
	if (!season || String(cwlStats.season == null ? "" : cwlStats.season).trim() !== season) return false;
	const byTagRaw = cwlStats.byTag && typeof cwlStats.byTag === "object" ? cwlStats.byTag : {};
	const tags = Object.keys(byTagRaw);
	for (let i = 0; i < tags.length; i++) {
		const entry = sanitizeCwlStatEntry_(byTagRaw[tags[i]]);
		if (
			entry.starsTotal > 0 ||
			entry.daysInLineup > 0 ||
			entry.resolvedWarDays > 0 ||
			entry.attacksMade > 0 ||
			entry.missedAttacks > 0 ||
			entry.countedAttacks > 0 ||
			entry.currentWarAttackPending > 0
		) {
			return true;
		}
	}
	return false;
}

// Ensure a season-aware CWL history baseline exists before current-season wars are ingested.
function ensureCwlPreSeasonBaselineForSeason_(warPerformanceRaw, seasonRaw, currentCwlStatsRaw, nowIsoRaw) {
	const warPerformance = warPerformanceRaw && typeof warPerformanceRaw === "object" ? warPerformanceRaw : null;
	const season = String(seasonRaw == null ? "" : seasonRaw).trim();
	if (!warPerformance || !season) {
		return { changed: false, status: "", season: season, warning: "cwl-history-missing-season" };
	}

	const existingSeason = String(warPerformance.cwlPreSeasonBaselineSeason == null ? "" : warPerformance.cwlPreSeasonBaselineSeason).trim();
	const existingStatus = normalizeCwlHistoryStatus_(warPerformance.cwlHistoryStatus);
	if (existingSeason === season && (existingStatus === "cleanPreSeason" || existingStatus === "activeSeasonContaminated")) {
		warPerformance.cwlPreSeasonBaselineByTag = sanitizeCwlPreSeasonBaselineByTag_(warPerformance.cwlPreSeasonBaselineByTag);
		warPerformance.cwlHistoryStatus = existingStatus;
		return { changed: false, status: existingStatus, season: season, warning: "" };
	}

	const meta = sanitizeWarPerformanceMeta_(warPerformance.meta);
	const nowText = typeof nowIsoRaw === "string" && nowIsoRaw ? nowIsoRaw : new Date().toISOString();
	warPerformance.cwlPreSeasonBaselineSeason = season;
	warPerformance.cwlPreSeasonBaselineCapturedAt = nowText;

	if (hasCurrentSeasonCwlStatsData_(currentCwlStatsRaw, season)) {
		warPerformance.cwlPreSeasonBaselineByTag = {};
		warPerformance.cwlHistoryStatus = "activeSeasonContaminated";
		meta.cwlHistoryStatus = "activeSeasonContaminated";
		meta.cwlHistorySeason = season;
		meta.cwlHistoryWarning = "current-season CWL stats existed before a clean pre-season baseline was captured; previous-CWL aggregate ignored for bench planning.";
		warPerformance.meta = meta;
		return {
			changed: true,
			status: "activeSeasonContaminated",
			season: season,
			warning: "cwl-history-active-season-contaminated",
		};
	}

	const baselineByTag = buildCwlPreSeasonBaselineFromWarPerformanceByTag_(warPerformance);
	warPerformance.cwlPreSeasonBaselineByTag = baselineByTag;
	warPerformance.cwlHistoryStatus = "cleanPreSeason";
	meta.cwlHistoryStatus = "cleanPreSeason";
	meta.cwlHistorySeason = season;
	meta.cwlHistoryWarning = "";
	warPerformance.meta = meta;
	return { changed: true, status: "cleanPreSeason", season: season, warning: "" };
}

// Sanitize regular war snapshot.
function sanitizeRegularWarSnapshot_(rawSnapshot) {
	const snapshot = rawSnapshot && typeof rawSnapshot === "object" ? rawSnapshot : null;
	if (!snapshot) return null;

	const warMeta = sanitizeRegularWarCurrentWar_(snapshot.warMeta && typeof snapshot.warMeta === "object" ? snapshot.warMeta : snapshot);
	if (!warMeta || !warMeta.warKey) return null;

	const statsByTagRaw = snapshot.statsByTag && typeof snapshot.statsByTag === "object" ? snapshot.statsByTag : {};
	const statsByTag = {};
	const statTags = Object.keys(statsByTagRaw);
	for (let i = 0; i < statTags.length; i++) {
		const tag = normalizeTag_(statTags[i]);
		if (!tag) continue;
		statsByTag[tag] = sanitizeWarPerformanceStatsEntry_(statsByTagRaw[statTags[i]]);
	}
	const formStatsByTagRaw = snapshot.formStatsByTag && typeof snapshot.formStatsByTag === "object" ? snapshot.formStatsByTag : {};
	const formStatsByTag = {};
	const formStatTags = Object.keys(formStatsByTagRaw);
	for (let i = 0; i < formStatTags.length; i++) {
		const tag = normalizeTag_(formStatTags[i]);
		if (!tag) continue;
		formStatsByTag[tag] = sanitizeWarPerformanceStatsEntry_(formStatsByTagRaw[formStatTags[i]]);
	}
	const formContextByTag = sanitizeRegularWarAttackContextByTag_(snapshot.formContextByTag);

	const currentByTagRaw = snapshot.currentByTag && typeof snapshot.currentByTag === "object" ? snapshot.currentByTag : {};
	const currentByTag = {};
	const currentTags = Object.keys(currentByTagRaw);
	for (let i = 0; i < currentTags.length; i++) {
		const tag = normalizeTag_(currentTags[i]);
		if (!tag) continue;
		currentByTag[tag] = sanitizeRegularWarCurrentEntry_(currentByTagRaw[currentTags[i]], warMeta.attacksPerMember);
	}

	return {
		warMeta: warMeta,
		capturedAt: typeof snapshot.capturedAt === "string" ? snapshot.capturedAt : "",
		isFinal: toBooleanFlag_(snapshot.isFinal),
		isComplete: snapshot.isComplete == null ? true : toBooleanFlag_(snapshot.isComplete),
		source: typeof snapshot.source === "string" ? snapshot.source : "",
		statsByTag: statsByTag,
		formStatsByTag: formStatsByTag,
		formContextByTag: formContextByTag,
		currentByTag: currentByTag,
	};
}

// Sanitize roster war performance.
function sanitizeRosterWarPerformance_(rawWarPerformance) {
	if (rawWarPerformance == null) return null;
	const warPerformance = rawWarPerformance && typeof rawWarPerformance === "object" ? rawWarPerformance : {};
	const byTagRaw = warPerformance.byTag && typeof warPerformance.byTag === "object" ? warPerformance.byTag : {};
	const byTag = {};
	const tagKeys = Object.keys(byTagRaw);
	for (let i = 0; i < tagKeys.length; i++) {
		const tag = normalizeTag_(tagKeys[i]);
		if (!tag) continue;
		byTag[tag] = sanitizeWarPerformanceEntry_(byTagRaw[tagKeys[i]]);
	}

	const processedRegularWarKeysRaw = warPerformance.processedRegularWarKeys && typeof warPerformance.processedRegularWarKeys === "object" ? warPerformance.processedRegularWarKeys : {};
	const processedRegularWarKeys = {};
	const regularWarKeys = Object.keys(processedRegularWarKeysRaw);
	for (let i = 0; i < regularWarKeys.length; i++) {
		const key = String(regularWarKeys[i] == null ? "" : regularWarKeys[i]).trim();
		if (!key) continue;
		processedRegularWarKeys[key] = true;
	}

	const processedCwlWarTagsRaw = warPerformance.processedCwlWarTags && typeof warPerformance.processedCwlWarTags === "object" ? warPerformance.processedCwlWarTags : {};
	const processedCwlWarTags = {};
	const cwlWarTags = Object.keys(processedCwlWarTagsRaw);
	for (let i = 0; i < cwlWarTags.length; i++) {
		const tag = normalizeTag_(cwlWarTags[i]);
		if (!tag) continue;
		processedCwlWarTags[tag] = true;
	}

	const regularWarHistoryByKeyRaw =
		warPerformance.regularWarHistoryByKey && typeof warPerformance.regularWarHistoryByKey === "object" ? warPerformance.regularWarHistoryByKey : {};
	const regularWarHistoryByKey = sanitizeRegularWarHistoryByKey_(regularWarHistoryByKeyRaw);
	const regularWarLegacyBaselineByTagRaw =
		warPerformance.regularWarLegacyBaselineByTag && typeof warPerformance.regularWarLegacyBaselineByTag === "object" ? warPerformance.regularWarLegacyBaselineByTag : {};
	const regularWarLegacyBaselineByTag = sanitizeRegularWarLegacyBaselineByTag_(regularWarLegacyBaselineByTagRaw);
	const cwlPreSeasonBaselineByTagRaw =
		warPerformance.cwlPreSeasonBaselineByTag && typeof warPerformance.cwlPreSeasonBaselineByTag === "object" ? warPerformance.cwlPreSeasonBaselineByTag : {};
	const cwlPreSeasonBaselineByTag = sanitizeCwlPreSeasonBaselineByTag_(cwlPreSeasonBaselineByTagRaw);
	const cwlHistoryStatus = normalizeCwlHistoryStatus_(warPerformance.cwlHistoryStatus || (warPerformance.meta && warPerformance.meta.cwlHistoryStatus));

	const meta = sanitizeWarPerformanceMeta_(warPerformance.meta);
	if (!meta.lastFinalizationReason && typeof warPerformance.lastFinalizationReason === "string") {
		meta.lastFinalizationReason = warPerformance.lastFinalizationReason;
	}
	if (!meta.lastFinalizationSource && typeof warPerformance.lastFinalizationSource === "string") {
		meta.lastFinalizationSource = warPerformance.lastFinalizationSource;
	}
	const membershipByTagRaw = warPerformance.membershipByTag && typeof warPerformance.membershipByTag === "object" ? warPerformance.membershipByTag : {};
	const membershipByTag = {};
	const membershipKeys = Object.keys(membershipByTagRaw);
	for (let i = 0; i < membershipKeys.length; i++) {
		const tag = normalizeTag_(membershipKeys[i]);
		if (!tag) continue;
		membershipByTag[tag] = sanitizeRegularWarMembershipEntry_(membershipByTagRaw[membershipKeys[i]]);
	}

	const lifecycleRaw = warPerformance.regularWarLifecycle && typeof warPerformance.regularWarLifecycle === "object" ? warPerformance.regularWarLifecycle : {};
	const lifecycle = sanitizeRegularWarLifecycleState_(lifecycleRaw);
	const snapshot = sanitizeRegularWarSnapshot_(warPerformance.lastRegularWarSnapshot);
	return {
		lastRefreshedAt: typeof warPerformance.lastRefreshedAt === "string" ? warPerformance.lastRefreshedAt : "",
		lastFinalizedAt: typeof warPerformance.lastFinalizedAt === "string" ? warPerformance.lastFinalizedAt : "",
		lastFinalizationReason: typeof meta.lastFinalizationReason === "string" ? meta.lastFinalizationReason : "",
		lastFinalizationSource: typeof meta.lastFinalizationSource === "string" ? meta.lastFinalizationSource : "",
		processedRegularWarKeys: processedRegularWarKeys,
		processedCwlWarTags: processedCwlWarTags,
		regularWarLegacyBaselineByTag: regularWarLegacyBaselineByTag,
		cwlPreSeasonBaselineByTag: cwlPreSeasonBaselineByTag,
		cwlPreSeasonBaselineSeason: typeof warPerformance.cwlPreSeasonBaselineSeason === "string" ? warPerformance.cwlPreSeasonBaselineSeason : "",
		cwlPreSeasonBaselineCapturedAt: typeof warPerformance.cwlPreSeasonBaselineCapturedAt === "string" ? warPerformance.cwlPreSeasonBaselineCapturedAt : "",
		cwlHistoryStatus: cwlHistoryStatus,
		regularWarHistoryByKey: regularWarHistoryByKey,
		byTag: byTag,
		membershipByTag: membershipByTag,
		meta: meta,
		regularWarLifecycle: lifecycle,
		lastRegularWarSnapshot: snapshot,
	};
}

// Create an empty roster war performance.
function createEmptyRosterWarPerformance_() {
	return {
		lastRefreshedAt: "",
		lastFinalizedAt: "",
		lastFinalizationReason: "",
		lastFinalizationSource: "",
		processedRegularWarKeys: {},
		processedCwlWarTags: {},
		regularWarLegacyBaselineByTag: {},
		cwlPreSeasonBaselineByTag: {},
		cwlPreSeasonBaselineSeason: "",
		cwlPreSeasonBaselineCapturedAt: "",
		cwlHistoryStatus: "",
		regularWarHistoryByKey: {},
		lastRegularWarSnapshot: null,
		byTag: {},
		membershipByTag: {},
		meta: sanitizeWarPerformanceMeta_(null),
		regularWarLifecycle: createEmptyRegularWarLifecycleState_(),
	};
}

// Ensure war performance.
function ensureWarPerformance_(roster) {
	if (!roster || typeof roster !== "object") return null;
	const next = sanitizeRosterWarPerformance_(roster.warPerformance) || createEmptyRosterWarPerformance_();
	if (!next.processedRegularWarKeys || typeof next.processedRegularWarKeys !== "object") next.processedRegularWarKeys = {};
	if (!next.processedCwlWarTags || typeof next.processedCwlWarTags !== "object") next.processedCwlWarTags = {};
	if (!next.regularWarLegacyBaselineByTag || typeof next.regularWarLegacyBaselineByTag !== "object") next.regularWarLegacyBaselineByTag = {};
	if (!next.cwlPreSeasonBaselineByTag || typeof next.cwlPreSeasonBaselineByTag !== "object") next.cwlPreSeasonBaselineByTag = {};
	next.cwlHistoryStatus = normalizeCwlHistoryStatus_(next.cwlHistoryStatus);
	if (typeof next.cwlPreSeasonBaselineSeason !== "string") next.cwlPreSeasonBaselineSeason = "";
	if (typeof next.cwlPreSeasonBaselineCapturedAt !== "string") next.cwlPreSeasonBaselineCapturedAt = "";
	if (!next.regularWarHistoryByKey || typeof next.regularWarHistoryByKey !== "object") next.regularWarHistoryByKey = {};
	if (!next.byTag || typeof next.byTag !== "object") next.byTag = {};
	if (!next.membershipByTag || typeof next.membershipByTag !== "object") next.membershipByTag = {};
	if (!next.meta || typeof next.meta !== "object") next.meta = sanitizeWarPerformanceMeta_(null);
	if (!next.regularWarLifecycle || typeof next.regularWarLifecycle !== "object") next.regularWarLifecycle = createEmptyRegularWarLifecycleState_();
	next.lastRegularWarSnapshot = sanitizeRegularWarSnapshot_(next.lastRegularWarSnapshot);
	return next;
}

// Return whether war performance stats data.
function hasWarPerformanceStatsData_(statsRaw) {
	const stats = sanitizeWarPerformanceStatsEntry_(statsRaw);
	return (
		stats.warsInLineup > 0 ||
		stats.daysInLineup > 0 ||
		stats.resolvedWarDays > 0 ||
		stats.possibleAttacks > 0 ||
		stats.usedAttacks > 0 ||
		stats.attacksMade > 0 ||
		stats.attacksMissed > 0 ||
		stats.starsTotal > 0 ||
		stats.totalDestruction > 0 ||
		stats.countedAttacks > 0 ||
		stats.formEligibleAttacks > 0 ||
		stats.threeStarCount > 0 ||
		stats.hitUpCount > 0 ||
		stats.sameThHitCount > 0 ||
		stats.hitDownCount > 0
	);
}

// Map regular aggregate to war performance stats.
function mapRegularAggregateToWarPerformanceStats_(aggregateRaw) {
	const aggregate = sanitizeRegularWarAggregateEntry_(aggregateRaw);
	const out = createEmptyWarPerformanceStats_();
	out.warsInLineup = aggregate.warsInLineup;
	out.possibleAttacks = aggregate.attacksMade + aggregate.attacksMissed;
	out.usedAttacks = aggregate.attacksMade;
	out.attacksMade = aggregate.attacksMade;
	out.attacksMissed = aggregate.attacksMissed;
	out.starsTotal = aggregate.starsTotal;
	out.totalDestruction = aggregate.totalDestruction;
	out.countedAttacks = aggregate.countedAttacks;
	out.formEligibleAttacks = aggregate.countedAttacks;
	out.threeStarCount = aggregate.threeStarCount;
	out.hitUpCount = aggregate.hitUpCount;
	out.sameThHitCount = aggregate.sameThHitCount;
	out.hitDownCount = aggregate.hitDownCount;
	return out;
}

// Build regular war legacy baseline from war performance by tag.
function buildRegularWarLegacyBaselineFromWarPerformanceByTag_(warPerformanceRaw) {
	const warPerformance = warPerformanceRaw && typeof warPerformanceRaw === "object" ? warPerformanceRaw : {};
	const byTagRaw = warPerformance.byTag && typeof warPerformance.byTag === "object" ? warPerformance.byTag : {};
	const out = {};
	const tags = Object.keys(byTagRaw);
	for (let i = 0; i < tags.length; i++) {
		const tag = normalizeTag_(tags[i]);
		if (!tag) continue;
		const entry = byTagRaw[tags[i]] && typeof byTagRaw[tags[i]] === "object" ? byTagRaw[tags[i]] : {};
		const regularStats = sanitizeWarPerformanceStatsEntry_(entry.regular);
		if (!hasWarPerformanceStatsData_(regularStats)) continue;
		out[tag] = regularStats;
	}
	return out;
}

// Build regular war legacy baseline from regular war compat.
function buildRegularWarLegacyBaselineFromRegularWarCompat_(regularWarRaw) {
	const regularWar = regularWarRaw && typeof regularWarRaw === "object" ? regularWarRaw : {};
	const byTagRaw = regularWar.byTag && typeof regularWar.byTag === "object" ? regularWar.byTag : {};
	const out = {};
	const tags = Object.keys(byTagRaw);
	for (let i = 0; i < tags.length; i++) {
		const tag = normalizeTag_(tags[i]);
		if (!tag) continue;
		const compatEntry = byTagRaw[tags[i]] && typeof byTagRaw[tags[i]] === "object" ? byTagRaw[tags[i]] : {};
		const mapped = mapRegularAggregateToWarPerformanceStats_(compatEntry.aggregate);
		if (!hasWarPerformanceStatsData_(mapped)) continue;
		out[tag] = mapped;
	}
	return out;
}

// Ensure regular war legacy baseline.
function ensureRegularWarLegacyBaseline_(warPerformanceRaw, regularWarRaw) {
	const warPerformance = warPerformanceRaw && typeof warPerformanceRaw === "object" ? warPerformanceRaw : null;
	if (!warPerformance) return { changed: false, baselineByTag: {} };

	const existingBaseline = sanitizeRegularWarLegacyBaselineByTag_(warPerformance.regularWarLegacyBaselineByTag);
	if (Object.keys(existingBaseline).length > 0) {
		warPerformance.regularWarLegacyBaselineByTag = existingBaseline;
		return { changed: false, baselineByTag: existingBaseline };
	}

	const historyByKey = sanitizeRegularWarHistoryByKey_(warPerformance.regularWarHistoryByKey);
	let baselineByTag = {};
	if (Object.keys(historyByKey).length < 1) {
		baselineByTag = buildRegularWarLegacyBaselineFromWarPerformanceByTag_(warPerformance);
		if (Object.keys(baselineByTag).length < 1) {
			baselineByTag = buildRegularWarLegacyBaselineFromRegularWarCompat_(regularWarRaw);
		}
	}

	warPerformance.regularWarLegacyBaselineByTag = baselineByTag;
	const meta = sanitizeWarPerformanceMeta_(warPerformance.meta);
	const baselineWarCount = toNonNegativeInt_(meta.regularWarLegacyBaselineWarCount);
	const legacyFinalizedCount = toNonNegativeInt_(meta.finalizedRegularWarCount);
	const regularWarCompat = regularWarRaw && typeof regularWarRaw === "object" ? regularWarRaw : {};
	const compatAggregateMeta = regularWarCompat.aggregateMeta && typeof regularWarCompat.aggregateMeta === "object" ? regularWarCompat.aggregateMeta : {};
	const compatWarsTracked = toNonNegativeInt_(compatAggregateMeta.warsTracked);
	if (baselineWarCount < 1 && Object.keys(baselineByTag).length > 0) {
		const legacyCountSeed = legacyFinalizedCount > 0 ? legacyFinalizedCount : compatWarsTracked;
		if (legacyCountSeed > 0) meta.regularWarLegacyBaselineWarCount = legacyCountSeed;
	}
	warPerformance.meta = meta;
	return { changed: true, baselineByTag: baselineByTag };
}

// Summarize regular war history state.
function summarizeRegularWarHistoryState_(warPerformanceRaw, nowIsoRaw) {
	const warPerformance = warPerformanceRaw && typeof warPerformanceRaw === "object" ? warPerformanceRaw : {};
	const nowIso = typeof nowIsoRaw === "string" && nowIsoRaw ? nowIsoRaw : new Date().toISOString();
	const nowMs = parseIsoToMs_(nowIso) || Date.now();
	const historyByKey = sanitizeRegularWarHistoryByKey_(warPerformance.regularWarHistoryByKey);
	const keys = Object.keys(historyByKey).sort();
	let unresolvedIncompleteWarCount = 0;
	let pendingRecentRepairCount = 0;
	let oldestUnresolvedMs = 0;
	let lastRepairAttemptMs = 0;
	let lastRepairSuccessMs = 0;
	let latestFinalizedMs = 0;

	for (let i = 0; i < keys.length; i++) {
		const entry = historyByKey[keys[i]];
		const finalizedMs = parseIsoToMs_(entry.finalizedAt);
		if (finalizedMs > latestFinalizedMs) latestFinalizedMs = finalizedMs;
		const repairAttemptMs = parseIsoToMs_(entry.lastRepairAttemptAt);
		if (repairAttemptMs > lastRepairAttemptMs) lastRepairAttemptMs = repairAttemptMs;
		const repairedMs = parseIsoToMs_(entry.repairedAt);
		if (repairedMs > lastRepairSuccessMs) lastRepairSuccessMs = repairedMs;
		if (!entry.incomplete) continue;
		unresolvedIncompleteWarCount++;
		const firstIncompleteMs = parseIsoToMs_(entry.firstIncompleteAt || entry.finalizedAt || entry.lastUpdatedAt);
		if (!oldestUnresolvedMs || (firstIncompleteMs > 0 && firstIncompleteMs < oldestUnresolvedMs)) {
			oldestUnresolvedMs = firstIncompleteMs;
		}
		if (!(firstIncompleteMs > 0) || nowMs - firstIncompleteMs <= REGULAR_WAR_REPAIR_GRACE_MS) {
			pendingRecentRepairCount++;
		}
	}

	const staleUnresolvedWarCount = Math.max(0, unresolvedIncompleteWarCount - pendingRecentRepairCount);
	let statusLevel = "";
	let statusMessage = "";
	if (unresolvedIncompleteWarCount > 0) {
		if (staleUnresolvedWarCount > 0) {
			statusLevel = "warning";
			statusMessage =
				staleUnresolvedWarCount === 1
					? "1 regular war is still using provisional history data; aggregate regular-war totals may be slightly incomplete."
					: staleUnresolvedWarCount + " regular wars are still using provisional history data; aggregate regular-war totals may be slightly incomplete.";
			if (pendingRecentRepairCount > 0) {
				statusMessage +=
					" " +
					(pendingRecentRepairCount === 1
						? "1 recent war is still in the verification window."
						: pendingRecentRepairCount + " recent wars are still in the verification window.");
			}
		} else {
			statusLevel = "info";
			// Keep pending-repair states quiet in player-facing UI; only stale unresolved states should warn.
			statusMessage = "";
		}
	}

	return {
		historyCount: keys.length,
		unresolvedIncompleteWarCount: unresolvedIncompleteWarCount,
		pendingRecentRepairCount: pendingRecentRepairCount,
		staleUnresolvedWarCount: staleUnresolvedWarCount,
		oldestUnresolvedIncompleteAt: oldestUnresolvedMs > 0 ? new Date(oldestUnresolvedMs).toISOString() : "",
		lastRepairAttemptAt: lastRepairAttemptMs > 0 ? new Date(lastRepairAttemptMs).toISOString() : "",
		lastRepairSuccessAt: lastRepairSuccessMs > 0 ? new Date(lastRepairSuccessMs).toISOString() : "",
		latestFinalizedAt: latestFinalizedMs > 0 ? new Date(latestFinalizedMs).toISOString() : "",
		statusLevel: statusLevel,
		statusMessage: statusMessage,
	};
}

// Apply regular war history summary to meta.
function applyRegularWarHistorySummaryToMeta_(warPerformanceRaw, summaryRaw) {
	const warPerformance = warPerformanceRaw && typeof warPerformanceRaw === "object" ? warPerformanceRaw : null;
	if (!warPerformance) return sanitizeWarPerformanceMeta_(null);
	const summary = summaryRaw && typeof summaryRaw === "object" ? summaryRaw : {};
	const meta = sanitizeWarPerformanceMeta_(warPerformance.meta);
	const baselineWarCount = toNonNegativeInt_(meta.regularWarLegacyBaselineWarCount);
	meta.finalizedRegularWarCount = baselineWarCount + toNonNegativeInt_(summary.historyCount);
	meta.unresolvedRegularWarCount = toNonNegativeInt_(summary.unresolvedIncompleteWarCount);
	meta.pendingRegularWarRepairCount = toNonNegativeInt_(summary.pendingRecentRepairCount);
	meta.oldestUnresolvedRegularWarAt = String(summary.oldestUnresolvedIncompleteAt || "");
	meta.lastRegularWarRepairAttemptAt = String(summary.lastRepairAttemptAt || "");
	meta.lastRegularWarRepairSuccessAt = String(summary.lastRepairSuccessAt || "");
	meta.regularWarStatusLevel = String(summary.statusLevel || "");
	meta.regularWarStatusMessage = String(summary.statusMessage || "");
	if (summary.latestFinalizedAt) {
		meta.lastRegularWarFinalizedAt = String(summary.latestFinalizedAt);
	}

	const latestLongTermMs = Math.max(parseIsoToMs_(meta.lastSuccessfulLongTermFinalizationAt), parseIsoToMs_(summary.latestFinalizedAt), parseIsoToMs_(summary.lastRepairSuccessAt));
	if (latestLongTermMs > 0) {
		meta.lastSuccessfulLongTermFinalizationAt = new Date(latestLongTermMs).toISOString();
	}

	warPerformance.meta = meta;
	return meta;
}

// Build regular war aggregate meta from war performance.
function buildRegularWarAggregateMetaFromWarPerformance_(warPerformanceRaw, repairResultRaw, nowIsoRaw) {
	const warPerformance = warPerformanceRaw && typeof warPerformanceRaw === "object" ? warPerformanceRaw : {};
	const repairResult = repairResultRaw && typeof repairResultRaw === "object" ? repairResultRaw : {};
	const meta = sanitizeWarPerformanceMeta_(warPerformance.meta);
	const summary = summarizeRegularWarHistoryState_(warPerformance, nowIsoRaw);
	const unresolvedCount = toNonNegativeInt_(summary.unresolvedIncompleteWarCount);
	const warLogUnavailableReason = String(repairResult.warLogUnavailableReason == null ? "" : repairResult.warLogUnavailableReason).trim();
	return sanitizeRegularWarAggregateMeta_({
		source: "warPerformanceHistoryLedger",
		warLogAvailable: toBooleanFlag_(repairResult.warLogAvailable),
		warsTracked: toNonNegativeInt_(meta.finalizedRegularWarCount),
		lastSuccessfulWarLogRefreshAt: String(summary.lastRepairSuccessAt || meta.lastRegularWarFinalizedAt || ""),
		unavailableReason: unresolvedCount > 0 ? warLogUnavailableReason : "",
		unresolvedIncompleteWarCount: unresolvedCount,
		pendingRecentRepairCount: toNonNegativeInt_(summary.pendingRecentRepairCount),
		staleUnresolvedWarCount: toNonNegativeInt_(summary.staleUnresolvedWarCount),
		oldestUnresolvedIncompleteAt: String(summary.oldestUnresolvedIncompleteAt || ""),
		lastRepairAttemptAt: String(summary.lastRepairAttemptAt || meta.lastRegularWarRepairAttemptAt || ""),
		lastRepairSuccessAt: String(summary.lastRepairSuccessAt || meta.lastRegularWarRepairSuccessAt || ""),
		// Always derive status from current ledger summary to avoid stale sticky messages.
		statusLevel: String(summary.statusLevel || ""),
		statusMessage: String(summary.statusMessage || ""),
	});
}

// Handle hydrate war performance overall from breakdown.
function hydrateWarPerformanceOverallFromBreakdown_(entryRaw) {
	const entry = entryRaw && typeof entryRaw === "object" ? entryRaw : null;
	if (!entry) return false;
	const currentOverall = sanitizeWarPerformanceStatsEntry_(entry.overall);
	if (hasWarPerformanceStatsData_(currentOverall)) {
		entry.overall = currentOverall;
		return false;
	}
	const mergedOverall = createEmptyWarPerformanceStats_();
	mergeWarPerformanceStats_(mergedOverall, sanitizeWarPerformanceStatsEntry_(entry.regular));
	mergeWarPerformanceStats_(mergedOverall, sanitizeWarPerformanceStatsEntry_(entry.cwl));
	if (!hasWarPerformanceStatsData_(mergedOverall)) {
		entry.overall = currentOverall;
		return false;
	}
	entry.overall = mergedOverall;
	return true;
}

// Handle rebuild regular war aggregates from history.
function rebuildRegularWarAggregatesFromHistory_(warPerformanceRaw, nowIsoRaw) {
	const warPerformance = warPerformanceRaw && typeof warPerformanceRaw === "object" ? warPerformanceRaw : null;
	if (!warPerformance) return { changed: false, summary: summarizeRegularWarHistoryState_(null, nowIsoRaw) };

	const baselineByTag = sanitizeRegularWarLegacyBaselineByTag_(warPerformance.regularWarLegacyBaselineByTag);
	const historyByKey = sanitizeRegularWarHistoryByKey_(warPerformance.regularWarHistoryByKey);
	const aggregateRegularByTag = {};
	const aggregateRegularFormByTag = {};
	const baselineTags = Object.keys(baselineByTag);
	for (let i = 0; i < baselineTags.length; i++) {
		const tag = normalizeTag_(baselineTags[i]);
		if (!tag) continue;
		aggregateRegularByTag[tag] = sanitizeWarPerformanceStatsEntry_(baselineByTag[baselineTags[i]]);
	}

	const warKeys = Object.keys(historyByKey).sort();
	for (let i = 0; i < warKeys.length; i++) {
		const entry = historyByKey[warKeys[i]];
		const statsByTag = entry && entry.statsByTag && typeof entry.statsByTag === "object" ? entry.statsByTag : {};
		const statTags = Object.keys(statsByTag);
		for (let j = 0; j < statTags.length; j++) {
			const tag = normalizeTag_(statTags[j]);
			if (!tag) continue;
			if (!aggregateRegularByTag[tag]) aggregateRegularByTag[tag] = createEmptyWarPerformanceStats_();
			mergeWarPerformanceStats_(aggregateRegularByTag[tag], sanitizeWarPerformanceStatsEntry_(statsByTag[statTags[j]]));
		}
		const formStatsByTag = entry && entry.formStatsByTag && typeof entry.formStatsByTag === "object" ? entry.formStatsByTag : {};
		const formStatTags = Object.keys(formStatsByTag);
		for (let j = 0; j < formStatTags.length; j++) {
			const tag = normalizeTag_(formStatTags[j]);
			if (!tag) continue;
			if (!aggregateRegularFormByTag[tag]) aggregateRegularFormByTag[tag] = createEmptyWarPerformanceStats_();
			mergeWarPerformanceStats_(aggregateRegularFormByTag[tag], sanitizeWarPerformanceStatsEntry_(formStatsByTag[formStatTags[j]]));
		}
	}

	const currentByTagRaw = warPerformance.byTag && typeof warPerformance.byTag === "object" ? warPerformance.byTag : {};
	const currentByTag = {};
	const currentTags = Object.keys(currentByTagRaw);
	for (let i = 0; i < currentTags.length; i++) {
		const tag = normalizeTag_(currentTags[i]);
		if (!tag) continue;
		currentByTag[tag] = sanitizeWarPerformanceEntry_(currentByTagRaw[currentTags[i]]);
	}

	const allTagSet = {};
	const aggregateTags = Object.keys(aggregateRegularByTag);
	for (let i = 0; i < aggregateTags.length; i++) allTagSet[aggregateTags[i]] = true;
	const aggregateFormTags = Object.keys(aggregateRegularFormByTag);
	for (let i = 0; i < aggregateFormTags.length; i++) allTagSet[aggregateFormTags[i]] = true;
	for (let i = 0; i < currentTags.length; i++) {
		const tag = normalizeTag_(currentTags[i]);
		if (!tag) continue;
		allTagSet[tag] = true;
	}

	const rebuiltByTag = {};
	const allTags = Object.keys(allTagSet);
	for (let i = 0; i < allTags.length; i++) {
		const tag = normalizeTag_(allTags[i]);
		if (!tag) continue;
		const currentEntry = currentByTag[tag] && typeof currentByTag[tag] === "object" ? currentByTag[tag] : createEmptyWarPerformanceEntry_();
		const regularStats = aggregateRegularByTag[tag] ? sanitizeWarPerformanceStatsEntry_(aggregateRegularByTag[tag]) : createEmptyWarPerformanceStats_();
		const cwlStats = sanitizeWarPerformanceStatsEntry_(currentEntry.cwl);
		const overallStats = createEmptyWarPerformanceStats_();
		mergeWarPerformanceStats_(overallStats, regularStats);
		mergeWarPerformanceStats_(overallStats, cwlStats);
		const currentFormEntry = currentEntry.formStats && typeof currentEntry.formStats === "object" ? currentEntry.formStats : null;
		const regularFormStats = aggregateRegularFormByTag[tag]
			? sanitizeWarPerformanceStatsEntry_(aggregateRegularFormByTag[tag])
			: createEmptyWarPerformanceStats_();
		const cwlFormStats = currentFormEntry
			? sanitizeWarPerformanceStatsEntry_(currentFormEntry.cwl)
			: createEmptyWarPerformanceStats_();
		const overallFormStats = createEmptyWarPerformanceStats_();
		mergeWarPerformanceStats_(overallFormStats, regularFormStats);
		mergeWarPerformanceStats_(overallFormStats, cwlFormStats);
		if (!hasWarPerformanceStatsData_(overallStats) && !hasWarPerformanceStatsData_(regularStats) && !hasWarPerformanceStatsData_(cwlStats)) continue;
		const rebuiltEntry = {
			overall: overallStats,
			regular: regularStats,
			cwl: cwlStats,
		};
		if (currentEntry.recentAttacks) rebuiltEntry.recentAttacks = currentEntry.recentAttacks;
		if (
			hasWarPerformanceStatsData_(overallFormStats) ||
			hasWarPerformanceStatsData_(regularFormStats) ||
			hasWarPerformanceStatsData_(cwlFormStats)
		) {
			rebuiltEntry.formStats = {
				overall: overallFormStats,
				regular: regularFormStats,
				cwl: cwlFormStats,
			};
		}
		rebuiltByTag[tag] = rebuiltEntry;
	}

	warPerformance.regularWarLegacyBaselineByTag = baselineByTag;
	warPerformance.regularWarHistoryByKey = historyByKey;
	warPerformance.byTag = rebuiltByTag;
	const summary = summarizeRegularWarHistoryState_(warPerformance, nowIsoRaw);
	applyRegularWarHistorySummaryToMeta_(warPerformance, summary);
	return { changed: true, summary: summary };
}

// Handle backfill war performance from legacy regular aggregate.
function backfillWarPerformanceFromLegacyRegularAggregate_(warPerformanceRaw, regularWarRaw) {
	const sourceWarPerformance = warPerformanceRaw && typeof warPerformanceRaw === "object" ? warPerformanceRaw : null;
	const hasLegacyCompatibilityData = Object.keys(buildRegularWarLegacyBaselineFromRegularWarCompat_(regularWarRaw)).length > 0;
	if (!sourceWarPerformance && !hasLegacyCompatibilityData) return sourceWarPerformance;

	const warPerformance = sourceWarPerformance || createEmptyRosterWarPerformance_();
	ensureRegularWarLegacyBaseline_(warPerformance, regularWarRaw);
	rebuildRegularWarAggregatesFromHistory_(warPerformance, new Date().toISOString());
	return warPerformance;
}

// Handle prepare war performance for refresh.
function prepareWarPerformanceForRefresh_(roster, nowIso) {
	if (!roster || typeof roster !== "object") return null;
	let warPerformance = ensureWarPerformance_(roster);
	ensureRegularWarLegacyBaseline_(warPerformance, roster.regularWar);
	rebuildRegularWarAggregatesFromHistory_(warPerformance, nowIso);
	roster.warPerformance = warPerformance;
	updateWarPerformanceMembership_(roster, nowIso);
	warPerformance = ensureWarPerformance_(roster);
	ensureRegularWarLegacyBaseline_(warPerformance, roster.regularWar);
	rebuildRegularWarAggregatesFromHistory_(warPerformance, nowIso);
	roster.warPerformance = warPerformance;
	return warPerformance;
}

// Merge war performance stats.
function mergeWarStarCounts_(dest, src, sign) {
	if (!src.starCounts) return;
	const previous = dest.starCounts || [0, 0, 0, 0];
	const counts = previous.map((count, stars) => Math.max(0, count + sign * src.starCounts[stars]));
	if (counts.some(Boolean)) dest.starCounts = counts;
	else delete dest.starCounts;
}

function mergeWarPerformanceStats_(dest, src) {
	if (!dest || typeof dest !== "object" || !src || typeof src !== "object") return;
	dest.warsInLineup = toNonNegativeInt_(dest.warsInLineup) + toNonNegativeInt_(src.warsInLineup);
	dest.daysInLineup = toNonNegativeInt_(dest.daysInLineup) + toNonNegativeInt_(src.daysInLineup);
	dest.resolvedWarDays = toNonNegativeInt_(dest.resolvedWarDays) + toNonNegativeInt_(src.resolvedWarDays);
	dest.possibleAttacks = toNonNegativeInt_(dest.possibleAttacks) + toNonNegativeInt_(src.possibleAttacks);
	dest.usedAttacks = toNonNegativeInt_(dest.usedAttacks) + toNonNegativeInt_(src.usedAttacks != null ? src.usedAttacks : src.attacksMade);
	dest.attacksMade = toNonNegativeInt_(dest.attacksMade) + toNonNegativeInt_(src.attacksMade);
	dest.attacksMissed = toNonNegativeInt_(dest.attacksMissed) + toNonNegativeInt_(src.attacksMissed);
	dest.starsTotal = toNonNegativeInt_(dest.starsTotal) + toNonNegativeInt_(src.starsTotal);
	dest.totalDestruction = toNonNegativeInt_(dest.totalDestruction) + toNonNegativeInt_(src.totalDestruction);
	dest.countedAttacks = toNonNegativeInt_(dest.countedAttacks) + toNonNegativeInt_(src.countedAttacks);
	dest.formEligibleAttacks = toNonNegativeInt_(dest.formEligibleAttacks) + toNonNegativeInt_(src.formEligibleAttacks != null ? src.formEligibleAttacks : src.countedAttacks);
	dest.threeStarCount = toNonNegativeInt_(dest.threeStarCount) + toNonNegativeInt_(src.threeStarCount);
	dest.hitUpCount = toNonNegativeInt_(dest.hitUpCount) + toNonNegativeInt_(src.hitUpCount);
	dest.sameThHitCount = toNonNegativeInt_(dest.sameThHitCount) + toNonNegativeInt_(src.sameThHitCount);
	dest.hitDownCount = toNonNegativeInt_(dest.hitDownCount) + toNonNegativeInt_(src.hitDownCount);
	mergeWarStarCounts_(dest, src, 1);
}

// Get war sides for clan.
function getWarSidesForClan_(warRaw, clanTagRaw) {
	const war = warRaw && typeof warRaw === "object" ? warRaw : {};
	const clanTag = normalizeTag_(clanTagRaw);
	if (!clanTag) return null;

	if (war.clan || war.opponent) {
		const side = pickWarSideForClan_(war, clanTag);
		if (!side) return null;
		return {
			side: side,
			opponentSide: getOpponentSideForClan_(war, clanTag),
			attacksPerMember: toNonNegativeInt_(war.attacksPerMember),
		};
	}

	const clanSideRaw = war.clanSide && typeof war.clanSide === "object" ? war.clanSide : null;
	const opponentSideRaw = war.opponentSide && typeof war.opponentSide === "object" ? war.opponentSide : null;
	if (!clanSideRaw && !opponentSideRaw) return null;
	const clanSideTag = normalizeTag_(clanSideRaw && clanSideRaw.tag);
	const opponentSideTag = normalizeTag_(opponentSideRaw && opponentSideRaw.tag);
	const attacksPerMember = toNonNegativeInt_(war.attacksPerMember != null ? war.attacksPerMember : war.currentWarMeta && war.currentWarMeta.attacksPerMember);
	if (clanSideTag === clanTag) return { side: clanSideRaw, opponentSide: opponentSideRaw, attacksPerMember: attacksPerMember };
	if (opponentSideTag === clanTag) return { side: opponentSideRaw, opponentSide: clanSideRaw, attacksPerMember: attacksPerMember };
	return null;
}

// Build war stats from members.
function buildWarStatsFromMembers_(membersRaw, attacksPerMemberRaw, opponentThByTagRaw, trackedTagSet, modeRaw) {
	const out = {};
	const members = Array.isArray(membersRaw) ? membersRaw : [];
	const opponentThByTag = opponentThByTagRaw && typeof opponentThByTagRaw === "object" ? opponentThByTagRaw : {};
	const mode = String(modeRaw == null ? "" : modeRaw)
		.trim()
		.toLowerCase();
	const attacksPerMember = toNonNegativeInt_(attacksPerMemberRaw);
	const useTrackedFilter = trackedTagSet && typeof trackedTagSet === "object" && Object.keys(trackedTagSet).length > 0;

	for (let i = 0; i < members.length; i++) {
		const member = members[i] && typeof members[i] === "object" ? members[i] : {};
		const tag = normalizeTag_(member.tag);
		if (!tag) continue;
		if (useTrackedFilter && !trackedTagSet[tag]) continue;
		const attacks = Array.isArray(member.attacks) ? member.attacks : [];
		const stats = createEmptyWarPerformanceStats_();
		if (mode === "cwl") {
			stats.daysInLineup = 1;
			stats.resolvedWarDays = 1;
			stats.possibleAttacks = 1;
			stats.attacksMissed = attacks.length === 0 ? 1 : 0;
		} else {
			stats.warsInLineup = 1;
			stats.possibleAttacks = attacksPerMember;
			stats.attacksMissed = Math.max(0, attacksPerMember - attacks.length);
		}
		stats.usedAttacks = attacks.length;
		stats.attacksMade = attacks.length;
		const starCounts = [0, 0, 0, 0];
		const attackerTh = readTownHallLevel_(member);
		for (let j = 0; j < attacks.length; j++) {
			const attack = attacks[j] && typeof attacks[j] === "object" ? attacks[j] : {};
			const stars = toNonNegativeInt_(attack.stars);
			const destruction = readAttackDestruction_(attack);
			const defenderTag = normalizeTag_(attack.defenderTag);
			const defenderTh = defenderTag && Object.prototype.hasOwnProperty.call(opponentThByTag, defenderTag) ? opponentThByTag[defenderTag] : null;
			stats.starsTotal += stars;
			stats.totalDestruction += destruction;
			stats.countedAttacks++;
			stats.formEligibleAttacks++;
			if (stars === 3) stats.threeStarCount++;
			if (Number.isInteger(attack.stars) && attack.stars >= 0 && attack.stars <= 3) starCounts[attack.stars]++;
			if (typeof attackerTh === "number" && isFinite(attackerTh) && typeof defenderTh === "number" && isFinite(defenderTh)) {
				if (attackerTh < defenderTh) stats.hitUpCount++;
				else if (attackerTh > defenderTh) stats.hitDownCount++;
				else stats.sameThHitCount++;
			}
		}
		if (starCounts.some(Boolean)) stats.starCounts = starCounts;
		if (attacks.length > 0 && attacks.length <= REGULAR_WAR_ATTACK_CONTEXT_MAX_ATTACKS) {
			const ordered = attacks.slice().sort((left, right) => Number(left && left.order) - Number(right && right.order));
			const stars = ordered.map((attack) => attack && attack.stars);
			if (isWarAttackStarSequence_(stars) && (ordered.length === 1 || ordered.every((attack, index) =>
				Number.isInteger(attack.order) && attack.order > 0 && (index === 0 || attack.order > ordered[index - 1].order)))) {
				stats.attackStars = stars;
			}
		}
		out[tag] = stats;
	}
	return out;
}

// Merge compact CWL stats.
function mergeCwlStatEntry_(dest, srcRaw) {
	if (!dest || typeof dest !== "object") return;
	const src = sanitizeCwlStatEntry_(srcRaw);
	dest.starsTotal = toNonNegativeInt_(dest.starsTotal) + src.starsTotal;
	dest.daysInLineup = toNonNegativeInt_(dest.daysInLineup) + src.daysInLineup;
	dest.resolvedWarDays = toNonNegativeInt_(dest.resolvedWarDays) + src.resolvedWarDays;
	dest.attacksMade = toNonNegativeInt_(dest.attacksMade) + src.attacksMade;
	dest.missedAttacks = toNonNegativeInt_(dest.missedAttacks) + src.missedAttacks;
	dest.threeStarCount = toNonNegativeInt_(dest.threeStarCount) + src.threeStarCount;
	dest.totalDestruction = toNonNegativeInt_(dest.totalDestruction) + src.totalDestruction;
	dest.countedAttacks = toNonNegativeInt_(dest.countedAttacks) + src.countedAttacks;
	dest.currentWarAttackPending = Math.min(1, toNonNegativeInt_(dest.currentWarAttackPending) + src.currentWarAttackPending);
	dest.hitUpCount = toNonNegativeInt_(dest.hitUpCount) + src.hitUpCount;
	dest.hitDownCount = toNonNegativeInt_(dest.hitDownCount) + src.hitDownCount;
	dest.sameThHitCount = toNonNegativeInt_(dest.sameThHitCount) + src.sameThHitCount;
	dest.defenseAttacksReceived = toNonNegativeInt_(dest.defenseAttacksReceived) + src.defenseAttacksReceived;
	dest.successfulDefensiveAttacks = toNonNegativeInt_(dest.successfulDefensiveAttacks) + src.successfulDefensiveAttacks;
	dest.attackedDefenseDays = toNonNegativeInt_(dest.attackedDefenseDays) + src.attackedDefenseDays;
	dest.defenseHolds = toNonNegativeInt_(dest.defenseHolds) + src.defenseHolds;
	dest.threeStarAttacksConceded = toNonNegativeInt_(dest.threeStarAttacksConceded) + src.threeStarAttacksConceded;
	dest.defenseStarsConceded = toNonNegativeInt_(dest.defenseStarsConceded) + src.defenseStarsConceded;
	dest.bestStarsConceded = toNonNegativeInt_(dest.bestStarsConceded) + src.bestStarsConceded;
	dest.bestDestructionConceded = toNonNegativeInt_(dest.bestDestructionConceded) + src.bestDestructionConceded;
	dest.unattackedDefenseDays = toNonNegativeInt_(dest.unattackedDefenseDays) + src.unattackedDefenseDays;
	const attackResults = sanitizeCwlAttackResults_((dest.attackResults || []).concat(src.attackResults || []));
	if (attackResults.length) dest.attackResults = attackResults;
}

// Build incoming attack lists by defender tag.
function buildIncomingCwlAttacksByDefenderTag_(opponentMembersRaw) {
	const out = {};
	const opponentMembers = Array.isArray(opponentMembersRaw) ? opponentMembersRaw : [];
	for (let i = 0; i < opponentMembers.length; i++) {
		const member = opponentMembers[i] && typeof opponentMembers[i] === "object" ? opponentMembers[i] : {};
		const attacks = Array.isArray(member.attacks) ? member.attacks : [];
		for (let j = 0; j < attacks.length; j++) {
			const attack = attacks[j] && typeof attacks[j] === "object" ? attacks[j] : {};
			const defenderTag = normalizeTag_(attack.defenderTag);
			if (!defenderTag) continue;
			if (!out[defenderTag]) out[defenderTag] = [];
			out[defenderTag].push(attack);
		}
	}
	return out;
}

// Apply CWL offense for one member to a compact stat entry.
function applyCwlOffenseToStatEntry_(stats, memberRaw, opponentThByTagRaw, warStateRaw) {
	if (!stats || typeof stats !== "object") return;
	const member = memberRaw && typeof memberRaw === "object" ? memberRaw : {};
	const opponentThByTag = opponentThByTagRaw && typeof opponentThByTagRaw === "object" ? opponentThByTagRaw : {};
	const warState = normalizeWarState_(warStateRaw);
	const isActive = warState === "inwar" || warState === "preparation";
	const attacks = Array.isArray(member.attacks) ? member.attacks : [];
	if (isActive && attacks.length === 0) {
		stats.currentWarAttackPending = 1;
		return;
	}

	stats.daysInLineup++;
	stats.resolvedWarDays++;
	stats.attacksMade += attacks.length;
	if (attacks.length === 0) stats.missedAttacks++;

	const attackerTh = readTownHallLevel_(member);
	for (let i = 0; i < attacks.length; i++) {
		const attack = attacks[i] && typeof attacks[i] === "object" ? attacks[i] : {};
		const stars = toNonNegativeInt_(attack.stars);
		const destruction = readAttackDestruction_(attack);
		const defenderTag = normalizeTag_(attack.defenderTag);
		const defenderTh = defenderTag && Object.prototype.hasOwnProperty.call(opponentThByTag, defenderTag) ? opponentThByTag[defenderTag] : null;
		stats.starsTotal += stars;
		stats.totalDestruction += destruction;
		stats.countedAttacks++;
		if (stars === 3) stats.threeStarCount++;
		if (typeof attackerTh === "number" && isFinite(attackerTh) && typeof defenderTh === "number" && isFinite(defenderTh)) {
			if (attackerTh < defenderTh) stats.hitUpCount++;
			else if (attackerTh > defenderTh) stats.hitDownCount++;
			else stats.sameThHitCount++;
		}
	}
}

// Apply CWL defense for one member to a compact stat entry.
function applyCwlDefenseToStatEntry_(stats, incomingAttacksRaw, warStateRaw) {
	if (!stats || typeof stats !== "object") return;
	const incomingAttacks = Array.isArray(incomingAttacksRaw) ? incomingAttacksRaw : [];
	const warState = normalizeWarState_(warStateRaw);
	const isEnded = warState === "warended";
	if (incomingAttacks.length === 0) {
		if (isEnded) stats.unattackedDefenseDays++;
		return;
	}

	stats.attackedDefenseDays++;
	let bestStars = -1;
	let bestDestruction = -1;
	let sawTriple = false;
	for (let i = 0; i < incomingAttacks.length; i++) {
		const attack = incomingAttacks[i] && typeof incomingAttacks[i] === "object" ? incomingAttacks[i] : {};
		const stars = Math.min(3, toNonNegativeInt_(attack.stars));
		const destruction = readAttackDestruction_(attack);
		stats.defenseAttacksReceived++;
		if (stars < 3) stats.successfulDefensiveAttacks++;
		if (stars === 3) {
			stats.threeStarAttacksConceded++;
			sawTriple = true;
		}
		if (stars > bestStars || (stars === bestStars && destruction > bestDestruction)) {
			bestStars = stars;
			bestDestruction = destruction;
		}
	}
	if (bestStars >= 0) {
		stats.defenseStarsConceded += bestStars;
		stats.bestStarsConceded += bestStars;
		stats.bestDestructionConceded += Math.max(0, bestDestruction);
	}
	if (isEnded && !sawTriple) stats.defenseHolds++;
}

// Build compact CWL stats for one connected clan side in one war.
function buildCwlWarAggregateForClan_(warRaw, clanTagRaw, trackedTagSetRaw, warTagRaw) {
	const war = warRaw && typeof warRaw === "object" ? warRaw : {};
	const clanTag = normalizeTag_(clanTagRaw);
	const sides = getWarSidesForClan_(war, clanTag);
	if (!sides) return {};
	const sideMembers = Array.isArray(sides.side && sides.side.members) ? sides.side.members : [];
	const opponentMembers = Array.isArray(sides.opponentSide && sides.opponentSide.members) ? sides.opponentSide.members : [];
	const opponentThByTag = buildMemberThByTag_(opponentMembers);
	const incomingByDefenderTag = buildIncomingCwlAttacksByDefenderTag_(opponentMembers);
	const ownAttacksByDefender = buildIncomingCwlAttacksByDefenderTag_(sideMembers);
	const trackedTagSet = trackedTagSetRaw && typeof trackedTagSetRaw === "object" ? trackedTagSetRaw : {};
	const useTrackedFilter = Object.keys(trackedTagSet).length > 0;
	const warState = normalizeWarState_(war.state);
	const out = {};

	for (let i = 0; i < sideMembers.length; i++) {
		const member = sideMembers[i] && typeof sideMembers[i] === "object" ? sideMembers[i] : {};
		const tag = normalizeTag_(member.tag);
		if (!tag) continue;
		if (useTrackedFilter && !trackedTagSet[tag]) continue;
		const stats = createEmptyCwlStatEntry_();
		applyCwlOffenseToStatEntry_(stats, member, opponentThByTag, warState);
		applyCwlDefenseToStatEntry_(stats, incomingByDefenderTag[tag] || [], warState);
		const attacks = Array.isArray(member.attacks) ? member.attacks : [];
		const warId = normalizeTag_(warTagRaw || war.warTag) || String(war.endTime || war.startTime || "");
		if (warId && (warState === "warended" || (warState === "inwar" && attacks.length > 0))) {
			const attack = attacks[0] || {};
			const defenderTag = normalizeTag_(attack.defenderTag);
			const defenderTh = opponentThByTag[defenderTag];
			const attackerTh = readTownHallLevel_(member);
			// A cleanup can serve a different purpose from a first attempt.
			const comparable = warState === "warended" && attacks.length === 1 && attackerTh > 0 &&
				defenderTh === attackerTh && Number.isInteger(attack.order) && attack.order > 0 &&
				Number.isInteger(attack.destructionPercentage) && attack.destructionPercentage >= 0 && attack.destructionPercentage <= 100 &&
				(ownAttacksByDefender[defenderTag] || []).every(function (other) {
					return other === attack || (Number.isInteger(other.order) && other.order > attack.order);
				});
			stats.attackResults = sanitizeCwlAttackResults_([{
				warId: warId,
				endedAt: String(war.endTime || war.startTime || ""),
				missed: attacks.length === 0,
				stars: attack.stars,
				destruction: readAttackDestruction_(attack),
				townHallDelta: attackerTh > 0 && defenderTh > 0 ? defenderTh - attackerTh : null,
				moderationComparable: comparable,
			}]);
		}
		out[tag] = stats;
	}
	return out;
}

// Merge a CWL aggregate into another aggregate.
function mergeCwlAggregateByTag_(destRaw, srcRaw) {
	const dest = destRaw && typeof destRaw === "object" ? destRaw : {};
	const src = srcRaw && typeof srcRaw === "object" ? srcRaw : {};
	const tags = Object.keys(src);
	for (let i = 0; i < tags.length; i++) {
		const tag = normalizeTag_(tags[i]);
		if (!tag) continue;
		if (!dest[tag]) dest[tag] = createEmptyCwlStatEntry_();
		mergeCwlStatEntry_(dest[tag], src[tags[i]]);
	}
	return dest;
}

// Convert compact CWL stats into the long-term war-performance offensive bucket.
function convertCwlAggregateToWarPerformanceStatsByTag_(aggregateRaw) {
	const aggregate = aggregateRaw && typeof aggregateRaw === "object" ? aggregateRaw : {};
	const out = {};
	const tags = Object.keys(aggregate);
	for (let i = 0; i < tags.length; i++) {
		const tag = normalizeTag_(tags[i]);
		if (!tag) continue;
		const cwl = sanitizeCwlStatEntry_(aggregate[tags[i]]);
		const stats = createEmptyWarPerformanceStats_();
		stats.daysInLineup = cwl.daysInLineup;
		stats.resolvedWarDays = cwl.resolvedWarDays;
		stats.possibleAttacks = cwl.resolvedWarDays;
		stats.usedAttacks = cwl.attacksMade;
		stats.attacksMade = cwl.attacksMade;
		stats.attacksMissed = cwl.missedAttacks;
		stats.starsTotal = cwl.starsTotal;
		stats.totalDestruction = cwl.totalDestruction;
		stats.countedAttacks = cwl.countedAttacks;
		stats.formEligibleAttacks = cwl.countedAttacks;
		stats.threeStarCount = cwl.threeStarCount;
		stats.hitUpCount = cwl.hitUpCount;
		stats.sameThHitCount = cwl.sameThHitCount;
		stats.hitDownCount = cwl.hitDownCount;
		const attacks = (cwl.attackResults || []).filter((attack) => !attack.missed);
		if (stats.countedAttacks === 1 && attacks.length === 1 && attacks[0].stars === stats.starsTotal) {
			stats.attackStars = [attacks[0].stars];
			stats.starCounts = [0, 0, 0, 0];
			stats.starCounts[attacks[0].stars] = 1;
		}
		out[tag] = stats;
	}
	return out;
}

// Build form-eligible regular-war stats when attack chronology proves which attacks happened before max stars.
// The additive bucket keeps the full opportunity model explicit: possibleAttacks, usedAttacks/attacksMade,
// countedAttacks/formEligibleAttacks, and attacksMissed for the existing frontend reliability penalty.
function buildRegularWarFormAnalysisFromMembers_(membersRaw, attacksPerMemberRaw, opponentMembersRaw, trackedTagSet, teamSizeRaw, opponentThByTagRaw) {
	const members = Array.isArray(membersRaw) ? membersRaw : [];
	const opponentMembers = Array.isArray(opponentMembersRaw) ? opponentMembersRaw : [];
	const opponentThByTag = opponentThByTagRaw && typeof opponentThByTagRaw === "object" ? Object.assign({}, opponentThByTagRaw) : {};
	const attacksPerMember = toNonNegativeInt_(attacksPerMemberRaw);
	const useTrackedFilter = trackedTagSet && typeof trackedTagSet === "object" && Object.keys(trackedTagSet).length > 0;
	const teamSize = toNonNegativeInt_(teamSizeRaw) || members.length;
	const maxStars = teamSize * 3;
	if (!(maxStars > 0)) return null;

	const memberByTag = {};
	const lineupTownHalls = [];
	for (let i = 0; i < members.length; i++) {
		const member = members[i] && typeof members[i] === "object" ? members[i] : {};
		const tag = normalizeTag_(member.tag);
		if (!tag) continue;
		memberByTag[tag] = member;
		const townHall = readTownHallLevel_(member);
		if (typeof townHall === "number" && isFinite(townHall) && townHall > 0) lineupTownHalls.push(townHall);
	}
	lineupTownHalls.sort((left, right) => left - right);
	let lineupMedianTownHall = 0;
	if (lineupTownHalls.length) {
		const middle = Math.floor(lineupTownHalls.length / 2);
		lineupMedianTownHall = lineupTownHalls.length % 2
			? lineupTownHalls[middle]
			: (lineupTownHalls[middle - 1] + lineupTownHalls[middle]) / 2;
	}

	const opponentByTag = {};
	const opponentByPosition = {};
	const duplicateOpponentPositions = {};
	for (let i = 0; i < opponentMembers.length; i++) {
		const opponent = opponentMembers[i] && typeof opponentMembers[i] === "object" ? opponentMembers[i] : {};
		const tag = normalizeTag_(opponent.tag);
		if (!tag) continue;
		const townHall = readTownHallLevel_(opponent);
		const mapPosition = toNonNegativeInt_(opponent.mapPosition);
		const value = { tag: tag, townHallLevel: toNonNegativeInt_(townHall), mapPosition: mapPosition };
		opponentByTag[tag] = value;
		if (value.townHallLevel > 0) opponentThByTag[tag] = value.townHallLevel;
		if (mapPosition > 0) {
			if (opponentByPosition[mapPosition]) duplicateOpponentPositions[mapPosition] = true;
			else opponentByPosition[mapPosition] = value;
		}
	}
	Object.keys(duplicateOpponentPositions).forEach(function (position) { delete opponentByPosition[position]; });

	const orderedAttacks = [];
	for (let i = 0; i < members.length; i++) {
		const member = members[i] && typeof members[i] === "object" ? members[i] : {};
		const attackerTag = normalizeTag_(member.tag);
		if (!attackerTag) continue;
		const attacks = Array.isArray(member.attacks) ? member.attacks : [];
		for (let j = 0; j < attacks.length; j++) {
			const attack = attacks[j] && typeof attacks[j] === "object" ? attacks[j] : {};
			const attackOrder = Number(attack.order);
			const defenderTag = normalizeTag_(attack.defenderTag);
			if (!Number.isFinite(attackOrder) || attackOrder <= 0 || !defenderTag) return null;
			orderedAttacks.push({
				attackerTag: attackerTag,
				attackIndex: j,
				order: Math.floor(attackOrder),
				defenderTag: defenderTag,
				stars: Math.min(3, toNonNegativeInt_(attack.stars)),
				destruction: Math.min(100, toNonNegativeInt_(readAttackDestruction_(attack))),
			});
		}
	}

	orderedAttacks.sort((left, right) => left.order - right.order);
	for (let i = 1; i < orderedAttacks.length; i++) {
		if (orderedAttacks[i - 1].order === orderedAttacks[i].order) return null;
	}

	const eligibleAttackIndexByTag = {};
	const contextByTag = {};
	const attackCountByTag = {};
	const maxOwnAttacks = teamSize * attacksPerMember;
	Object.keys(memberByTag).forEach(function (tag) {
		if (useTrackedFilter && !trackedTagSet[tag]) return;
		const member = memberByTag[tag];
		const playerMapPosition = toNonNegativeInt_(member.mapPosition);
		const mirror = playerMapPosition > 0 ? opponentByPosition[playerMapPosition] : null;
		contextByTag[tag] = {
			schemaVersion: REGULAR_WAR_ATTACK_CONTEXT_SCHEMA_VERSION,
			teamSize: teamSize,
			attacksPerMember: attacksPerMember,
			playerMapPosition: playerMapPosition,
			playerTownHallLevel: toNonNegativeInt_(readTownHallLevel_(member)),
			mirrorTownHallLevel: mirror ? mirror.townHallLevel : 0,
			lineupMedianTownHall: lineupMedianTownHall,
			totalOwnAttacksMade: orderedAttacks.length,
			maxOwnAttacks: maxOwnAttacks,
			attacks: [],
		};
	});

	const bestStarsByDefenderTag = {};
	let securedStars = 0;
	for (let i = 0; i < orderedAttacks.length; i++) {
		const orderedAttack = orderedAttacks[i];
		const isFormEligible = securedStars < maxStars;
		if (!eligibleAttackIndexByTag[orderedAttack.attackerTag]) eligibleAttackIndexByTag[orderedAttack.attackerTag] = {};
		eligibleAttackIndexByTag[orderedAttack.attackerTag][orderedAttack.attackIndex] = isFormEligible;
		attackCountByTag[orderedAttack.attackerTag] = toNonNegativeInt_(attackCountByTag[orderedAttack.attackerTag]) + 1;

		const attacker = memberByTag[orderedAttack.attackerTag] || {};
		const attackerTh = toNonNegativeInt_(readTownHallLevel_(attacker));
		const attackerPosition = toNonNegativeInt_(attacker.mapPosition);
		const target = opponentByTag[orderedAttack.defenderTag] || null;
		const mirror = attackerPosition > 0 ? opponentByPosition[attackerPosition] : null;
		const mirrorStarsBefore = mirror ? Math.min(3, toNonNegativeInt_(bestStarsByDefenderTag[mirror.tag])) : 0;
		const targetStarsBefore = Math.min(3, toNonNegativeInt_(bestStarsByDefenderTag[orderedAttack.defenderTag]));
		let reasonableTargetsAvailable = 0;
		if (attackerTh > 0 && opponentMembers.length) {
			const targetTags = Object.keys(opponentByTag);
			for (let j = 0; j < targetTags.length; j++) {
				const available = opponentByTag[targetTags[j]];
				if (available.townHallLevel > 0 && available.townHallLevel <= attackerTh && toNonNegativeInt_(bestStarsByDefenderTag[available.tag]) < 3) {
					reasonableTargetsAvailable++;
				}
			}
		}
		const targetResolved = !!(target && target.mapPosition > 0 && target.townHallLevel > 0);
		const mirrorResolved = !!(mirror && mirror.mapPosition > 0 && mirror.townHallLevel > 0);
		const hitMirror = mirrorResolved && targetResolved && target.mapPosition === attackerPosition;
		const forcedHardTarget = !!(
			isFormEligible &&
			mirrorResolved &&
			targetResolved &&
			mirrorStarsBefore >= 3 &&
			targetStarsBefore < 3 &&
			target.townHallLevel > attackerTh &&
			reasonableTargetsAvailable === 0
		);
		if (contextByTag[orderedAttack.attackerTag]) {
			contextByTag[orderedAttack.attackerTag].attacks.push({
				attackNumber: attackCountByTag[orderedAttack.attackerTag],
				order: orderedAttack.order,
				ownAttackOrdinal: i + 1,
				targetMapPosition: target ? target.mapPosition : 0,
				targetTownHallLevel: target ? target.townHallLevel : toNonNegativeInt_(opponentThByTag[orderedAttack.defenderTag]),
				mapUp: targetResolved && attackerPosition > 0 ? attackerPosition - target.mapPosition : 0,
				townHallDelta: target && attackerTh > 0 ? target.townHallLevel - attackerTh : 0,
				mirrorStarsBefore: mirrorStarsBefore,
				targetStarsBefore: targetStarsBefore,
				reasonableTargetsAvailable: reasonableTargetsAvailable,
				stars: orderedAttack.stars,
				destruction: orderedAttack.destruction,
				newStars: Math.max(0, orderedAttack.stars - targetStarsBefore),
				formEligible: isFormEligible,
				mirrorResolved: mirrorResolved,
				targetResolved: targetResolved,
				hitMirror: hitMirror,
				forcedHardTarget: forcedHardTarget,
			});
		}

		if (orderedAttack.stars > targetStarsBefore) {
			bestStarsByDefenderTag[orderedAttack.defenderTag] = orderedAttack.stars;
			securedStars += orderedAttack.stars - targetStarsBefore;
		}
	}

	const statsByTag = {};
	for (let i = 0; i < members.length; i++) {
		const member = members[i] && typeof members[i] === "object" ? members[i] : {};
		const tag = normalizeTag_(member.tag);
		if (!tag) continue;
		if (useTrackedFilter && !trackedTagSet[tag]) continue;
		const attacks = Array.isArray(member.attacks) ? member.attacks : [];
		const stats = createEmptyWarPerformanceStats_();
		stats.warsInLineup = 1;
		stats.possibleAttacks = attacksPerMember;
		stats.usedAttacks = attacks.length;
		stats.attacksMade = attacks.length;
		stats.attacksMissed = Math.max(0, attacksPerMember - attacks.length);
		const attackerTh = readTownHallLevel_(member);
		const eligibleAttackIndexes = eligibleAttackIndexByTag[tag] && typeof eligibleAttackIndexByTag[tag] === "object" ? eligibleAttackIndexByTag[tag] : {};
		for (let j = 0; j < attacks.length; j++) {
			if (eligibleAttackIndexes[j] !== true) continue;
			const attack = attacks[j] && typeof attacks[j] === "object" ? attacks[j] : {};
			const stars = toNonNegativeInt_(attack.stars);
			const destruction = readAttackDestruction_(attack);
			const defenderTag = normalizeTag_(attack.defenderTag);
			const defenderTh = defenderTag && Object.prototype.hasOwnProperty.call(opponentThByTag, defenderTag) ? opponentThByTag[defenderTag] : null;
			stats.starsTotal += stars;
			stats.totalDestruction += destruction;
			stats.countedAttacks++;
			stats.formEligibleAttacks++;
			if (stars === 3) stats.threeStarCount++;
			if (typeof attackerTh === "number" && isFinite(attackerTh) && typeof defenderTh === "number" && isFinite(defenderTh)) {
				if (attackerTh < defenderTh) stats.hitUpCount++;
				else if (attackerTh > defenderTh) stats.hitDownCount++;
				else stats.sameThHitCount++;
			}
		}
		statsByTag[tag] = stats;
	}
	return {
		statsByTag: statsByTag,
		contextByTag: sanitizeRegularWarAttackContextByTag_(contextByTag),
	};
}

// Backward-compatible stats-only wrapper used by legacy callers and repairs.
function buildFormEligibleRegularWarStatsFromMembers_(membersRaw, attacksPerMemberRaw, opponentThByTagRaw, trackedTagSet, teamSizeRaw) {
	const analysis = buildRegularWarFormAnalysisFromMembers_(
		membersRaw,
		attacksPerMemberRaw,
		[],
		trackedTagSet,
		teamSizeRaw,
		opponentThByTagRaw,
	);
	return analysis ? analysis.statsByTag : null;
}

// Compute regular war stats from war.
function computeRegularWarStatsFromWar_(war, clanTag, trackedTagSet) {
	const sides = getWarSidesForClan_(war, clanTag);
	if (!sides) return {};
	const opponentThByTag = buildMemberThByTag_(sides.opponentSide && sides.opponentSide.members);
	return buildWarStatsFromMembers_(sides.side && sides.side.members, sides.attacksPerMember, opponentThByTag, trackedTagSet, "regular");
}

// Compute form-eligible regular-war stats plus bounded mirror/timing context when
// attack chronology is reliable enough to reconstruct the state before each hit.
function computeRegularWarFormAnalysisFromWar_(war, clanTag, trackedTagSet) {
	const sides = getWarSidesForClan_(war, clanTag);
	if (!sides) return null;
	const members = Array.isArray(sides.side && sides.side.members) ? sides.side.members : [];
	const opponentMembers = Array.isArray(sides.opponentSide && sides.opponentSide.members) ? sides.opponentSide.members : [];
	const opponentThByTag = buildMemberThByTag_(opponentMembers);
	const currentWarMeta = war && war.currentWarMeta && typeof war.currentWarMeta === "object" ? war.currentWarMeta : {};
	const teamSize = toNonNegativeInt_(war && war.teamSize != null ? war.teamSize : currentWarMeta.teamSize) || members.length;
	return buildRegularWarFormAnalysisFromMembers_(members, sides.attacksPerMember, opponentMembers, trackedTagSet, teamSize, opponentThByTag);
}

// Backward-compatible stats-only projection.
function computeRegularWarFormStatsFromWar_(war, clanTag, trackedTagSet) {
	const analysis = computeRegularWarFormAnalysisFromWar_(war, clanTag, trackedTagSet);
	return analysis ? analysis.statsByTag : null;
}

// Compute CWL war stats from war.
function computeCwlWarStatsFromWar_(war, clanTag, trackedTagSet) {
	return convertCwlAggregateToWarPerformanceStatsByTag_(buildCwlWarAggregateForClan_(war, clanTag, trackedTagSet));
}

// Get stable regular war key.
function getStableRegularWarKey_(warLikeRaw, clanTagRaw) {
	const warLike = warLikeRaw && typeof warLikeRaw === "object" ? warLikeRaw : {};
	const clanTagFallback = normalizeTag_(clanTagRaw);
	const currentWarMeta = warLike.currentWarMeta && typeof warLike.currentWarMeta === "object" ? warLike.currentWarMeta : {};
	const warMeta = warLike.warMeta && typeof warLike.warMeta === "object" ? warLike.warMeta : {};
	const directWarKey = String(warLike.warKey != null ? warLike.warKey : currentWarMeta.warKey != null ? currentWarMeta.warKey : warMeta.warKey != null ? warMeta.warKey : "").trim();

	let clanTag = normalizeTag_(warLike.clanTag || currentWarMeta.clanTag || warMeta.clanTag || clanTagFallback);
	let opponentTag = normalizeTag_(warLike.opponentTag || currentWarMeta.opponentTag || warMeta.opponentTag);

	if (!clanTag || !opponentTag) {
		const sides = getWarSidesForClan_(warLike, clanTagFallback || clanTag);
		if (sides) {
			const sideTag = normalizeTag_(sides.side && sides.side.tag);
			const opponentSideTag = normalizeTag_(sides.opponentSide && sides.opponentSide.tag);
			clanTag = clanTag || sideTag || clanTagFallback;
			opponentTag = opponentTag || opponentSideTag;
		}
	}

	const preparationStartTime = String(warLike.preparationStartTime != null ? warLike.preparationStartTime : currentWarMeta.preparationStartTime != null ? currentWarMeta.preparationStartTime : warMeta.preparationStartTime != null ? warMeta.preparationStartTime : "");
	const startTime = String(warLike.startTime != null ? warLike.startTime : currentWarMeta.startTime != null ? currentWarMeta.startTime : warMeta.startTime != null ? warMeta.startTime : "");
	const endTime = String(warLike.endTime != null ? warLike.endTime : currentWarMeta.endTime != null ? currentWarMeta.endTime : warMeta.endTime != null ? warMeta.endTime : "");
	const keySeed = preparationStartTime || startTime || endTime || "";

	if (directWarKey) {
		const parts = directWarKey.split("|");
		if (parts.length >= 3) {
			const keyClan = normalizeTag_(parts[0]) || clanTag || clanTagFallback || "";
			const keyOpponent = normalizeTag_(parts[1]) || opponentTag || "";
			const keySuffix = parts.slice(2).join("|");
			return keyClan + "|" + keyOpponent + "|" + keySuffix;
		}
	}

	return (clanTag || clanTagFallback || "") + "|" + (opponentTag || "") + "|" + keySeed;
}

// Find war log entry in a provided warlog list by war key.
function findWarLogEntryInEntriesByWarKey_(entriesRaw, clanTag, warKey) {
	if (!clanTag || !warKey) return null;
	const entries = Array.isArray(entriesRaw) ? entriesRaw : [];
	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i] && typeof entries[i] === "object" ? entries[i] : {};
		const entryWarKey = getStableRegularWarKey_(entry, clanTag);
		if (entryWarKey && entryWarKey === warKey) return entry;
	}
	return null;
}

// Find war log entry by war key.
function findWarLogEntryByWarKey_(clanTagRaw, warKey, limitRaw, optionsRaw) {
	const clanTag = normalizeTag_(clanTagRaw);
	if (!clanTag || !warKey) return null;
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const prefetchedRegularWarLogByClanTag =
		options.prefetchedRegularWarLogByClanTag && typeof options.prefetchedRegularWarLogByClanTag === "object" ? options.prefetchedRegularWarLogByClanTag : {};
	const prefetchedRegularWarLogErrorByClanTag =
		options.prefetchedRegularWarLogErrorByClanTag && typeof options.prefetchedRegularWarLogErrorByClanTag === "object" ? options.prefetchedRegularWarLogErrorByClanTag : {};
	if (Object.prototype.hasOwnProperty.call(prefetchedRegularWarLogErrorByClanTag, clanTag)) {
		throw prefetchedRegularWarLogErrorByClanTag[clanTag];
	}
	if (Object.prototype.hasOwnProperty.call(prefetchedRegularWarLogByClanTag, clanTag)) {
		return findWarLogEntryInEntriesByWarKey_(prefetchedRegularWarLogByClanTag[clanTag], clanTag, warKey);
	}
	if (isAutoRefreshSnapshotMode_(options)) {
		throw buildAutoRefreshSnapshotMissError_("regularWarLog", clanTag, "findWarLogEntryByWarKey");
	}
	const entries = fetchClanWarLog_(clanTag, limitRaw || REGULAR_WAR_WARLOG_LIMIT);
	return findWarLogEntryInEntriesByWarKey_(entries, clanTag, warKey);
}

// Handle war has member level data for clan.
function warHasMemberLevelDataForClan_(war, clanTag) {
	const sides = getWarSidesForClan_(war, clanTag);
	if (!sides) return false;
	const members = Array.isArray(sides.side && sides.side.members) ? sides.side.members : [];
	return members.length > 0;
}

// Ensure war performance player entry.
function ensureWarPerformancePlayerEntry_(warPerformance, tagRaw) {
	const tag = normalizeTag_(tagRaw);
	if (!tag || !warPerformance || typeof warPerformance !== "object") return null;
	if (!warPerformance.byTag || typeof warPerformance.byTag !== "object") warPerformance.byTag = {};
	if (!warPerformance.byTag[tag]) {
		warPerformance.byTag[tag] = createEmptyWarPerformanceEntry_();
	}
	return warPerformance.byTag[tag];
}

// Build tag set from raw.
function buildTagSetFromRaw_(tagSetRaw) {
	const tagSet = tagSetRaw && typeof tagSetRaw === "object" ? tagSetRaw : {};
	const out = {};
	const keys = Object.keys(tagSet);
	for (let i = 0; i < keys.length; i++) {
		const tag = normalizeTag_(keys[i]);
		if (!tag) continue;
		out[tag] = true;
	}
	return out;
}

// Build regular war finalize tag set.
function buildRegularWarFinalizeTagSet_(warPerformanceRaw, warKeyRaw, trackedTagSetRaw) {
	const warPerformance = warPerformanceRaw && typeof warPerformanceRaw === "object" ? warPerformanceRaw : {};
	const warKey = String(warKeyRaw == null ? "" : warKeyRaw).trim();
	const out = buildTagSetFromRaw_(trackedTagSetRaw);
	if (!warKey) return out;
	const historyByKey = sanitizeRegularWarHistoryByKey_(warPerformance.regularWarHistoryByKey);
	const existing = sanitizeRegularWarHistoryEntry_(historyByKey[warKey], warKey);
	if (!existing || !existing.statsByTag || typeof existing.statsByTag !== "object") return out;
	const tags = Object.keys(existing.statsByTag);
	for (let i = 0; i < tags.length; i++) {
		const tag = normalizeTag_(tags[i]);
		if (!tag) continue;
		out[tag] = true;
	}
	return out;
}

// Handle upsert regular war history entry.
function upsertRegularWarHistoryEntry_(warPerformanceRaw, warKeyRaw, statsByTagRaw, optionsRaw) {
	const warPerformance = warPerformanceRaw && typeof warPerformanceRaw === "object" ? warPerformanceRaw : null;
	const warKey = String(warKeyRaw == null ? "" : warKeyRaw).trim();
	if (!warPerformance || !warKey) {
		return { applied: false, warKey: warKey, repaired: false, authoritative: false, incomplete: false, reason: "invalidInput" };
	}
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const nowText = typeof options.nowIso === "string" && options.nowIso ? options.nowIso : new Date().toISOString();
	const source = String(options.source == null ? "" : options.source).trim();
	const reason = String(options.reason == null ? "" : options.reason).trim();
	const incomplete = toBooleanFlag_(options.incomplete);
	const authoritative = options.authoritative == null ? !incomplete : toBooleanFlag_(options.authoritative);

	const historyByKey = sanitizeRegularWarHistoryByKey_(warPerformance.regularWarHistoryByKey);
	const existing = sanitizeRegularWarHistoryEntry_(historyByKey[warKey], warKey);
	if (existing && existing.authoritative && !authoritative) {
		return { applied: false, warKey: warKey, repaired: false, authoritative: true, incomplete: false, reason: "authoritativeAlreadyStored" };
	}

	const sanitizedStatsByTag = sanitizeRegularWarHistoryStatsByTag_(statsByTagRaw);
	const hasIncomingStats = Object.keys(sanitizedStatsByTag).length > 0;
	// Determine whether formStatsByTag was explicitly provided by the caller.  Use the raw options object
	// to detect undefined versus deliberate empty object or null.  This allows us to clear stale
	// form stats when the caller explicitly passes an empty formStatsByTag value.
	const formStatsProvided = optionsRaw && Object.prototype.hasOwnProperty.call(optionsRaw, "formStatsByTag");
	// Sanitize the incoming form stats, but do not treat absence the same as an explicit empty object.
	const sanitizedFormStatsByTag = sanitizeRegularWarHistoryStatsByTag_(options.formStatsByTag);
	const hasIncomingFormStats = Object.keys(sanitizedFormStatsByTag).length > 0;
	if (!hasIncomingStats && !(existing && existing.statsByTag && Object.keys(existing.statsByTag).length > 0)) {
		return { applied: false, warKey: warKey, repaired: false, authoritative: authoritative, incomplete: incomplete, reason: "missingStatsByTag" };
	}

	const next = existing ? sanitizeRegularWarHistoryEntry_(existing, warKey) : createEmptyRegularWarHistoryEntry_(warKey);
	next.finalizedAt = next.finalizedAt || nowText;
	next.lastUpdatedAt = nowText;
	next.source = source || next.source;
	next.reason = reason || next.reason;
	next.incomplete = !!incomplete;
	next.authoritative = authoritative && !incomplete;
	if (Object.prototype.hasOwnProperty.call(options, "moderationTiming")) {
		next.moderationTiming = options.moderationTiming;
	}
	if (next.incomplete) {
		next.firstIncompleteAt = next.firstIncompleteAt || nowText;
	} else if (!next.firstIncompleteAt && existing && existing.firstIncompleteAt) {
		next.firstIncompleteAt = existing.firstIncompleteAt;
	}
	if (toBooleanFlag_(options.recordRepairAttempt)) {
		next.lastRepairAttemptAt = nowText;
	}
	const repaired = !!(existing && existing.incomplete && next.authoritative);
	if (repaired) {
		next.repairedAt = nowText;
		next.lastRepairAttemptAt = nowText;
	} else if (existing && existing.repairedAt) {
		next.repairedAt = existing.repairedAt;
	}
	if (hasIncomingStats) {
		next.statsByTag = sanitizedStatsByTag;
	}
	// Apply formStatsByTag according to whether it was explicitly provided.
	// If the caller provided formStatsByTag explicitly, apply the sanitized form stats when data exists,
	// or clear the existing formStatsByTag when no data is present.
	if (formStatsProvided) {
		if (hasIncomingFormStats) {
			next.formStatsByTag = sanitizedFormStatsByTag;
		} else {
			// Explicitly provided but sanitized to no data: clear to an empty object.
			next.formStatsByTag = {};
		}
	} else if (hasIncomingFormStats) {
		// For backward compatibility: if no explicit flag but sanitized has data, still assign.
		next.formStatsByTag = sanitizedFormStatsByTag;
	}

	historyByKey[warKey] = sanitizeRegularWarHistoryEntry_(next, warKey);
	warPerformance.regularWarHistoryByKey = historyByKey;
	rebuildRegularWarAggregatesFromHistory_(warPerformance, nowText);
	markWarPerformanceFinalization_(warPerformance, "regular", warKey, nowText, source || "regularWarFinalized", reason || source || "regularWarFinalized", next.incomplete);
	return {
		applied: true,
		warKey: warKey,
		repaired: repaired,
		authoritative: !!next.authoritative,
		incomplete: !!next.incomplete,
		reason: repaired ? "repaired" : "applied",
	};
}

// Mark regular war history repair attempt.
function markRegularWarHistoryRepairAttempt_(warPerformanceRaw, warKeyRaw, nowIsoRaw) {
	const warPerformance = warPerformanceRaw && typeof warPerformanceRaw === "object" ? warPerformanceRaw : null;
	const warKey = String(warKeyRaw == null ? "" : warKeyRaw).trim();
	if (!warPerformance || !warKey) return false;
	const nowText = typeof nowIsoRaw === "string" && nowIsoRaw ? nowIsoRaw : new Date().toISOString();
	const historyByKey = sanitizeRegularWarHistoryByKey_(warPerformance.regularWarHistoryByKey);
	const entry = sanitizeRegularWarHistoryEntry_(historyByKey[warKey], warKey);
	if (!entry || !entry.incomplete) return false;
	entry.lastRepairAttemptAt = nowText;
	entry.lastUpdatedAt = nowText;
	historyByKey[warKey] = entry;
	warPerformance.regularWarHistoryByKey = historyByKey;
	return true;
}

// Build war log entry map by war key.
function buildWarLogEntryMapByWarKey_(entriesRaw, clanTagRaw) {
	const clanTag = normalizeTag_(clanTagRaw);
	const entries = Array.isArray(entriesRaw) ? entriesRaw : [];
	const out = {};
	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i] && typeof entries[i] === "object" ? entries[i] : {};
		const warKey = getStableRegularWarKey_(entry, clanTag);
		if (!warKey || out[warKey]) continue;
		out[warKey] = entry;
	}
	return out;
}

// Record regular war finalization attempt.
function recordRegularWarFinalizationAttempt_(warPerformance, warKey, source, reason, incomplete, finalized, nowIso) {
	if (!warPerformance || typeof warPerformance !== "object") return;
	const nowText = typeof nowIso === "string" && nowIso ? nowIso : new Date().toISOString();
	const meta = sanitizeWarPerformanceMeta_(warPerformance.meta);
	meta.lastRegularWarFinalizationWarKey = String(warKey == null ? "" : warKey).trim();
	meta.lastRegularWarFinalizationSource = String(source == null ? "" : source).trim();
	meta.lastRegularWarFinalizationReason = String(reason == null ? "" : reason).trim();
	meta.lastRegularWarFinalizationIncomplete = !!incomplete;
	meta.lastRegularWarFinalizationAttemptAt = nowText;
	meta.lastRegularWarFinalizationStatus = finalized ? "finalized" : "skipped";
	if (finalized) meta.lastRegularWarFinalizedAt = nowText;
	warPerformance.meta = meta;
}

// Resolve war performance finalization target.
function resolveWarPerformanceFinalizationTarget_(modeRaw, identifierRaw) {
	const mode = String(modeRaw == null ? "" : modeRaw)
		.trim()
		.toLowerCase();
	const identifier = mode === "cwl" ? normalizeTag_(identifierRaw) : String(identifierRaw == null ? "" : identifierRaw).trim();
	return { mode: mode, identifier: identifier };
}

// Mark war performance finalization.
function markWarPerformanceFinalization_(warPerformance, modeRaw, identifierRaw, nowIso, sourceRaw, reasonRaw, incompleteFlag) {
	if (!warPerformance || typeof warPerformance !== "object") return;
	const target = resolveWarPerformanceFinalizationTarget_(modeRaw, identifierRaw);
	const mode = target.mode;
	const identifier = target.identifier;
	const nowText = typeof nowIso === "string" && nowIso ? nowIso : new Date().toISOString();
	const source = String(sourceRaw == null ? "" : sourceRaw).trim() || "finalized";
	const reason = String(reasonRaw == null ? "" : reasonRaw).trim() || source;
	const incomplete = !!incompleteFlag;

	const meta = sanitizeWarPerformanceMeta_(warPerformance.meta);
	meta.lastFinalizationReason = reason;
	meta.lastFinalizationSource = source;
	meta.lastSuccessfulLongTermFinalizationAt = nowText;
	if (mode === "regular") {
		meta.lastRegularWarFinalizedAt = nowText;
		meta.lastRegularWarFinalizationSource = source;
		meta.lastRegularWarFinalizationReason = reason;
		meta.lastRegularWarFinalizationWarKey = identifier;
		meta.lastRegularWarFinalizationIncomplete = incomplete;
	} else if (mode === "cwl") {
		meta.finalizedCwlWarCount = toNonNegativeInt_(meta.finalizedCwlWarCount) + 1;
		meta.lastCwlWarFinalizedAt = nowText;
		meta.lastCwlWarFinalizedTag = identifier;
	}
	warPerformance.meta = meta;
	warPerformance.lastFinalizedAt = nowText;
	warPerformance.lastFinalizationReason = reason;
	warPerformance.lastFinalizationSource = source;

	const lifecycle = sanitizeRegularWarLifecycleState_(warPerformance.regularWarLifecycle);
	if (mode === "regular") {
		lifecycle.lastFinalizedWarKey = identifier;
		lifecycle.lastFinalizedAt = nowText;
		lifecycle.lastFinalizationSource = source;
		lifecycle.lastFinalizationIncomplete = incomplete;
	}
	warPerformance.regularWarLifecycle = lifecycle;
}

// Apply war snapshot to long term aggregate.
function applyWarSnapshotToLongTermAggregate_(warPerformance, modeRaw, identifierRaw, statsByTagRaw, nowIso, source, reason, incomplete, formStatsByTagRaw, moderationTiming) {
	const target = resolveWarPerformanceFinalizationTarget_(modeRaw, identifierRaw);
	const mode = target.mode;
	if (!warPerformance || typeof warPerformance !== "object") {
		return {
			applied: false,
			identifier: "",
			mode: mode,
			reason: "invalidWarPerformance",
		};
	}
	if (mode !== "regular" && mode !== "cwl") return { applied: false, identifier: "", mode: mode, reason: "unsupportedMode" };
	const identifier = target.identifier;
	if (!identifier) return { applied: false, identifier: "", mode: mode, reason: "missingIdentifier" };

	if (mode === "regular") {
		const historyResult = upsertRegularWarHistoryEntry_(warPerformance, identifier, statsByTagRaw, {
			nowIso: nowIso,
			source: source,
			reason: reason,
			incomplete: incomplete,
			authoritative: !toBooleanFlag_(incomplete),
			formStatsByTag: formStatsByTagRaw,
			moderationTiming: moderationTiming,
		});
		return {
			applied: !!historyResult.applied,
			identifier: identifier,
			mode: mode,
			reason: historyResult.reason || (historyResult.applied ? "applied" : "skipped"),
		};
	}

	if (!warPerformance.processedCwlWarTags || typeof warPerformance.processedCwlWarTags !== "object") warPerformance.processedCwlWarTags = {};
	if (warPerformance.processedCwlWarTags[identifier]) return { applied: false, identifier: identifier, mode: mode, reason: "alreadyProcessed" };

	const statsByTag = statsByTagRaw && typeof statsByTagRaw === "object" ? statsByTagRaw : {};
	const tagKeys = Object.keys(statsByTag);
	for (let i = 0; i < tagKeys.length; i++) {
		const tag = normalizeTag_(tagKeys[i]);
		if (!tag) continue;
		const stats = sanitizeWarPerformanceStatsEntry_(statsByTag[tagKeys[i]]);
		const entry = ensureWarPerformancePlayerEntry_(warPerformance, tag);
		if (!entry) continue;
		mergeWarPerformanceStats_(entry.cwl, stats);
		mergeWarPerformanceStats_(entry.overall, stats);
		updateRecentWarAttacks_(entry, "cwl", identifier, moderationTiming && moderationTiming.endTime, stats.attackStars);
	}

	warPerformance.processedCwlWarTags[identifier] = true;
	markWarPerformanceFinalization_(warPerformance, mode, identifier, nowIso, source, reason, incomplete);
	return { applied: true, identifier: identifier, mode: mode, reason: "applied" };
}

// Handle finalize regular war into war performance.
function finalizeRegularWarIntoWarPerformance_(warPerformance, war, clanTag, trackedTagSet, nowIso, source, reason, incomplete) {
	const warKey = getStableRegularWarKey_(war, clanTag);
	if (!warKey) return false;
	const warStatsByTag = computeRegularWarStatsFromWar_(war, clanTag, trackedTagSet);
	const formAnalysis = computeRegularWarFormAnalysisFromWar_(war, clanTag, trackedTagSet);
	const formStatsByTag = formAnalysis ? formAnalysis.statsByTag : null;
	const formContextByTag = formAnalysis ? formAnalysis.contextByTag : {};
	// The history's finalization time can move during repair. Use the actual
	// preparation/end times only when the finished API lineup was complete.
	const finalWar = incomplete ? null : buildModerationFinalWarSnapshot_(war, clanTag, "regular", "", nowIso);
	const moderationTiming = finalWar && {
		preparationStartTime: (war.currentWarMeta || war).preparationStartTime,
		endTime: finalWar.endTime,
	};
	const result = applyWarSnapshotToLongTermAggregate_(
		warPerformance,
		"regular",
		warKey,
		warStatsByTag,
		nowIso,
		source || "regularWarFinalized",
		reason || "regularWarFinalized",
		!!incomplete,
		formStatsByTag,
		moderationTiming,
	);
	if (result && result.applied && typeof emitPlayerWarEventCandidate_ === "function") {
		const endTime = (war.currentWarMeta || war).endTime;
		emitPlayerWarEventCandidate_(buildRegularPlayerWarCandidate_(warPerformance, warKey, clanTag, "", formContextByTag, endTime));
	}
	return !!result.applied;
}

// Handle finalize regular war from snapshot.
function finalizeRegularWarFromSnapshot_(warPerformance, snapshotRaw, trackedTagSet, nowIso, source, reason, incomplete) {
	const snapshot = sanitizeRegularWarSnapshot_(snapshotRaw);
	if (!snapshot || !snapshot.warMeta || !snapshot.warMeta.warKey) return false;
	const statsByTagRaw = snapshot.statsByTag && typeof snapshot.statsByTag === "object" ? snapshot.statsByTag : {};
	const formStatsByTagRaw = snapshot.formStatsByTag && typeof snapshot.formStatsByTag === "object" ? snapshot.formStatsByTag : {};
	const formContextByTagRaw = snapshot.formContextByTag && typeof snapshot.formContextByTag === "object" ? snapshot.formContextByTag : {};
	const filteredStats = {};
	const filteredFormStats = {};
	const filteredFormContext = {};
	const useTrackedFilter = trackedTagSet && typeof trackedTagSet === "object" && Object.keys(trackedTagSet).length > 0;
	const tags = Object.keys(statsByTagRaw);
	for (let i = 0; i < tags.length; i++) {
		const tag = normalizeTag_(tags[i]);
		if (!tag) continue;
		if (useTrackedFilter && !trackedTagSet[tag]) continue;
		filteredStats[tag] = sanitizeWarPerformanceStatsEntry_(statsByTagRaw[tags[i]]);
	}
	const formTags = Object.keys(formStatsByTagRaw);
	for (let i = 0; i < formTags.length; i++) {
		const tag = normalizeTag_(formTags[i]);
		if (!tag) continue;
		if (useTrackedFilter && !trackedTagSet[tag]) continue;
		filteredFormStats[tag] = sanitizeWarPerformanceStatsEntry_(formStatsByTagRaw[formTags[i]]);
	}
	const formContextTags = Object.keys(formContextByTagRaw);
	for (let i = 0; i < formContextTags.length; i++) {
		const tag = normalizeTag_(formContextTags[i]);
		if (!tag) continue;
		if (useTrackedFilter && !trackedTagSet[tag]) continue;
		filteredFormContext[tag] = sanitizeRegularWarAttackContext_(formContextByTagRaw[formContextTags[i]]);
	}
	const result = applyWarSnapshotToLongTermAggregate_(
		warPerformance,
		"regular",
		snapshot.warMeta.warKey,
		filteredStats,
		nowIso,
		source || "regularWarSnapshotFinalized",
		reason || "regularWarSnapshotFinalized",
		!!incomplete,
		Object.keys(filteredFormStats).length > 0 ? filteredFormStats : null,
	);
	if (result && result.applied && typeof emitPlayerWarEventCandidate_ === "function") {
		emitPlayerWarEventCandidate_(
			buildRegularPlayerWarCandidate_(
				warPerformance,
				snapshot.warMeta.warKey,
				snapshot.warMeta.clanTag || "",
				"",
				filteredFormContext,
			),
		);
	}
	return !!result.applied;
}

// Ingest CWL war into war performance.
function ingestCwlWarIntoWarPerformance_(warPerformance, war, warTagRaw, clanTag, trackedTagSet, nowIso, source, optionsRaw) {
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const warTag = normalizeTag_(warTagRaw) || normalizeTag_(war && war.warTag);
	if (!warTag) return false;
	const statsByTag = computeCwlWarStatsFromWar_(war, clanTag, trackedTagSet);
	const result = applyWarSnapshotToLongTermAggregate_(warPerformance, "cwl", warTag, statsByTag, nowIso, source || "cwlWarFinalized", "cwlWarFinalized", false, null, { endTime: war && war.endTime });
	if (result && result.applied && typeof emitPlayerWarEventCandidate_ === "function") {
		emitPlayerWarEventCandidate_(
			buildCwlPlayerWarCandidate_(statsByTag, warTag, clanTag, options.rosterId, {
				season: options.season,
				startTime: war && war.startTime,
				endTime: war && war.endTime,
				observedAt: nowIso,
				source: source || "cwlWarFinalized",
			}),
		);
	}
	return !!result.applied;
}

// Build regular war live snapshot.
function buildRegularWarLiveSnapshot_(currentWarRaw, clanTag, trackedTagSet, nowIso) {
	const currentWar = currentWarRaw && typeof currentWarRaw === "object" ? currentWarRaw : null;
	if (!currentWar) return null;
	const currentWarMetaRaw = currentWar.currentWarMeta && typeof currentWar.currentWarMeta === "object" ? currentWar.currentWarMeta : currentWar;
	const warMeta = sanitizeRegularWarCurrentWar_(
		Object.assign({}, currentWarMetaRaw, {
			warKey: getStableRegularWarKey_(currentWar, clanTag),
			available: currentWar.available == null ? currentWarMetaRaw.available : currentWar.available,
		}),
	);
	const state = normalizeWarState_(warMeta.state);
	if (state !== "preparation" && state !== "inwar" && state !== "warended") return null;

	const sides = getWarSidesForClan_(currentWar, clanTag);
	if (!sides) return null;
	const attacksPerMember = toNonNegativeInt_(warMeta.attacksPerMember != null ? warMeta.attacksPerMember : sides.attacksPerMember);
	const opponentThByTag = buildMemberThByTag_(sides.opponentSide && sides.opponentSide.members);
	const members = Array.isArray(sides.side && sides.side.members) ? sides.side.members : [];
	const statsByTag = buildWarStatsFromMembers_(members, attacksPerMember, opponentThByTag, trackedTagSet, "regular");
	const formAnalysis = buildRegularWarFormAnalysisFromMembers_(
		members,
		attacksPerMember,
		Array.isArray(sides.opponentSide && sides.opponentSide.members) ? sides.opponentSide.members : [],
		trackedTagSet,
		toNonNegativeInt_(warMeta.teamSize) || members.length,
		opponentThByTag,
	);
	const formStatsByTag = formAnalysis ? formAnalysis.statsByTag : null;
	const formContextByTag = formAnalysis ? formAnalysis.contextByTag : {};
	if (state !== "warended") {
		const statTags = Object.keys(statsByTag);
		for (let i = 0; i < statTags.length; i++) {
			const tag = normalizeTag_(statTags[i]);
			if (!tag || !statsByTag[tag]) continue;
			statsByTag[tag].attacksMissed = 0;
		}
		const formStatTags = formStatsByTag && typeof formStatsByTag === "object" ? Object.keys(formStatsByTag) : [];
		for (let i = 0; i < formStatTags.length; i++) {
			const tag = normalizeTag_(formStatTags[i]);
			if (!tag || !formStatsByTag[tag]) continue;
			formStatsByTag[tag].attacksMissed = 0;
		}
	}
	const currentByTag = {};
	const useTrackedFilter = trackedTagSet && typeof trackedTagSet === "object" && Object.keys(trackedTagSet).length > 0;

	for (let i = 0; i < members.length; i++) {
		const member = members[i] && typeof members[i] === "object" ? members[i] : {};
		const tag = normalizeTag_(member.tag);
		if (!tag) continue;
		if (useTrackedFilter && !trackedTagSet[tag]) continue;
		const entry = createEmptyRegularWarCurrentEntry_(attacksPerMember);
		entry.inWar = true;
		entry.mapPosition = member.mapPosition == null ? null : toNonNegativeInt_(member.mapPosition);
		entry.townHallLevel = toNonNegativeInt_(readTownHallLevel_(member));
		entry.attacksAllowed = attacksPerMember;
		const attacks = Array.isArray(member.attacks) ? member.attacks : [];
		entry.attacksUsed = attacks.length;
		entry.attacksRemaining = Math.max(0, entry.attacksAllowed - entry.attacksUsed);
		entry.opponentAttacks = toNonNegativeInt_(member.opponentAttacks);
		entry.missedAttacks = state === "warended" ? Math.max(0, entry.attacksAllowed - entry.attacksUsed) : 0;
		const attackerTh = readTownHallLevel_(member);
		for (let j = 0; j < attacks.length; j++) {
			const attack = attacks[j] && typeof attacks[j] === "object" ? attacks[j] : {};
			const stars = toNonNegativeInt_(attack.stars);
			const destruction = readAttackDestruction_(attack);
			const defenderTag = normalizeTag_(attack.defenderTag);
			const defenderTh = defenderTag && Object.prototype.hasOwnProperty.call(opponentThByTag, defenderTag) ? opponentThByTag[defenderTag] : null;
			entry.starsTotal += stars;
			entry.totalDestruction += destruction;
			entry.countedAttacks++;
			if (stars === 3) entry.threeStarCount++;
			if (typeof attackerTh === "number" && isFinite(attackerTh) && typeof defenderTh === "number" && isFinite(defenderTh)) {
				if (attackerTh < defenderTh) entry.hitUpCount++;
				else if (attackerTh > defenderTh) entry.hitDownCount++;
				else entry.sameThHitCount++;
			}
		}
		currentByTag[tag] = sanitizeRegularWarCurrentEntry_(entry, attacksPerMember);
	}

	return {
		warMeta: warMeta,
		capturedAt: typeof nowIso === "string" && nowIso ? nowIso : new Date().toISOString(),
		isFinal: state === "warended",
		isComplete: true,
		source: "currentWar",
		statsByTag: statsByTag,
		formStatsByTag: formStatsByTag || {},
		formContextByTag: formContextByTag,
		currentByTag: currentByTag,
	};
}

// Return whether finalize previous regular war.
function shouldFinalizePreviousRegularWar_(previousWarKeyRaw, currentWarKeyRaw, currentWarStateRaw) {
	const previousWarKey = String(previousWarKeyRaw == null ? "" : previousWarKeyRaw).trim();
	if (!previousWarKey) return false;
	const currentWarKey = String(currentWarKeyRaw == null ? "" : currentWarKeyRaw).trim();
	const currentWarState = String(currentWarStateRaw == null ? "" : currentWarStateRaw)
		.trim()
		.toLowerCase();
	if (currentWarKey && previousWarKey === currentWarKey && currentWarState !== "warended") return false;
	return true;
}

// Handle finalize regular war from live or fallback.
function finalizeRegularWarFromLiveOrFallback_(optionsRaw) {
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const warPerformance = options.warPerformance && typeof options.warPerformance === "object" ? options.warPerformance : null;
	if (!warPerformance) return { attempted: false, finalized: false, source: "", incomplete: false, reason: "missingWarPerformance" };
	const previousWarKey = String(options.previousWarKey == null ? "" : options.previousWarKey).trim();
	if (!previousWarKey) return { attempted: false, finalized: false, source: "", incomplete: false, reason: "missingPreviousWarKey" };
	const nowIso = typeof options.nowIso === "string" && options.nowIso ? options.nowIso : new Date().toISOString();
	const trackedTagSet = options.trackedTagSet && typeof options.trackedTagSet === "object" ? options.trackedTagSet : {};
	const clanTag = normalizeTag_(options.clanTag);
	const currentWar = options.currentWar && typeof options.currentWar === "object" ? options.currentWar : null;
	const currentWarMeta = sanitizeRegularWarCurrentWar_(options.currentWarMeta);
	const previousSnapshot = sanitizeRegularWarSnapshot_(options.previousSnapshot);
	const finalizationTagSet = buildRegularWarFinalizeTagSet_(warPerformance, previousWarKey, trackedTagSet);
	const allowProvisionalFallback = options.allowProvisionalFallback === true;

	if (currentWar && currentWarMeta.warKey === previousWarKey && String(currentWarMeta.state || "").toLowerCase() === "warended" && warHasMemberLevelDataForClan_(currentWar, clanTag)) {
		const finalized = finalizeRegularWarIntoWarPerformance_(warPerformance, currentWar, clanTag, finalizationTagSet, nowIso, "currentWarEnded", "directCurrentWarEnded", false);
		recordRegularWarFinalizationAttempt_(warPerformance, previousWarKey, "currentWarEnded", "directCurrentWarEnded", false, finalized, nowIso);
		return { attempted: true, finalized: finalized, source: "currentWarEnded", incomplete: false, reason: finalized ? "directCurrentWarEnded" : "directCurrentWarEndedSkipped" };
	}

	let warLogEntry = null;
	let warLogLookupFailed = false;
	let warLogLookupFailureReason = "";
	try {
		warLogEntry = findWarLogEntryByWarKey_(clanTag, previousWarKey, REGULAR_WAR_WARLOG_LIMIT, {
			prefetchedRegularWarLogByClanTag: options.prefetchedRegularWarLogByClanTag,
			prefetchedRegularWarLogErrorByClanTag: options.prefetchedRegularWarLogErrorByClanTag,
			autoRefreshSnapshotMode: options.autoRefreshSnapshotMode === true,
		});
	} catch (err) {
		warLogLookupFailed = true;
		warLogLookupFailureReason = err && err.autoRefreshSnapshotMiss ? "snapshotMiss" : isPrivateWarLogError_(err) ? "privateWarLog" : "warLogLookupFailed";
	}
	if (warLogEntry && warHasMemberLevelDataForClan_(warLogEntry, clanTag)) {
		const finalized = finalizeRegularWarIntoWarPerformance_(warPerformance, warLogEntry, clanTag, finalizationTagSet, nowIso, "targetedWarLog", "targetedWarLogFallback", false);
		recordRegularWarFinalizationAttempt_(warPerformance, previousWarKey, "targetedWarLog", "targetedWarLogFallback", false, finalized, nowIso);
		return { attempted: true, finalized: finalized, source: "targetedWarLog", incomplete: false, reason: finalized ? "targetedWarLogFallback" : "targetedWarLogFallbackSkipped" };
	}

	if (!allowProvisionalFallback) {
		const waitingReason = warLogEntry
			? "warLogMissingMemberDetail_waitingForFinalData"
			: warLogLookupFailed
				? (warLogLookupFailureReason || "warLogLookupFailed") + "_waitingForFinalData"
				: "waitingForFinalData";
		Logger.log(
			"regularWar finalization provisional fallback blocked clanTag=%s warKey=%s reason=%s",
			clanTag,
			previousWarKey,
			waitingReason,
		);
		recordRegularWarFinalizationAttempt_(warPerformance, previousWarKey, "awaitingFinalData", waitingReason, false, false, nowIso);
		return { attempted: true, finalized: false, source: "awaitingFinalData", incomplete: false, reason: waitingReason };
	}

	if (previousSnapshot && previousSnapshot.warMeta && previousSnapshot.warMeta.warKey === previousWarKey) {
		const fallbackReason = warLogEntry
			? "warLogMissingMemberDetail_snapshotFallback"
			: warLogLookupFailed
				? (warLogLookupFailureReason || "warLogLookupFailed") + "_snapshotFallback"
				: "snapshotFallbackNoFinalData";
		const finalized = finalizeRegularWarFromSnapshot_(warPerformance, previousSnapshot, finalizationTagSet, nowIso, "liveSnapshotFallback", fallbackReason, true);
		recordRegularWarFinalizationAttempt_(warPerformance, previousWarKey, "liveSnapshotFallback", fallbackReason, true, finalized, nowIso);
		return { attempted: true, finalized: finalized, source: "liveSnapshotFallback", incomplete: true, reason: fallbackReason };
	}
	if (warLogLookupFailed) {
		const noSnapshotReason = (warLogLookupFailureReason || "warLogLookupFailed") + "_noSnapshot";
		recordRegularWarFinalizationAttempt_(warPerformance, previousWarKey, warLogLookupFailureReason || "warLogLookupFailed", noSnapshotReason, true, false, nowIso);
		return { attempted: true, finalized: false, source: warLogLookupFailureReason || "warLogLookupFailed", incomplete: true, reason: noSnapshotReason };
	}

	recordRegularWarFinalizationAttempt_(warPerformance, previousWarKey, "noFinalData", "noFinalDataAvailable", true, false, nowIso);
	return { attempted: true, finalized: false, source: "noFinalData", incomplete: true, reason: "noFinalDataAvailable" };
}

// Try to finalize previous regular war.
function tryFinalizePreviousRegularWar_(optionsRaw) {
	return finalizeRegularWarFromLiveOrFallback_(optionsRaw);
}

// Handle attempt repair incomplete regular war history.
function attemptRepairIncompleteRegularWarHistory_(optionsRaw) {
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const warPerformance = options.warPerformance && typeof options.warPerformance === "object" ? options.warPerformance : null;
	if (!warPerformance) {
		return {
			attemptedWarCount: 0,
			repairedWarCount: 0,
			warLogAvailable: false,
			warLogUnavailableReason: "",
			errorCount: 0,
			summary: summarizeRegularWarHistoryState_(null, options.nowIso),
		};
	}

	const nowIso = typeof options.nowIso === "string" && options.nowIso ? options.nowIso : new Date().toISOString();
	const clanTag = normalizeTag_(options.clanTag);
	const trackedTagSet = buildTagSetFromRaw_(options.trackedTagSet);
	const prefetchedRegularWarLogByClanTag =
		options.prefetchedRegularWarLogByClanTag && typeof options.prefetchedRegularWarLogByClanTag === "object" ? options.prefetchedRegularWarLogByClanTag : {};
	const prefetchedRegularWarLogErrorByClanTag =
		options.prefetchedRegularWarLogErrorByClanTag && typeof options.prefetchedRegularWarLogErrorByClanTag === "object" ? options.prefetchedRegularWarLogErrorByClanTag : {};
	const autoRefreshSnapshotMode = isAutoRefreshSnapshotMode_(options);
	const historyByKey = sanitizeRegularWarHistoryByKey_(warPerformance.regularWarHistoryByKey);
	const unresolvedWarKeys = Object.keys(historyByKey)
		.filter((warKey) => {
			const entry = sanitizeRegularWarHistoryEntry_(historyByKey[warKey], warKey);
			return !!(entry && entry.incomplete);
		})
		.sort();

	if (!unresolvedWarKeys.length) {
		rebuildRegularWarAggregatesFromHistory_(warPerformance, nowIso);
		return {
			attemptedWarCount: 0,
			repairedWarCount: 0,
			warLogAvailable: false,
			warLogUnavailableReason: "",
			errorCount: 0,
			summary: summarizeRegularWarHistoryState_(warPerformance, nowIso),
		};
	}

	let warLogEntries = [];
	let warLogAvailable = false;
	let warLogUnavailableReason = "";
	const errors = [];
	if (clanTag) {
		if (Object.prototype.hasOwnProperty.call(prefetchedRegularWarLogByClanTag, clanTag)) {
			warLogEntries = Array.isArray(prefetchedRegularWarLogByClanTag[clanTag]) ? prefetchedRegularWarLogByClanTag[clanTag] : [];
			warLogAvailable = true;
		} else if (Object.prototype.hasOwnProperty.call(prefetchedRegularWarLogErrorByClanTag, clanTag)) {
			const err = prefetchedRegularWarLogErrorByClanTag[clanTag];
			if (isPrivateWarLogError_(err)) {
				warLogUnavailableReason = "privateWarLog";
			} else {
				warLogUnavailableReason = "warLogLookupFailed";
				errors.push(errorMessage_(err));
			}
		} else if (autoRefreshSnapshotMode) {
			const err = buildAutoRefreshSnapshotMissError_("regularWarLog", clanTag, "attemptRepairIncompleteRegularWarHistory");
			warLogUnavailableReason = "snapshotMiss";
			errors.push(errorMessage_(err));
		} else {
			try {
				warLogEntries = fetchClanWarLog_(clanTag, REGULAR_WAR_WARLOG_LIMIT);
				warLogAvailable = true;
			} catch (err) {
				if (isPrivateWarLogError_(err)) {
					warLogUnavailableReason = "privateWarLog";
				} else {
					warLogUnavailableReason = "warLogLookupFailed";
					errors.push(errorMessage_(err));
				}
			}
		}
	}
	const warLogByKey = warLogAvailable ? buildWarLogEntryMapByWarKey_(warLogEntries, clanTag) : {};
	let repairedWarCount = 0;
	let attemptedWarCount = 0;

	for (let i = 0; i < unresolvedWarKeys.length; i++) {
		const warKey = unresolvedWarKeys[i];
		attemptedWarCount++;
		markRegularWarHistoryRepairAttempt_(warPerformance, warKey, nowIso);
		if (!warLogAvailable) continue;
		const warLogEntry = Object.prototype.hasOwnProperty.call(warLogByKey, warKey) ? warLogByKey[warKey] : null;
		if (!warLogEntry || !warHasMemberLevelDataForClan_(warLogEntry, clanTag)) continue;
		const repairTagSet = buildRegularWarFinalizeTagSet_(warPerformance, warKey, trackedTagSet);
		const repaired = finalizeRegularWarIntoWarPerformance_(warPerformance, warLogEntry, clanTag, repairTagSet, nowIso, "repairWarLog", "repairFromWarLog", false);
		if (repaired) repairedWarCount++;
	}

	rebuildRegularWarAggregatesFromHistory_(warPerformance, nowIso);
	return {
		attemptedWarCount: attemptedWarCount,
		repairedWarCount: repairedWarCount,
		warLogAvailable: warLogAvailable,
		warLogUnavailableReason: warLogUnavailableReason,
		errorCount: errors.length,
		errors: errors,
		summary: summarizeRegularWarHistoryState_(warPerformance, nowIso),
	};
}

// Ensure tracked war membership.
function ensureTrackedWarMembership_(warPerformance, activeTagSetRaw, nowIso) {
	if (!warPerformance || typeof warPerformance !== "object") return;
	const activeTagSet = activeTagSetRaw && typeof activeTagSetRaw === "object" ? activeTagSetRaw : {};
	const nowText = typeof nowIso === "string" && nowIso ? nowIso : new Date().toISOString();
	const membershipByTag = warPerformance.membershipByTag && typeof warPerformance.membershipByTag === "object" ? warPerformance.membershipByTag : {};
	const allTags = Object.assign({}, membershipByTag, activeTagSet);
	for (const rawTag in allTags) {
		if (!Object.prototype.hasOwnProperty.call(allTags, rawTag)) continue;
		const tag = normalizeTag_(rawTag);
		if (!tag) continue;
		const entry = sanitizeRegularWarMembershipEntry_(membershipByTag[tag]);
		const isActive = !!activeTagSet[tag];
		if (!entry.firstSeenAt) entry.firstSeenAt = nowText;
		if (isActive) {
			entry.status = "active";
			entry.lastSeenAt = nowText;
			entry.missingSince = "";
		} else {
			if (entry.status !== "temporaryMissing") {
				entry.status = "temporaryMissing";
				entry.missingSince = nowText;
			} else if (!(parseIsoToMs_(entry.missingSince) > 0)) {
				entry.missingSince = nowText;
			}
		}
		membershipByTag[tag] = entry;
	}
	warPerformance.membershipByTag = membershipByTag;
}

// Mark tracked member missing.
function markTrackedMemberMissing_(warPerformance, missingTagSetRaw, nowIso) {
	if (!warPerformance || typeof warPerformance !== "object") return;
	const missingTagSet = missingTagSetRaw && typeof missingTagSetRaw === "object" ? missingTagSetRaw : {};
	const nowText = typeof nowIso === "string" && nowIso ? nowIso : new Date().toISOString();
	const membershipByTag = warPerformance.membershipByTag && typeof warPerformance.membershipByTag === "object" ? warPerformance.membershipByTag : {};
	const tags = Object.keys(missingTagSet);
	for (let i = 0; i < tags.length; i++) {
		const tag = normalizeTag_(tags[i]);
		if (!tag) continue;
		const entry = sanitizeRegularWarMembershipEntry_(membershipByTag[tag]);
		if (!entry.firstSeenAt) entry.firstSeenAt = nowText;
		if (!(parseIsoToMs_(entry.missingSince) > 0)) entry.missingSince = nowText;
		entry.status = "temporaryMissing";
		membershipByTag[tag] = entry;
	}
	warPerformance.membershipByTag = membershipByTag;
}

// Prune expired tracked war members.
function pruneExpiredTrackedWarMembers_(warPerformance, nowIso) {
	if (!warPerformance || typeof warPerformance !== "object") return [];
	const membershipByTag = warPerformance.membershipByTag && typeof warPerformance.membershipByTag === "object" ? warPerformance.membershipByTag : {};
	const nowMs = parseIsoToMs_(nowIso) || Date.now();
	const removedTags = [];
	for (const rawTag in membershipByTag) {
		if (!Object.prototype.hasOwnProperty.call(membershipByTag, rawTag)) continue;
		const tag = normalizeTag_(rawTag);
		if (!tag) continue;
		const entry = sanitizeRegularWarMembershipEntry_(membershipByTag[rawTag]);
		if (entry.status !== "temporaryMissing") continue;
		const missingSinceMs = parseIsoToMs_(entry.missingSince);
		if (!(missingSinceMs > 0) || nowMs - missingSinceMs < REGULAR_WAR_MISSING_GRACE_MS) continue;
		delete membershipByTag[rawTag];
		if (warPerformance.byTag && Object.prototype.hasOwnProperty.call(warPerformance.byTag, tag)) {
			delete warPerformance.byTag[tag];
		}
		removedTags.push(tag);
	}
	warPerformance.membershipByTag = membershipByTag;
	return removedTags;
}

// Build roster active tag set.
function buildRosterActiveTagSet_(roster) {
	const out = {};
	const rosterObj = roster && typeof roster === "object" ? roster : {};
	const players = [].concat(Array.isArray(rosterObj.main) ? rosterObj.main : []).concat(Array.isArray(rosterObj.subs) ? rosterObj.subs : []);
	for (let i = 0; i < players.length; i++) {
		const tag = normalizeTag_(players[i] && players[i].tag);
		if (!tag) continue;
		out[tag] = true;
	}
	return out;
}

// Build roster missing tag set.
function buildRosterMissingTagSet_(roster) {
	const out = {};
	const missing = Array.isArray(roster && roster.missing) ? roster.missing : [];
	for (let i = 0; i < missing.length; i++) {
		const tag = normalizeTag_(missing[i] && missing[i].tag);
		if (!tag) continue;
		out[tag] = true;
	}
	return out;
}

// Remove roster players by tag set.
function removeRosterPlayersByTagSet_(roster, tagSetRaw) {
	if (!roster || typeof roster !== "object") return false;
	const tagSet = tagSetRaw && typeof tagSetRaw === "object" ? tagSetRaw : {};
	let changed = false;
	// Handle filter players.
	const filterPlayers = (playersRaw) => {
		const players = Array.isArray(playersRaw) ? playersRaw : [];
		const out = [];
		for (let i = 0; i < players.length; i++) {
			const player = players[i] && typeof players[i] === "object" ? players[i] : {};
			const tag = normalizeTag_(player.tag);
			if (tag && tagSet[tag]) {
				changed = true;
				continue;
			}
			out.push(player);
		}
		return out;
	};
	roster.main = filterPlayers(roster.main);
	roster.subs = filterPlayers(roster.subs);
	roster.missing = filterPlayers(roster.missing);
	return changed;
}

// Build tracked war history tag set.
function buildTrackedWarHistoryTagSet_(roster, warPerformanceRaw, nowIso) {
	const out = Object.assign(buildRosterPoolTagSet_(roster), buildCwlRegisteredTagSet_(roster));
	const projectedTagSet = buildRosterPublicLineupProjectionTagSet_(roster);
	const projectedTags = Object.keys(projectedTagSet);
	for (let i = 0; i < projectedTags.length; i++) {
		const tag = normalizeTag_(projectedTags[i]);
		if (!tag) continue;
		out[tag] = true;
	}
	const warPerformance = warPerformanceRaw && typeof warPerformanceRaw === "object" ? warPerformanceRaw : {};
	const membershipByTag = warPerformance.membershipByTag && typeof warPerformance.membershipByTag === "object" ? warPerformance.membershipByTag : {};
	const nowMs = parseIsoToMs_(nowIso) || Date.now();
	const tags = Object.keys(membershipByTag);
	for (let i = 0; i < tags.length; i++) {
		const tag = normalizeTag_(tags[i]);
		if (!tag) continue;
		const entry = sanitizeRegularWarMembershipEntry_(membershipByTag[tags[i]]);
		if (entry.status !== "temporaryMissing") {
			out[tag] = true;
			continue;
		}
		const missingSinceMs = parseIsoToMs_(entry.missingSince);
		if (!(missingSinceMs > 0) || nowMs - missingSinceMs < REGULAR_WAR_MISSING_GRACE_MS) out[tag] = true;
	}
	return out;
}

// Update war performance membership.
function updateWarPerformanceMembership_(roster, nowIso) {
	if (!roster || typeof roster !== "object") return;
	const warPerformance = ensureWarPerformance_(roster);
	const nowText = typeof nowIso === "string" && nowIso ? nowIso : new Date().toISOString();
	const activeTagSet = buildRosterActiveTagSet_(roster);
	const missingTagSet = buildRosterMissingTagSet_(roster);
	ensureTrackedWarMembership_(warPerformance, activeTagSet, nowText);
	markTrackedMemberMissing_(warPerformance, missingTagSet, nowText);
	const removedTags = pruneExpiredTrackedWarMembers_(warPerformance, nowText);
	const removedTagSet = {};
	for (let i = 0; i < removedTags.length; i++) {
		removedTagSet[removedTags[i]] = true;
	}
	if (Object.keys(removedTagSet).length > 0) {
		const removedFromRoster = removeRosterPlayersByTagSet_(roster, removedTagSet);
		if (removedFromRoster) {
			normalizeRosterSlots_(roster);
			clearRosterBenchSuggestions_(roster);
		}
	}
	for (let i = 0; i < removedTags.length; i++) {
		pruneTagFromRosterTrackingState_(roster, removedTags[i]);
	}
	warPerformance.lastRefreshedAt = nowText;
	roster.warPerformance = warPerformance;
}

// Sanitize regular war membership entry.
function sanitizeRegularWarMembershipEntry_(entryRaw) {
	const entry = entryRaw && typeof entryRaw === "object" ? entryRaw : {};
	const out = createEmptyRegularWarMembershipEntry_();
	const statusRaw = String(entry.status == null ? "" : entry.status)
		.trim()
		.toLowerCase();
	out.firstSeenAt = typeof entry.firstSeenAt === "string" ? entry.firstSeenAt : "";
	out.lastSeenAt = typeof entry.lastSeenAt === "string" ? entry.lastSeenAt : "";
	out.missingSince = typeof entry.missingSince === "string" ? entry.missingSince : "";
	out.status = statusRaw === "temporarymissing" ? "temporaryMissing" : "active";
	return out;
}

function sanitizeWarAttackStanding_(raw) {
	if (!raw || !Number.isSafeInteger(raw.attacksAllowed) || raw.attacksAllowed <= 0) return null;
	const attacksAllowed = raw.attacksAllowed;
	const validCount = (count) => Number.isInteger(count) && count >= 0 && count <= attacksAllowed;
	const standing = { attacksAllowed };
	if (validCount(raw.clanAttacks)) standing.clanAttacks = raw.clanAttacks;
	if (validCount(raw.opponentAttacks)) standing.opponentAttacks = raw.opponentAttacks;
	return standing.clanAttacks != null || standing.opponentAttacks != null ? standing : null;
}

function buildWarAttackStanding_(teamSize, attacksPerMember, clanSide, opponentSide) {
	if (!Number.isInteger(teamSize) || teamSize <= 0 || !Number.isInteger(attacksPerMember) || attacksPerMember <= 0) return null;
	const countAttacks = (side) => {
		if (!side) return null;
		if (Number.isInteger(side.attacks) && side.attacks >= 0) return side.attacks;
		if (!Array.isArray(side.members) || side.members.length !== teamSize) return null;
		return side.members.reduce((sum, member) => sum + (Array.isArray(member && member.attacks) ? member.attacks.length : 0), 0);
	};
	return sanitizeWarAttackStanding_({
		attacksAllowed: teamSize * attacksPerMember,
		clanAttacks: countAttacks(clanSide),
		opponentAttacks: countAttacks(opponentSide),
	});
}

// Sanitize regular war current war.
function sanitizeRegularWarCurrentWar_(rawCurrentWar) {
	const currentWar = rawCurrentWar && typeof rawCurrentWar === "object" ? rawCurrentWar : {};
	const state = normalizeWarState_(currentWar.state);
	const clanTag = normalizeTag_(currentWar.clanTag);
	const opponentTag = normalizeTag_(currentWar.opponentTag);
	const preparationStartTime = typeof currentWar.preparationStartTime === "string" ? currentWar.preparationStartTime : "";
	const startTime = typeof currentWar.startTime === "string" ? currentWar.startTime : "";
	const endTime = typeof currentWar.endTime === "string" ? currentWar.endTime : "";
	const warKey = getStableRegularWarKey_(currentWar, clanTag);
	const attackStanding = sanitizeWarAttackStanding_(currentWar.attackStanding);
	return {
		warKey: warKey,
		available: toBooleanFlag_(currentWar.available),
		starStandingAvailable: toBooleanFlag_(currentWar.starStandingAvailable),
		state: state || "notinwar",
		teamSize: toNonNegativeInt_(currentWar.teamSize),
		attacksPerMember: toNonNegativeInt_(currentWar.attacksPerMember),
		clanTag: clanTag,
		clanName: typeof currentWar.clanName === "string" ? currentWar.clanName : "",
		clanStars: toNonNegativeInt_(currentWar.clanStars),
		opponentTag: opponentTag,
		opponentName: typeof currentWar.opponentName === "string" ? currentWar.opponentName : "",
		opponentStars: toNonNegativeInt_(currentWar.opponentStars),
		...(attackStanding ? { attackStanding } : {}),
		preparationStartTime: preparationStartTime,
		startTime: startTime,
		endTime: endTime,
		unavailableReason: typeof currentWar.unavailableReason === "string" ? currentWar.unavailableReason : "",
		statusMessage: typeof currentWar.statusMessage === "string" ? currentWar.statusMessage : "",
	};
}

// Sanitize compact CWL current-war metadata retained with roster stats.
function sanitizeCwlCurrentWar_(rawCurrentWar) {
	const currentWar = rawCurrentWar && typeof rawCurrentWar === "object" ? rawCurrentWar : {};
	const state = normalizeWarState_(currentWar.state || currentWar.warState);
	if (state !== "preparation" && state !== "inwar") return null;
	const clanTag = normalizeTag_(currentWar.clanTag);
	const opponentTag = normalizeTag_(currentWar.opponentTag);
	const warTag = normalizeTag_(currentWar.warTag);
	if (!clanTag || !opponentTag || !warTag) return null;
	const attackStanding = sanitizeWarAttackStanding_(currentWar.attackStanding);
	return {
		warTag: warTag,
		state: state,
		roundIndex: toNonNegativeInt_(currentWar.roundIndex),
		clanTag: clanTag,
		clanName: typeof currentWar.clanName === "string" ? currentWar.clanName : "",
		clanStars: toNonNegativeInt_(currentWar.clanStars),
		opponentTag: opponentTag,
		opponentName: typeof currentWar.opponentName === "string" ? currentWar.opponentName : "",
		opponentStars: toNonNegativeInt_(currentWar.opponentStars),
		starStandingAvailable: toBooleanFlag_(currentWar.starStandingAvailable),
		...(attackStanding ? { attackStanding } : {}),
		startTime: typeof currentWar.startTime === "string" ? currentWar.startTime : "",
		endTime: typeof currentWar.endTime === "string" ? currentWar.endTime : "",
	};
}

// Build compact CWL current-war metadata from an already-fetched war payload.
function buildCwlCurrentWarFromWar_(warRaw, warTagRaw, clanTagRaw, roundIndexRaw) {
	const war = warRaw && typeof warRaw === "object" ? warRaw : {};
	const clanTag = normalizeTag_(clanTagRaw);
	const state = normalizeWarState_(war.state);
	if (state !== "preparation" && state !== "inwar") return null;
	const sides = getWarSidesForClan_(war, clanTag);
	if (!sides) return null;
	return sanitizeCwlCurrentWar_({
		warTag: warTagRaw,
		state: state,
		roundIndex: roundIndexRaw,
		clanTag: normalizeTag_(sides.side && sides.side.tag) || clanTag,
		clanName: String(sides.side && sides.side.name != null ? sides.side.name : ""),
		clanStars: toNonNegativeInt_(sides.side && sides.side.stars),
		opponentTag: normalizeTag_(sides.opponentSide && sides.opponentSide.tag),
		opponentName: String(sides.opponentSide && sides.opponentSide.name != null ? sides.opponentSide.name : ""),
		opponentStars: toNonNegativeInt_(sides.opponentSide && sides.opponentSide.stars),
		starStandingAvailable: true,
		attackStanding: buildWarAttackStanding_(war.teamSize, 1, sides.side, sides.opponentSide),
		startTime: typeof war.startTime === "string" ? war.startTime : "",
		endTime: typeof war.endTime === "string" ? war.endTime : "",
	});
}

// Sanitize regular war aggregate meta.
function sanitizeRegularWarAggregateMeta_(rawMeta) {
	const meta = rawMeta && typeof rawMeta === "object" ? rawMeta : {};
	const statusLevelRaw = String(meta.statusLevel == null ? "" : meta.statusLevel)
		.trim()
		.toLowerCase();
	return {
		source: typeof meta.source === "string" ? meta.source : "",
		warLogAvailable: toBooleanFlag_(meta.warLogAvailable),
		warsTracked: toNonNegativeInt_(meta.warsTracked),
		lastSuccessfulWarLogRefreshAt: typeof meta.lastSuccessfulWarLogRefreshAt === "string" ? meta.lastSuccessfulWarLogRefreshAt : "",
		unavailableReason: typeof meta.unavailableReason === "string" ? meta.unavailableReason : "",
		unresolvedIncompleteWarCount: toNonNegativeInt_(meta.unresolvedIncompleteWarCount),
		pendingRecentRepairCount: toNonNegativeInt_(meta.pendingRecentRepairCount),
		staleUnresolvedWarCount: toNonNegativeInt_(meta.staleUnresolvedWarCount),
		oldestUnresolvedIncompleteAt: typeof meta.oldestUnresolvedIncompleteAt === "string" ? meta.oldestUnresolvedIncompleteAt : "",
		lastRepairAttemptAt: typeof meta.lastRepairAttemptAt === "string" ? meta.lastRepairAttemptAt : "",
		lastRepairSuccessAt: typeof meta.lastRepairSuccessAt === "string" ? meta.lastRepairSuccessAt : "",
		statusLevel: statusLevelRaw === "warning" || statusLevelRaw === "info" ? statusLevelRaw : "",
		statusMessage: typeof meta.statusMessage === "string" ? meta.statusMessage : "",
	};
}

// Sanitize CWL stat entry.
function sanitizeCwlStatEntry_(entryRaw) {
	const entry = entryRaw && typeof entryRaw === "object" ? entryRaw : {};
	const resolvedWarDays = entry.resolvedWarDays != null ? toNonNegativeInt_(entry.resolvedWarDays) : toNonNegativeInt_(entry.daysInLineup);
	const out = createEmptyCwlStatEntry_();
	out.starsTotal = toNonNegativeInt_(entry.starsTotal);
	out.daysInLineup = resolvedWarDays;
	out.resolvedWarDays = resolvedWarDays;
	out.attacksMade = toNonNegativeInt_(entry.attacksMade);
	out.missedAttacks = toNonNegativeInt_(entry.missedAttacks);
	out.threeStarCount = toNonNegativeInt_(entry.threeStarCount);
	out.totalDestruction = toNonNegativeInt_(entry.totalDestruction);
	out.countedAttacks = toNonNegativeInt_(entry.countedAttacks);
	out.currentWarAttackPending = Math.min(1, toNonNegativeInt_(entry.currentWarAttackPending));
	out.hitUpCount = toNonNegativeInt_(entry.hitUpCount);
	out.hitDownCount = toNonNegativeInt_(entry.hitDownCount);
	out.sameThHitCount = toNonNegativeInt_(entry.sameThHitCount);
	out.defenseAttacksReceived = toNonNegativeInt_(entry.defenseAttacksReceived);
	out.successfulDefensiveAttacks = toNonNegativeInt_(entry.successfulDefensiveAttacks);
	out.attackedDefenseDays = toNonNegativeInt_(entry.attackedDefenseDays);
	out.defenseHolds = toNonNegativeInt_(entry.defenseHolds);
	out.threeStarAttacksConceded = toNonNegativeInt_(entry.threeStarAttacksConceded);
	out.defenseStarsConceded = entry.defenseStarsConceded != null
		? toNonNegativeInt_(entry.defenseStarsConceded)
		: toNonNegativeInt_(entry.bestStarsConceded);
	out.bestStarsConceded = out.defenseStarsConceded;
	out.bestDestructionConceded = toNonNegativeInt_(entry.bestDestructionConceded);
	out.unattackedDefenseDays = toNonNegativeInt_(entry.unattackedDefenseDays);
	const attackResults = sanitizeCwlAttackResults_(entry.attackResults);
	if (attackResults.length) out.attackResults = attackResults;
	return out;
}

// Derive CWL metrics.
function deriveCwlMetrics_(entryRaw) {
	const entry = sanitizeCwlStatEntry_(entryRaw);
	const possibleStars = 3 * entry.resolvedWarDays;
	return {
		starsTotal: entry.starsTotal,
		daysInLineup: entry.daysInLineup,
		resolvedWarDays: entry.resolvedWarDays,
		attacksMade: entry.attacksMade,
		missedAttacks: entry.missedAttacks,
		threeStarCount: entry.threeStarCount,
		totalDestruction: entry.totalDestruction,
		countedAttacks: entry.countedAttacks,
		currentWarAttackPending: entry.currentWarAttackPending,
		hitUpCount: entry.hitUpCount,
		hitDownCount: entry.hitDownCount,
		sameThHitCount: entry.sameThHitCount,
		defenseAttacksReceived: entry.defenseAttacksReceived,
		successfulDefensiveAttacks: entry.successfulDefensiveAttacks,
		attackedDefenseDays: entry.attackedDefenseDays,
		defenseHolds: entry.defenseHolds,
		threeStarAttacksConceded: entry.threeStarAttacksConceded,
		defenseStarsConceded: entry.defenseStarsConceded,
		bestStarsConceded: entry.bestStarsConceded,
		bestDestructionConceded: entry.bestDestructionConceded,
		unattackedDefenseDays: entry.unattackedDefenseDays,
		avgDefenseStarsConceded: entry.attackedDefenseDays > 0 ? entry.defenseStarsConceded / entry.attackedDefenseDays : null,
		avgBestStarsConceded: entry.attackedDefenseDays > 0 ? entry.bestStarsConceded / entry.attackedDefenseDays : null,
		avgBestDestructionConceded: entry.attackedDefenseDays > 0 ? entry.bestDestructionConceded / entry.attackedDefenseDays : null,
		possibleStars: possibleStars,
		starsPerf: possibleStars > 0 ? entry.starsTotal / possibleStars : null,
		avgDestruction: entry.countedAttacks > 0 ? entry.totalDestruction / entry.countedAttacks : null,
		destructionPerf: entry.resolvedWarDays > 0 ? entry.totalDestruction / (100 * entry.resolvedWarDays) : null,
	};
}

// Handle read attack destruction.
function readAttackDestruction_(attackRaw) {
	const attack = attackRaw && typeof attackRaw === "object" ? attackRaw : {};
	const raw = attack.destructionPercentage != null ? attack.destructionPercentage : attack.destruction;
	return toNonNegativeInt_(raw);
}

// Build member TH by tag.
function buildMemberThByTag_(membersRaw) {
	const out = {};
	const members = Array.isArray(membersRaw) ? membersRaw : [];
	for (let i = 0; i < members.length; i++) {
		const member = members[i] && typeof members[i] === "object" ? members[i] : {};
		const tag = normalizeTag_(member.tag);
		const th = readTownHallLevel_(member);
		if (!tag || !isFinite(th)) continue;
		out[tag] = Math.max(0, Math.floor(th));
	}
	return out;
}

// Handle metric compare value.
function metricCompareValue_(value) {
	return value == null ? -1 : value;
}

// Build history retention tag set.
function buildHistoryRetentionTagSet_(rosterPoolTagSetRaw, warPerformanceRaw, regularWarRaw, nowIso, projectedTagSetRaw) {
	const out = {};
	const rosterPoolTagSet = rosterPoolTagSetRaw && typeof rosterPoolTagSetRaw === "object" ? rosterPoolTagSetRaw : {};
	for (const rawTag in rosterPoolTagSet) {
		if (!Object.prototype.hasOwnProperty.call(rosterPoolTagSet, rawTag)) continue;
		const tag = normalizeTag_(rawTag);
		if (tag) out[tag] = true;
	}
	const projectedTagSet = projectedTagSetRaw && typeof projectedTagSetRaw === "object" ? projectedTagSetRaw : {};
	for (const rawTag in projectedTagSet) {
		if (!Object.prototype.hasOwnProperty.call(projectedTagSet, rawTag)) continue;
		const tag = normalizeTag_(rawTag);
		if (tag) out[tag] = true;
	}

	const nowMs = parseIsoToMs_(nowIso) || Date.now();
	// Add membership.
	const addMembership = (membershipRaw) => {
		const membershipByTag = membershipRaw && typeof membershipRaw === "object" ? membershipRaw : {};
		const keys = Object.keys(membershipByTag);
		for (let i = 0; i < keys.length; i++) {
			const tag = normalizeTag_(keys[i]);
			if (!tag) continue;
			const entry = sanitizeRegularWarMembershipEntry_(membershipByTag[keys[i]]);
			if (entry.status !== "temporaryMissing") {
				out[tag] = true;
				continue;
			}
			const missingSinceMs = parseIsoToMs_(entry.missingSince);
			if (!(missingSinceMs > 0) || nowMs - missingSinceMs < REGULAR_WAR_MISSING_GRACE_MS) {
				out[tag] = true;
			}
		}
	};

	const warPerformance = warPerformanceRaw && typeof warPerformanceRaw === "object" ? warPerformanceRaw : {};
	addMembership(warPerformance.membershipByTag);
	const cwlBaselineByTag = sanitizeCwlPreSeasonBaselineByTag_(warPerformance.cwlPreSeasonBaselineByTag);
	const cwlBaselineTags = Object.keys(cwlBaselineByTag);
	for (let i = 0; i < cwlBaselineTags.length; i++) {
		const tag = normalizeTag_(cwlBaselineTags[i]);
		if (tag) out[tag] = true;
	}
	const regularWar = regularWarRaw && typeof regularWarRaw === "object" ? regularWarRaw : {};
	addMembership(regularWar.membershipByTag);
	return out;
}

// Keep one compact lineup/result snapshot per actual league round.
function sanitizeCwlAttackDays_(daysRaw, retainedTagSet) {
	const days = Array.isArray(daysRaw) ? daysRaw : [];
	const byRound = {};
	const allowedTags = retainedTagSet && typeof retainedTagSet === "object" ? retainedTagSet : {};
	for (let i = 0; i < days.length; i++) {
		const day = days[i] && typeof days[i] === "object" ? days[i] : {};
		const roundIndex = day.roundIndex;
		const state = normalizeWarState_(day.state);
		const warTag = normalizeTag_(day.warTag);
		if (!Number.isInteger(roundIndex) || roundIndex < 0 || roundIndex >= 7 || !warTag) continue;
		if (state !== "preparation" && state !== "inwar" && state !== "warended") continue;
		const rawStars = day.starsByTag && typeof day.starsByTag === "object" ? day.starsByTag : {};
		const starsByTag = {};
		Object.keys(rawStars).forEach(function (rawTag) {
			const tag = normalizeTag_(rawTag);
			if (!tag || !allowedTags[tag]) return;
			const stars = rawStars[rawTag];
			// Firebase removes null-valued keys. Keep unused lineup slots as -1,
			// so a pending or missed attack stays distinct from being benched.
			if (stars === null || (Number.isInteger(stars) && stars >= -1 && stars <= 3)) starsByTag[tag] = stars === null ? -1 : stars;
		});
		byRound[roundIndex] = { roundIndex: roundIndex, warTag: warTag, state: state, starsByTag: starsByTag };
		const endedAt = parseIsoToMs_(day.verifiedEndedAt);
		if (state === "warended" && endedAt > 0) byRound[roundIndex].verifiedEndedAt = new Date(endedAt).toISOString();
	}
	return Object.keys(byRound).sort((left, right) => Number(left) - Number(right)).map((key) => byRound[key]);
}

function buildCwlAttackDay_(roundIndex, warTag, state, aggregateByTagRaw, retainedTagSet, verifiedEndedAt) {
	const aggregate = aggregateByTagRaw && typeof aggregateByTagRaw === "object" ? aggregateByTagRaw : {};
	const starsByTag = {};
	Object.keys(aggregate).forEach(function (tag) {
		const stats = aggregate[tag] || {};
		starsByTag[tag] = normalizeWarState_(state) !== "preparation" && (toNonNegativeInt_(stats.attacksMade) > 0 || toNonNegativeInt_(stats.countedAttacks) > 0)
			? Math.min(3, toNonNegativeInt_(stats.starsTotal)) : -1;
	});
	return sanitizeCwlAttackDays_([{ roundIndex: roundIndex, warTag: warTag, state: state, starsByTag: starsByTag, verifiedEndedAt: verifiedEndedAt }], retainedTagSet)[0] || null;
}

// Sanitize roster CWL stats.
function sanitizeRosterCwlStats_(rawStats, retainedTagSet) {
	if (rawStats == null) return null;
	const stats = rawStats && typeof rawStats === "object" ? rawStats : {};
	const allowedTags = retainedTagSet && typeof retainedTagSet === "object" ? retainedTagSet : {};
	const byTagRaw = stats.byTag && typeof stats.byTag === "object" ? stats.byTag : {};
	const byTag = {};
	const keys = Object.keys(byTagRaw);

	for (let i = 0; i < keys.length; i++) {
		const normalizedTag = normalizeTag_(keys[i]);
		if (!normalizedTag || !allowedTags[normalizedTag]) continue;

		byTag[normalizedTag] = sanitizeCwlStatEntry_(byTagRaw[keys[i]]);
	}

	const out = {
		lastRefreshedAt: typeof stats.lastRefreshedAt === "string" ? stats.lastRefreshedAt : "",
		season: typeof stats.season === "string" ? stats.season : "",
		byTag: byTag,
	};
	if (Array.isArray(stats.attackDays)) out.attackDays = sanitizeCwlAttackDays_(stats.attackDays, allowedTags);
	const currentWar = sanitizeCwlCurrentWar_(stats.currentWar);
	if (currentWar) out.currentWar = currentWar;
	const reminderWar = sanitizeAttackReminderWarSnapshot_(stats.reminderWar);
	if (reminderWar && reminderWar.mode === "cwl") out.reminderWar = reminderWar;
	return out;
}

// Sanitize roster regular war.
function sanitizeRosterRegularWar_(regularWarRaw, retainedTagSet) {
	if (regularWarRaw == null) return null;
	const regularWar = regularWarRaw && typeof regularWarRaw === "object" ? regularWarRaw : {};
	const allowedTags = retainedTagSet && typeof retainedTagSet === "object" ? retainedTagSet : {};
	const byTagRaw = regularWar.byTag && typeof regularWar.byTag === "object" ? regularWar.byTag : {};
	const membershipByTagRaw = regularWar.membershipByTag && typeof regularWar.membershipByTag === "object" ? regularWar.membershipByTag : {};
	const byTag = {};
	const membershipByTag = {};
	const byTagKeys = Object.keys(byTagRaw);
	const membershipKeys = Object.keys(membershipByTagRaw);

	for (let i = 0; i < byTagKeys.length; i++) {
		const normalizedTag = normalizeTag_(byTagKeys[i]);
		if (!normalizedTag || !allowedTags[normalizedTag]) continue;
		const entry = byTagRaw[byTagKeys[i]] && typeof byTagRaw[byTagKeys[i]] === "object" ? byTagRaw[byTagKeys[i]] : {};
		byTag[normalizedTag] = {
			current: sanitizeRegularWarCurrentEntry_(entry.current, entry.current && entry.current.attacksAllowed),
			aggregate: sanitizeRegularWarAggregateEntry_(entry.aggregate),
		};
	}

	for (let i = 0; i < membershipKeys.length; i++) {
		const normalizedTag = normalizeTag_(membershipKeys[i]);
		if (!normalizedTag || !allowedTags[normalizedTag]) continue;
		membershipByTag[normalizedTag] = sanitizeRegularWarMembershipEntry_(membershipByTagRaw[membershipKeys[i]]);
	}

	return {
		lastRefreshedAt: typeof regularWar.lastRefreshedAt === "string" ? regularWar.lastRefreshedAt : "",
		currentWar: sanitizeRegularWarCurrentWar_(regularWar.currentWar),
		aggregateMeta: sanitizeRegularWarAggregateMeta_(regularWar.aggregateMeta),
		byTag: byTag,
		membershipByTag: membershipByTag,
		reminderWar: regularWar.reminderWar && regularWar.reminderWar.mode === "regular"
			? sanitizeAttackReminderWarSnapshot_(regularWar.reminderWar) : null,
	};
}
