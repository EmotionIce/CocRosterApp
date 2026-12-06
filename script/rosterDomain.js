// Core roster-domain normalization and manipulation helpers.

// Compare by ordering rule.
function compareByOrderingRule_(a, b) {
	const aTh = a && typeof a.th === "number" && isFinite(a.th) ? a.th : -1;
	const bTh = b && typeof b.th === "number" && isFinite(b.th) ? b.th : -1;
	if (aTh !== bTh) return bTh - aTh;
	const aTag = normalizeTag_(a && a.tag);
	const bTag = normalizeTag_(b && b.tag);
	return aTag < bTag ? -1 : aTag > bTag ? 1 : 0;
}

// Convert a value to non negative int.
function toNonNegativeInt_(value) {
	const n = Number(value);
	if (!isFinite(n)) return 0;
	return Math.max(0, Math.floor(n));
}

// Convert a value to boolean flag.
function toBooleanFlag_(value) {
	if (value === true || value === false) return value;
	const text = String(value == null ? "" : value)
		.trim()
		.toLowerCase();
	if (!text) return false;
	return text === "true" || text === "1" || text === "yes" || text === "on";
}

// Handle collect roster pool players.
function collectRosterPoolPlayers_(roster) {
	const main = Array.isArray(roster && roster.main) ? roster.main : [];
	const subs = Array.isArray(roster && roster.subs) ? roster.subs : [];
	const missing = Array.isArray(roster && roster.missing) ? roster.missing : [];
	const out = [];
	const seen = {};
	const pool = main.concat(subs).concat(missing);
	for (let i = 0; i < pool.length; i++) {
		const player = pool[i] && typeof pool[i] === "object" ? pool[i] : {};
		const tag = normalizeTag_(player.tag);
		if (!tag || seen[tag]) continue;
		seen[tag] = true;
		out.push(player);
	}
	return out;
}

// Game snapshots can identify a CWL season by its month or its start date.
function getCwlRosterSeasonMonth_(seasonRaw) {
	const season = String(seasonRaw || "").trim();
	return /^\d{4}-(0[1-9]|1[0-2])(?:-(0[1-9]|[12]\d|3[01]))?$/.test(season) ? season.slice(0, 7) : "";
}

// Find the registered CWL cohort for this clan and season.
function buildCwlRegisteredTagSet_(roster) {
	const membership = roster && roster.cwlRosterMembership;
	const registration = membership && membership.registration;
	const clanTag = normalizeTag_(roster && roster.connectedClanTag);
	const statsSeason = getCwlRosterSeasonMonth_(roster && roster.cwlStats && roster.cwlStats.season);
	const registrationSeason = getCwlRosterSeasonMonth_(registration && registration.season);
	if (getRosterTrackingMode_(roster) !== "cwl" || !clanTag || !registration ||
		normalizeTag_(membership.clanTag) !== clanTag || !registrationSeason || registrationSeason < statsSeason ||
		!Array.isArray(registration.players) || !registration.players.length) return null;
	const out = {};
	for (const player of registration.players) {
		const tag = normalizeTag_(player && player.tag);
		if (tag) out[tag] = true;
	}
	return out;
}

// Collect usable roster players from main and subs.
function collectRosterUsablePlayers_(roster) {
	const main = Array.isArray(roster && roster.main) ? roster.main : [];
	const subs = Array.isArray(roster && roster.subs) ? roster.subs : [];
	const out = [];
	const seen = {};
	const usable = main.concat(subs);
	for (let i = 0; i < usable.length; i++) {
		const player = usable[i] && typeof usable[i] === "object" ? usable[i] : {};
		const tag = normalizeTag_(player.tag);
		if (!tag || seen[tag]) continue;
		seen[tag] = true;
		out.push(player);
	}
	return out;
}

// Build roster pool tag set.
function buildRosterPoolTagSet_(roster) {
	const out = {};
	const players = collectRosterPoolPlayers_(roster);
	for (let i = 0; i < players.length; i++) {
		const tag = normalizeTag_(players[i] && players[i].tag);
		if (!tag) continue;
		out[tag] = true;
	}
	return out;
}

// Collect roster public lineup projection players.
function collectRosterPublicLineupProjectionPlayers_(rosterRaw) {
	const roster = rosterRaw && typeof rosterRaw === "object" ? rosterRaw : {};
	const projection = roster.publicLineupProjection && typeof roster.publicLineupProjection === "object" ? roster.publicLineupProjection : null;
	if (!projection) return [];
	const players = Array.isArray(projection.players) ? projection.players : [];
	const isActive = projection.active === true || (!Object.prototype.hasOwnProperty.call(projection, "active") && players.length > 0);
	if (!isActive) return [];
	const rosterTrackingMode = getRosterTrackingMode_(roster);
	const projectionTrackingModeRaw = String(projection.trackingMode == null ? "" : projection.trackingMode).trim();
	const projectionTrackingMode = projectionTrackingModeRaw === "regularWar" || projectionTrackingModeRaw === "cwl" ? projectionTrackingModeRaw : rosterTrackingMode;
	if (projectionTrackingMode !== rosterTrackingMode) return [];
	const projectionSource = String(projection.source == null ? "" : projection.source).trim();
	if (rosterTrackingMode === "cwl" && projectionSource === "regularWarCurrentWar") return [];
	if (rosterTrackingMode === "regularWar" && (projectionSource === "cwlCurrentWar" || projectionSource === "cwlPreparation")) return [];
	if (rosterTrackingMode === "cwl" && isCwlPreparationActive_(roster)) return [];

	const out = [];
	const seen = {};
	for (let i = 0; i < players.length; i++) {
		const player = players[i] && typeof players[i] === "object" ? players[i] : {};
		const tag = normalizeTag_(player.tag);
		if (!tag || seen[tag]) continue;
		seen[tag] = true;
		out.push(player);
	}
	return out;
}

// Build roster public lineup projection tag set.
function buildRosterPublicLineupProjectionTagSet_(rosterRaw) {
	const out = {};
	const players = collectRosterPublicLineupProjectionPlayers_(rosterRaw);
	for (let i = 0; i < players.length; i++) {
		const tag = normalizeTag_(players[i] && players[i].tag);
		if (!tag) continue;
		out[tag] = true;
	}
	return out;
}

// Sanitize roster bench suggestions.
function sanitizeRosterBenchSuggestions_(rawSuggestions, rosterPoolTagSet) {
	if (rawSuggestions == null) return null;
	const suggestions = rawSuggestions && typeof rawSuggestions === "object" ? rawSuggestions : {};
	const allowedTags = rosterPoolTagSet && typeof rosterPoolTagSet === "object" ? rosterPoolTagSet : {};
	const pairsRaw = Array.isArray(suggestions.pairs) ? suggestions.pairs : [];
	const benchTagsRaw = Array.isArray(suggestions.benchTags) ? suggestions.benchTags : [];
	const swapInTagsRaw = Array.isArray(suggestions.swapInTags) ? suggestions.swapInTags : [];
	const resultRaw = suggestions.result && typeof suggestions.result === "object" ? suggestions.result : {};
	const seenPairKeys = {};
	const seenBenchTags = {};
	const seenSwapInTags = {};
	const benchTags = [];
	const swapInTags = [];
	const pairs = [];
	// Sanitize tag list.
	const sanitizeTagList = (rawList) => {
		const list = Array.isArray(rawList) ? rawList : [];
		const out = [];
		const seen = {};
		for (let i = 0; i < list.length; i++) {
			const tag = normalizeTag_(list[i]);
			if (!tag || !allowedTags[tag] || seen[tag]) continue;
			seen[tag] = true;
			out.push(tag);
		}
		return out;
	};
	// Sanitize string list.
	const sanitizeStringList = (rawList, limit) => {
		const list = Array.isArray(rawList) ? rawList : [];
		const maxLen = Math.max(0, toNonNegativeInt_(limit || 0));
		const out = [];
		const seen = {};
		for (let i = 0; i < list.length; i++) {
			const text = String(list[i] == null ? "" : list[i]).trim();
			if (!text || seen[text]) continue;
			seen[text] = true;
			out.push(text);
			if (maxLen > 0 && out.length >= maxLen) break;
		}
		return out;
	};
	// Convert a value to finite number or null.
	const toFiniteNumberOrNull = (value) => {
		const n = Number(value);
		return isFinite(n) ? n : null;
	};

	// Add bench tag.
	const addBenchTag = (tagRaw) => {
		const tag = normalizeTag_(tagRaw);
		if (!tag || !allowedTags[tag] || seenBenchTags[tag]) return;
		seenBenchTags[tag] = true;
		benchTags.push(tag);
	};

	// Add swap in tag.
	const addSwapInTag = (tagRaw) => {
		const tag = normalizeTag_(tagRaw);
		if (!tag || !allowedTags[tag] || seenSwapInTags[tag]) return;
		seenSwapInTags[tag] = true;
		swapInTags.push(tag);
	};

	for (let i = 0; i < pairsRaw.length; i++) {
		const pair = pairsRaw[i] && typeof pairsRaw[i] === "object" ? pairsRaw[i] : {};
		const outTag = normalizeTag_(pair.outTag);
		const inTag = normalizeTag_(pair.inTag);
		if (!outTag || !inTag || !allowedTags[outTag] || !allowedTags[inTag]) continue;
		const pairKey = outTag + "|" + inTag;
		if (seenPairKeys[pairKey]) continue;
		seenPairKeys[pairKey] = true;
		addBenchTag(outTag);
		addSwapInTag(inTag);
		const pairOut = {
			outTag: outTag,
			inTag: inTag,
			reasonCode: typeof pair.reasonCode === "string" ? pair.reasonCode : "",
			reasonText: typeof pair.reasonText === "string" ? pair.reasonText : "",
		};
		if (typeof pair.shortReason === "string") pairOut.shortReason = pair.shortReason;
		const scoreDelta = toFiniteNumberOrNull(pair.scoreDelta);
		if (scoreDelta != null) pairOut.scoreDelta = scoreDelta;
		const reliabilityDelta = toFiniteNumberOrNull(pair.reliabilityDelta);
		if (reliabilityDelta != null) pairOut.reliabilityDelta = reliabilityDelta;
		pairs.push(pairOut);
	}

	for (let i = 0; i < benchTagsRaw.length; i++) addBenchTag(benchTagsRaw[i]);
	for (let i = 0; i < swapInTagsRaw.length; i++) addSwapInTag(swapInTagsRaw[i]);

	const updatedAt = typeof suggestions.updatedAt === "string" ? suggestions.updatedAt : "";
	const algorithm = typeof suggestions.algorithm === "string" ? suggestions.algorithm.trim() : "";
	const nextEditableDayIndexRaw = suggestions.nextEditableDayIndex;
	const nextEditableDayIndex = nextEditableDayIndexRaw == null ? null : Math.floor(Number(nextEditableDayIndexRaw));
	const safeNextEditableDayIndex = isFinite(nextEditableDayIndex) ? nextEditableDayIndex : null;
	const targetMainTags = sanitizeTagList(suggestions.targetMainTags);
	const actionableTargetMainTags = sanitizeTagList(suggestions.actionableTargetMainTags);
	const plannerSummaryRaw = suggestions.plannerSummary && typeof suggestions.plannerSummary === "object" ? suggestions.plannerSummary : null;
	let plannerSummary = null;
	if (plannerSummaryRaw) {
		const roundStatesRaw = Array.isArray(plannerSummaryRaw.roundStates) ? plannerSummaryRaw.roundStates : [];
		const roundStates = [];
		for (let i = 0; i < roundStatesRaw.length && i < 10; i++) {
			const state = String(roundStatesRaw[i] == null ? "" : roundStatesRaw[i]).trim();
			if (state === "completed" || state === "locked" || state === "editable") roundStates.push(state);
		}
		const next = {
			remainingEditableDays: toNonNegativeInt_(plannerSummaryRaw.remainingEditableDays),
			nextEditableDayIndex: toFiniteNumberOrNull(plannerSummaryRaw.nextEditableDayIndex) == null ? -1 : Math.floor(Number(plannerSummaryRaw.nextEditableDayIndex)),
			contextSource: String(plannerSummaryRaw.contextSource == null ? "" : plannerSummaryRaw.contextSource).trim(),
			estimatedContext: toBooleanFlag_(plannerSummaryRaw.estimatedContext),
			roundStates: roundStates,
			historyStatus: String(plannerSummaryRaw.historyStatus == null ? "" : plannerSummaryRaw.historyStatus).trim(),
			missedAttackSwapCount: toNonNegativeInt_(plannerSummaryRaw.missedAttackSwapCount),
			performanceSwapCount: toNonNegativeInt_(plannerSummaryRaw.performanceSwapCount),
			marginalSwapCount: toNonNegativeInt_(plannerSummaryRaw.marginalSwapCount),
			rewardRotationCount: toNonNegativeInt_(plannerSummaryRaw.rewardRotationCount),
			unreplacedMissedAttackTags: sanitizeTagList(plannerSummaryRaw.unreplacedMissedAttackTags),
			unreplacedPoorPerformanceTags: sanitizeTagList(plannerSummaryRaw.unreplacedPoorPerformanceTags),
			invalidConstraints: toBooleanFlag_(plannerSummaryRaw.invalidConstraints),
			invalidReason: String(plannerSummaryRaw.invalidReason == null ? "" : plannerSummaryRaw.invalidReason).trim(),
		};
		const solverMode = String(plannerSummaryRaw.solverMode == null ? "" : plannerSummaryRaw.solverMode).trim();
		if (solverMode) next.solverMode = solverMode;
		const warnings = sanitizeStringList(plannerSummaryRaw.warnings, 20);
		if (warnings.length) next.warnings = warnings;
		plannerSummary = next;
	}
	const configSnapshotRaw = suggestions.configSnapshot && typeof suggestions.configSnapshot === "object" ? suggestions.configSnapshot : null;
	let configSnapshot = null;
	if (configSnapshotRaw) {
		const next = {};
		const numericConfigKeys = [
			"defaultSeasonDays",
			"unknownStarsPerAppearance",
			"priorAppearances",
			"currentSeasonDecay",
			"oneStarPenalty",
			"zeroStarPenalty",
			"missedAttackPenalty",
			"seasonMissPenalty",
			"townHallBonus",
			"poorAttackRateThreshold",
			"minimumReplacementValue",
			"maxReplacementTownHallDrop",
			"poorPerformanceMinGain",
			"meaningfulUpgradeMinGain",
			"maxMarginalSwaps",
			"rewardRotationMaxLoss",
		];
		for (let i = 0; i < numericConfigKeys.length; i++) {
			const key = numericConfigKeys[i];
			const value = toFiniteNumberOrNull(configSnapshotRaw[key]);
			if (value != null) next[key] = value;
		}
		configSnapshot = Object.keys(next).length ? next : null;
	}
	const hasPlannerMetadata = !!algorithm || safeNextEditableDayIndex != null || targetMainTags.length > 0 || actionableTargetMainTags.length > 0 || !!plannerSummary || !!configSnapshot;
	const hasContent = !!updatedAt || pairs.length > 0 || benchTags.length > 0 || swapInTags.length > 0 || Object.keys(resultRaw).length > 0 || hasPlannerMetadata;
	if (!hasContent) return null;

	const out = {
		updatedAt: updatedAt,
		benchTags: benchTags,
		swapInTags: swapInTags,
		pairs: pairs,
		result: {
			benchCount: benchTags.length > 0 ? benchTags.length : toNonNegativeInt_(resultRaw.benchCount),
			swapCount: pairs.length > 0 ? pairs.length : toNonNegativeInt_(resultRaw.swapCount),
			rosterPoolSize: toNonNegativeInt_(resultRaw.rosterPoolSize),
			activeSlots: toNonNegativeInt_(resultRaw.activeSlots),
			needsRewardsCount: toNonNegativeInt_(resultRaw.needsRewardsCount),
		},
	};
	if (algorithm) out.algorithm = algorithm;
	if (safeNextEditableDayIndex != null) out.nextEditableDayIndex = safeNextEditableDayIndex;
	if (targetMainTags.length) out.targetMainTags = targetMainTags;
	if (actionableTargetMainTags.length) out.actionableTargetMainTags = actionableTargetMainTags;
	if (plannerSummary) out.plannerSummary = plannerSummary;
	if (configSnapshot) out.configSnapshot = configSnapshot;
	return out;
}

// Normalize roster slots.
function normalizeRosterSlots_(roster) {
	if (!roster || typeof roster !== "object") return;
	if (!Array.isArray(roster.main)) roster.main = [];
	if (!Array.isArray(roster.subs)) roster.subs = [];
	if (!Array.isArray(roster.missing)) roster.missing = [];

	for (let i = 0; i < roster.main.length; i++) {
		if (!roster.main[i] || typeof roster.main[i] !== "object") roster.main[i] = {};
		roster.main[i].slot = i + 1;
	}
	for (let i = 0; i < roster.subs.length; i++) {
		if (!roster.subs[i] || typeof roster.subs[i] !== "object") roster.subs[i] = {};
		roster.subs[i].slot = null;
	}
	for (let i = 0; i < roster.missing.length; i++) {
		if (!roster.missing[i] || typeof roster.missing[i] !== "object") roster.missing[i] = {};
		roster.missing[i].slot = null;
	}
	roster.badges = { main: roster.main.length, subs: roster.subs.length, missing: roster.missing.length };
}

// Deduplicate roster sections by tag.
function dedupeRosterSectionsByTag_(rosterRaw) {
	const roster = rosterRaw && typeof rosterRaw === "object" ? rosterRaw : null;
	if (!roster) return { changed: false, removedCount: 0, removed: [] };
	if (!Array.isArray(roster.main)) roster.main = [];
	if (!Array.isArray(roster.subs)) roster.subs = [];
	if (!Array.isArray(roster.missing)) roster.missing = [];

	const sections = ["main", "subs", "missing"];
	const keptByTag = {};
	const removed = [];

	for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex++) {
		const section = sections[sectionIndex];
		const players = Array.isArray(roster[section]) ? roster[section] : [];
		const nextPlayers = [];
		for (let i = 0; i < players.length; i++) {
			const player = players[i] && typeof players[i] === "object" ? players[i] : {};
			const tag = normalizeTag_(player.tag);
			if (!tag) {
				nextPlayers.push(player);
				continue;
			}
			if (!keptByTag[tag]) {
				keptByTag[tag] = {
					section: section,
					index: nextPlayers.length,
				};
				nextPlayers.push(player);
				continue;
			}
			removed.push({
				tag: tag,
				removedFromSection: section,
				removedFromIndex: i,
				keptInSection: keptByTag[tag].section,
				keptIndex: keptByTag[tag].index,
			});
		}
		roster[section] = nextPlayers;
	}

	normalizeRosterSlots_(roster);
	return {
		changed: removed.length > 0,
		removedCount: removed.length,
		removed: removed,
	};
}

// Summarize roster section dedupe.
function summarizeRosterSectionDedupe_(dedupeRaw, maxItemsRaw) {
	const dedupe = dedupeRaw && typeof dedupeRaw === "object" ? dedupeRaw : {};
	const removed = Array.isArray(dedupe.removed) ? dedupe.removed : [];
	if (!removed.length) return "";
	const maxItems = Math.max(1, toNonNegativeInt_(maxItemsRaw) || 4);
	const parts = [];
	for (let i = 0; i < removed.length && i < maxItems; i++) {
		const item = removed[i] && typeof removed[i] === "object" ? removed[i] : {};
		const tag = normalizeTag_(item.tag) || String(item.tag || "");
		const removedSection = String(item.removedFromSection || "").trim() || "?";
		const keptSection = String(item.keptInSection || "").trim() || "?";
		const removedIndex = toNonNegativeInt_(item.removedFromIndex);
		const keptIndex = toNonNegativeInt_(item.keptIndex);
		parts.push(tag + " " + removedSection + "[" + removedIndex + "] -> " + keptSection + "[" + keptIndex + "]");
	}
	if (removed.length > maxItems) parts.push("+" + (removed.length - maxItems) + " more");
	return parts.join(" ; ");
}

// Clear roster bench suggestions.
function clearRosterBenchSuggestions_(roster) {
	if (!roster || typeof roster !== "object") return;
	if (Object.prototype.hasOwnProperty.call(roster, "benchSuggestions")) {
		delete roster.benchSuggestions;
	}
}

// Normalize preparation roster size.
function normalizePreparationRosterSize_(rawValue, fallbackValue) {
	// Normalize state.
	const normalize = (value) => {
		const n = Number(value);
		if (!isFinite(n)) return 0;
		const floored = Math.floor(n);
		if (floored <= 0) return 0;
		const snapped = Math.floor(floored / CWL_PREPARATION_ROSTER_SIZE_STEP) * CWL_PREPARATION_ROSTER_SIZE_STEP;
		if (snapped <= 0) return 0;
		return Math.max(CWL_PREPARATION_MIN_ROSTER_SIZE, Math.min(CWL_PREPARATION_MAX_ROSTER_SIZE, snapped));
	};
	const primary = normalize(rawValue);
	if (primary) return primary;
	const fallback = normalize(fallbackValue);
	if (fallback) return fallback;
	return CWL_PREPARATION_MIN_ROSTER_SIZE;
}

// Normalize preparation lock state.
function normalizePreparationLockState_(rawValue, rosterPoolTagSetRaw) {
	const raw = rawValue && typeof rawValue === "object" && !Array.isArray(rawValue) ? rawValue : {};
	const rosterPoolTagSet = rosterPoolTagSetRaw && typeof rosterPoolTagSetRaw === "object" ? rosterPoolTagSetRaw : {};
	const out = {};
	const keys = Object.keys(raw);
	for (let i = 0; i < keys.length; i++) {
		const tag = normalizeTag_(keys[i]);
		if (!tag || !rosterPoolTagSet[tag]) continue;
		const state = String(raw[keys[i]] == null ? "" : raw[keys[i]])
			.trim()
			.toLowerCase();
		if (state !== "lockedin" && state !== "lockedout") continue;
		out[tag] = state === "lockedin" ? "lockedIn" : "lockedOut";
	}
	return out;
}

// Normalize explicit CWL preparation roster assignments.
function normalizePreparationAssignedTagSet_(rawValue, rosterPoolTagSetRaw) {
	const raw = rawValue && typeof rawValue === "object" && !Array.isArray(rawValue) ? rawValue : {};
	const rosterPoolTagSet = rosterPoolTagSetRaw && typeof rosterPoolTagSetRaw === "object" ? rosterPoolTagSetRaw : {};
	const out = {};
	const keys = Object.keys(raw);
	for (let i = 0; i < keys.length; i++) {
		const tag = normalizeTag_(keys[i]);
		if (!tag || !rosterPoolTagSet[tag]) continue;
		if (!toBooleanFlag_(raw[keys[i]])) continue;
		out[tag] = true;
	}
	return out;
}

// Normalize explicit CWL preparation roster exclusions.
function normalizePreparationExcludedTagSet_(rawValue) {
	const raw = rawValue && typeof rawValue === "object" && !Array.isArray(rawValue) ? rawValue : {};
	const out = {};
	const keys = Object.keys(raw);
	for (let i = 0; i < keys.length; i++) {
		const tag = normalizeTag_(keys[i]);
		if (!tag || !isValidPlayerTag_(tag)) continue;
		if (!toBooleanFlag_(raw[keys[i]])) continue;
		out[tag] = true;
	}
	return out;
}

// Normalize CWL preparation clan-absence markers.
function normalizePreparationClanAbsentTagSet_(rawValue, rosterPoolTagSetRaw) {
	const raw = rawValue && typeof rawValue === "object" && !Array.isArray(rawValue) ? rawValue : {};
	const rosterPoolTagSet = rosterPoolTagSetRaw && typeof rosterPoolTagSetRaw === "object" ? rosterPoolTagSetRaw : {};
	const out = {};
	const keys = Object.keys(raw);
	for (let i = 0; i < keys.length; i++) {
		const tag = normalizeTag_(keys[i]);
		if (!tag || !rosterPoolTagSet[tag]) continue;
		if (!toBooleanFlag_(raw[keys[i]])) continue;
		out[tag] = true;
	}
	return out;
}

// Sanitize hard CWL preparation eligibility requirements. Zero disables the
// minimum Town Hall gate, while null disables either missed-attack gate.
function sanitizeCwlPreparationRequirements_(rawValue) {
	const raw = rawValue && typeof rawValue === "object" && !Array.isArray(rawValue) ? rawValue : {};
	const minTownHallSource = raw.minTownHall;
	const minTownHallRaw = minTownHallSource == null || (typeof minTownHallSource === "string" && !minTownHallSource.trim())
		? NaN
		: Number(minTownHallSource);
	const minTownHall = isFinite(minTownHallRaw) ? Math.max(0, Math.min(99, Math.floor(minTownHallRaw))) : 0;

	// Sanitize nullable number.
	const sanitizeNullableNumber = function (valueRaw, maxValue, integerOnly) {
		if (valueRaw == null || (typeof valueRaw === "string" && !valueRaw.trim())) return null;
		const value = Number(valueRaw);
		if (!isFinite(value)) return null;
		const normalized = integerOnly ? Math.floor(value) : value;
		return Math.max(0, Math.min(maxValue, normalized));
	};

	return {
		minTownHall: minTownHall,
		maxMissedAttacks: sanitizeNullableNumber(raw.maxMissedAttacks, 999, true),
		maxMissedAttackRate: sanitizeNullableNumber(raw.maxMissedAttackRate, 1, false),
	};
}

// Return whether a ranked player meets every hard roster eligibility limit.
function meetsCwlPreparationRequirements_(playerStatsRaw, requirementsRaw) {
	const stats = playerStatsRaw && typeof playerStatsRaw === "object" ? playerStatsRaw : {};
	const requirements = sanitizeCwlPreparationRequirements_(requirementsRaw);
	const th = toNonNegativeInt_(stats.th);
	const missedAttacks = toNonNegativeInt_(stats.missedAttacks);
	const attackOpportunities = toNonNegativeInt_(stats.attackOpportunities);
	const missedAttackRate = isFinite(Number(stats.missedAttackRate))
		? clampNumber_(Number(stats.missedAttackRate), 0, 1)
		: (attackOpportunities > 0
			? clampNumber_(missedAttacks / attackOpportunities, 0, 1)
			: (missedAttacks > 0 ? 1 : 0));
	if (requirements.minTownHall > 0 && th < requirements.minTownHall) return false;
	if (requirements.maxMissedAttacks != null && missedAttacks > requirements.maxMissedAttacks) return false;
	if (requirements.maxMissedAttackRate != null && missedAttackRate > requirements.maxMissedAttackRate) return false;
	return true;
}

// Sanitize roster CWL preparation.
function sanitizeRosterCwlPreparation_(rawValue, rosterPoolTagSetRaw, trackingModeRaw, optionsRaw) {
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const raw = rawValue && typeof rawValue === "object" && !Array.isArray(rawValue) ? rawValue : null;
	const rosterPoolTagSet = rosterPoolTagSetRaw && typeof rosterPoolTagSetRaw === "object" ? rosterPoolTagSetRaw : {};
	const trackingMode = String(trackingModeRaw == null ? "" : trackingModeRaw).trim() === "regularWar" ? "regularWar" : "cwl";
	const defaultRosterSize = normalizePreparationRosterSize_(options.defaultRosterSize, CWL_PREPARATION_MIN_ROSTER_SIZE);
	const lockStateByTag = normalizePreparationLockState_(raw && raw.lockStateByTag, rosterPoolTagSet);
	const lockTags = Object.keys(lockStateByTag);
	const enabledRaw = raw ? toBooleanFlag_(raw.enabled) : false;
	const enabled = trackingMode === "cwl" ? enabledRaw : false;
	const hasAssignedSource = !!(raw && raw.assignedTagSet && typeof raw.assignedTagSet === "object" && !Array.isArray(raw.assignedTagSet));
	let assignedTagSet = trackingMode === "cwl" ? normalizePreparationAssignedTagSet_(raw && raw.assignedTagSet, rosterPoolTagSet) : {};
	if (trackingMode === "cwl" && enabled && !hasAssignedSource) {
		const poolTags = Object.keys(rosterPoolTagSet);
		for (let i = 0; i < poolTags.length; i++) {
			const tag = normalizeTag_(poolTags[i]);
			if (tag) assignedTagSet[tag] = true;
		}
	}
	const excludedTagSet = trackingMode === "cwl" ? normalizePreparationExcludedTagSet_(raw && raw.excludedTagSet) : {};
	const clanAbsentTagSet =
		trackingMode === "cwl" && enabled ? normalizePreparationClanAbsentTagSet_(raw && raw.clanAbsentTagSet, rosterPoolTagSet) : {};
	const excludedTags = Object.keys(excludedTagSet);
	for (let i = 0; i < excludedTags.length; i++) {
		const tag = normalizeTag_(excludedTags[i]);
		if (!tag) continue;
		delete lockStateByTag[tag];
		delete assignedTagSet[tag];
		delete clanAbsentTagSet[tag];
	}
	const clanAbsentTags = Object.keys(clanAbsentTagSet);
	const reserveTagSet = {};
	const rawReserveTagSet = options.reserveTagSet && typeof options.reserveTagSet === "object" ? options.reserveTagSet : {};
	const rawReserveTags = Object.keys(rawReserveTagSet);
	for (let i = 0; i < rawReserveTags.length; i++) {
		const tag = normalizeTag_(rawReserveTags[i]);
		if (tag && rosterPoolTagSet[tag] && toBooleanFlag_(rawReserveTagSet[rawReserveTags[i]])) reserveTagSet[tag] = true;
	}
	for (let i = 0; i < clanAbsentTags.length; i++) {
		const tag = normalizeTag_(clanAbsentTags[i]);
		if (tag) reserveTagSet[tag] = true;
	}
	const reserveTags = Object.keys(reserveTagSet);
	for (let i = 0; i < reserveTags.length; i++) delete assignedTagSet[reserveTags[i]];
	const assignedTags = Object.keys(assignedTagSet);
	const rosterSize = normalizePreparationRosterSize_(raw && raw.rosterSize, defaultRosterSize);
	const maxSubstituteCount = Math.max(0, CWL_PREPARATION_MAX_ROSTER_SIZE - rosterSize);
	const activePoolCountRaw = Number(options.activePoolCount);
	const activePoolCount = isFinite(activePoolCountRaw)
		? Math.max(0, Math.floor(activePoolCountRaw))
		: Object.keys(rosterPoolTagSet).filter((tag) => !reserveTagSet[normalizeTag_(tag)]).length;
	const fallbackSubstituteCount = Math.max(
		0,
		Math.min(maxSubstituteCount, activePoolCount - rosterSize),
	);
	const substituteCountRaw = Number(raw && raw.substituteCount);
	const substituteCount = isFinite(substituteCountRaw)
		? Math.max(0, Math.min(maxSubstituteCount, Math.floor(substituteCountRaw)))
		: fallbackSubstituteCount;
	const distributionMode = String((raw && raw.distributionMode) || "").trim().toLowerCase() === "fill" ? "fill" : "subs";
	const requirements = sanitizeCwlPreparationRequirements_(raw && raw.requirements);
	const lockedInCount = lockTags.filter((tag) =>
		lockStateByTag[tag] === "lockedIn" && !reserveTagSet[normalizeTag_(tag)]).length;
	if (enabled && lockedInCount > rosterSize && options.enforceLockedInLimit !== false) {
		throw new Error("CWL Preparation Mode invalid: lockedIn count (" + lockedInCount + ") exceeds roster size (" + rosterSize + ").");
	}
	const lastAppliedAt = raw && typeof raw.lastAppliedAt === "string" ? raw.lastAppliedAt.trim() : "";
	const clanAbsentUpdatedAt = raw && typeof raw.clanAbsentUpdatedAt === "string" ? raw.clanAbsentUpdatedAt.trim() : "";
	const hasSource = !!raw;
	const hasMeaningfulContent =
		hasSource || enabled || lockTags.length > 0 || assignedTags.length > 0 || excludedTags.length > 0 || clanAbsentTags.length > 0;
	if (!hasMeaningfulContent) return null;
	const out = {
		enabled: enabled,
		rosterSize: rosterSize,
		distributionMode: distributionMode,
		substituteCount: substituteCount,
		requirements: requirements,
		lockStateByTag: lockStateByTag,
		assignedTagSet: assignedTagSet,
		excludedTagSet: excludedTagSet,
		clanAbsentTagSet: clanAbsentTagSet,
		algorithm: CWL_PREPARATION_ALGORITHM,
	};
	if (lastAppliedAt) out.lastAppliedAt = lastAppliedAt;
	if (enabled && clanAbsentUpdatedAt) out.clanAbsentUpdatedAt = clanAbsentUpdatedAt;
	return out;
}

// Handle collect roster pool players with section.
function collectRosterPoolPlayersWithSection_(rosterRaw) {
	const roster = rosterRaw && typeof rosterRaw === "object" ? rosterRaw : {};
	const main = Array.isArray(roster.main) ? roster.main : [];
	const subs = Array.isArray(roster.subs) ? roster.subs : [];
	const missing = Array.isArray(roster.missing) ? roster.missing : [];
	const sections = [
		{ key: "main", players: main },
		{ key: "subs", players: subs },
		{ key: "missing", players: missing },
	];
	const out = [];
	const seen = {};
	let order = 0;
	for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex++) {
		const section = sections[sectionIndex];
		const players = Array.isArray(section.players) ? section.players : [];
		for (let i = 0; i < players.length; i++) {
			const player = players[i] && typeof players[i] === "object" ? players[i] : {};
			const tag = normalizeTag_(player.tag);
			if (!tag || seen[tag]) continue;
			seen[tag] = true;
			out.push({
				tag: tag,
				player: player,
				sourceSection: section.key,
				sourceIndex: i,
				sourceOrder: order++,
			});
		}
	}
	return out;
}

// Build the lossless CWL reserve set. Missing-section records and players
// marked absent from the connected clan remain stored, but do not participate
// in roster capacity, lock limits, or automatic strength selection.
function buildCwlPreparationReserveTagSet_(rosterRaw, poolEntriesRaw) {
	const roster = rosterRaw && typeof rosterRaw === "object" ? rosterRaw : {};
	const poolEntries = Array.isArray(poolEntriesRaw) ? poolEntriesRaw : collectRosterPoolPlayersWithSection_(roster);
	const out = {};
	for (let i = 0; i < poolEntries.length; i++) {
		const entry = poolEntries[i] && typeof poolEntries[i] === "object" ? poolEntries[i] : {};
		const tag = normalizeTag_(entry.tag);
		if (tag && entry.sourceSection === "missing") out[tag] = true;
	}
	const prep = roster.cwlPreparation && typeof roster.cwlPreparation === "object" ? roster.cwlPreparation : {};
	const clanAbsentTagSet = prep.clanAbsentTagSet && typeof prep.clanAbsentTagSet === "object" ? prep.clanAbsentTagSet : {};
	const absentTags = Object.keys(clanAbsentTagSet);
	for (let i = 0; i < absentTags.length; i++) {
		const tag = normalizeTag_(absentTags[i]);
		if (tag && toBooleanFlag_(clanAbsentTagSet[absentTags[i]])) out[tag] = true;
	}
	return out;
}

// Get roster CWL preparation.
function getRosterCwlPreparation_(rosterRaw) {
	const roster = rosterRaw && typeof rosterRaw === "object" ? rosterRaw : {};
	const trackingMode = getRosterTrackingMode_(roster);
	const poolEntries = collectRosterPoolPlayersWithSection_(roster);
	const rosterPoolTagSet = {};
	for (let i = 0; i < poolEntries.length; i++) rosterPoolTagSet[poolEntries[i].tag] = true;
	const reserveTagSet = buildCwlPreparationReserveTagSet_(roster, poolEntries);
	const activePoolCount = poolEntries.filter((entry) => !reserveTagSet[normalizeTag_(entry && entry.tag)]).length;
	const fallbackRosterSize = normalizePreparationRosterSize_(
		Array.isArray(roster.main) ? roster.main.length : 0,
		CWL_PREPARATION_MIN_ROSTER_SIZE,
	);
	const sanitized =
		sanitizeRosterCwlPreparation_(roster.cwlPreparation, rosterPoolTagSet, trackingMode, {
			defaultRosterSize: fallbackRosterSize,
			// Reading persisted prep state must remain lossless when a previously
			// missing Locked-In player returns to an already-full roster. Explicit
			// edits and the global builder still enforce a realizable assignment.
			enforceLockedInLimit: false,
			reserveTagSet: reserveTagSet,
			activePoolCount: activePoolCount,
		}) || {
			enabled: false,
			rosterSize: fallbackRosterSize,
			distributionMode: "subs",
			substituteCount: Math.max(0, Math.min(CWL_PREPARATION_MAX_ROSTER_SIZE - fallbackRosterSize, activePoolCount - fallbackRosterSize)),
			requirements: sanitizeCwlPreparationRequirements_(null),
			lockStateByTag: {},
			assignedTagSet: {},
			excludedTagSet: {},
			clanAbsentTagSet: {},
			algorithm: CWL_PREPARATION_ALGORITHM,
		};
	if (!sanitized.lockStateByTag || typeof sanitized.lockStateByTag !== "object") sanitized.lockStateByTag = {};
	if (!sanitized.assignedTagSet || typeof sanitized.assignedTagSet !== "object") sanitized.assignedTagSet = {};
	if (!sanitized.excludedTagSet || typeof sanitized.excludedTagSet !== "object") sanitized.excludedTagSet = {};
	if (!sanitized.clanAbsentTagSet || typeof sanitized.clanAbsentTagSet !== "object") sanitized.clanAbsentTagSet = {};
	sanitized.requirements = sanitizeCwlPreparationRequirements_(sanitized.requirements);
	if (sanitized.distributionMode !== "fill") sanitized.distributionMode = "subs";
	if (!isFinite(Number(sanitized.substituteCount))) sanitized.substituteCount = 0;
	if (!sanitized.algorithm) sanitized.algorithm = CWL_PREPARATION_ALGORITHM;
	return sanitized;
}

// Return whether CWL preparation active.
function isCwlPreparationActive_(rosterRaw) {
	const roster = rosterRaw && typeof rosterRaw === "object" ? rosterRaw : {};
	if (getRosterTrackingMode_(roster) !== "cwl") return false;
	const prep = getRosterCwlPreparation_(roster);
	return !!(prep && prep.enabled);
}

// Reconcile compatibility assignment metadata with the visible prep roster plan.
function reconcileCwlPreparationAssignments_(rosterRaw) {
	const roster = rosterRaw && typeof rosterRaw === "object" ? rosterRaw : null;
	if (!roster || getRosterTrackingMode_(roster) !== "cwl") return null;
	const prep = getRosterCwlPreparation_(roster);
	if (!prep || !prep.enabled) return null;
	if (!prep.excludedTagSet || typeof prep.excludedTagSet !== "object") prep.excludedTagSet = {};

	const assignedTagSet = {};
	const poolEntries = collectRosterPoolPlayersWithSection_(roster);
	const reserveTagSet = buildCwlPreparationReserveTagSet_(roster, poolEntries);
	for (let i = 0; i < poolEntries.length; i++) {
		const tag = normalizeTag_(poolEntries[i] && poolEntries[i].tag);
		if (!tag || reserveTagSet[tag]) continue;
		assignedTagSet[tag] = true;
		delete prep.excludedTagSet[tag];
	}
	prep.assignedTagSet = assignedTagSet;
	roster.cwlPreparation = prep;

	const lockStateByTag = prep.lockStateByTag && typeof prep.lockStateByTag === "object" ? prep.lockStateByTag : {};
	const lockTags = Object.keys(lockStateByTag).filter((tag) => !reserveTagSet[normalizeTag_(tag)]);
	const filledMainCount = Array.isArray(roster.main) ? roster.main.length : 0;
	const lockedInCount = lockTags.filter((tag) => lockStateByTag[tag] === "lockedIn").length;
	return {
		enabled: true,
		rosterSize: prep.rosterSize,
		filledMainCount: filledMainCount,
		underfilled: filledMainCount < prep.rosterSize,
		lockedInCount: lockedInCount,
		lockedOutCount: lockTags.filter((tag) => lockStateByTag[tag] === "lockedOut").length,
		autoSelectedCount: Math.max(0, filledMainCount - lockedInCount),
		changed: false,
		cwlPreparationBlocked: false,
	};
}

// Score the initial CWL preparation roster.
function computeCwlPreparationStrengthScore_(playerStats, planningContext, config) {
	const stats = playerStats && typeof playerStats === "object" ? playerStats : {};
	const ctx = planningContext && typeof planningContext === "object" ? planningContext : {};
	const weights = config && typeof config === "object" ? config : {};
	const th = toNonNegativeInt_(stats.th);
	const countedAttacks = toNonNegativeInt_(stats.countedAttacks);
	const resolvedWarDays = toNonNegativeInt_(stats.resolvedWarDays);
	const attackOpportunities = toNonNegativeInt_(stats.attackOpportunities) || resolvedWarDays;
	const thMin = toNonNegativeInt_(ctx.thMin);
	const thMax = toNonNegativeInt_(ctx.thMax);
	const normTH = thMax > thMin ? clampNumber_((th - thMin) / (thMax - thMin), 0, 1) : 0.5;

	const starsPerfPrior = normalizeUnitMetric_(weights.starsPerfPriorMean, 0.5);
	const destructionPrior = normalizeUnitMetric_(weights.destructionPerfPriorMean, 0.5);
	const perfPriorWeight = Math.max(0, Number(weights.perfPriorWeight) || 0);
	const starsPerfRaw = normalizeUnitMetric_(stats.starsPerf, starsPerfPrior);
	const destructionPerfRaw = normalizeUnitMetric_(stats.destructionPerf, destructionPrior);
	const shrinkedStarsPerf = normalizeUnitMetric_(shrinkToward_(starsPerfRaw, starsPerfPrior, countedAttacks, perfPriorWeight), starsPerfPrior);
	const shrinkedDestructionPerf = normalizeUnitMetric_(shrinkToward_(destructionPerfRaw, destructionPrior, countedAttacks, perfPriorWeight), destructionPrior);

	const threeStarRateRaw = clampNumber_(toNonNegativeInt_(stats.threeStarCount) / Math.max(1, countedAttacks), 0, 1);
	const threeStarRateMean = normalizeUnitMetric_(ctx.poolThreeStarRateMean, 0.33);
	const shrinkedThreeStarRate = normalizeUnitMetric_(shrinkToward_(threeStarRateRaw, threeStarRateMean, countedAttacks, Math.max(0, Number(weights.threeStarRatePriorWeight) || 0)), threeStarRateMean);

	const hitUpShare = clampNumber_(toNonNegativeInt_(stats.hitUpCount) / Math.max(1, countedAttacks), 0, 1);
	const hitEvenShare = clampNumber_(toNonNegativeInt_(stats.sameThHitCount) / Math.max(1, countedAttacks), 0, 1);
	const hitUpAbility = clampNumber_(0.65 * shrinkedStarsPerf + 0.35 * hitUpShare, 0, 1);
	const hitEvenAbility = clampNumber_(0.65 * shrinkedStarsPerf + 0.35 * hitEvenShare, 0, 1);

	const missRateRaw = clampNumber_(toNonNegativeInt_(stats.missedAttacks) / Math.max(1, attackOpportunities), 0, 1);
	const poolMissRateMean = normalizeUnitMetric_(ctx.poolMissRateMean, 0.1);
	const reliabilityPenalty = normalizeUnitMetric_(shrinkToward_(missRateRaw, poolMissRateMean, attackOpportunities, Math.max(0, Number(weights.reliabilityPriorWeight) || 0)), poolMissRateMean);

	const baseScore = (Number(weights.weightTH) || 0) * normTH + (Number(weights.weightStarsPerf) || 0) * shrinkedStarsPerf + (Number(weights.weightDestructionPerf) || 0) * shrinkedDestructionPerf + (Number(weights.weightThreeStarRate) || 0) * shrinkedThreeStarRate + (Number(weights.weightHitUpAbility) || 0) * hitUpAbility + (Number(weights.weightHitEvenAbility) || 0) * hitEvenAbility;
	const reliability = clampNumber_(1 - reliabilityPenalty, 0, 1);
	const reliabilityExponent = Math.max(0.1, Number(weights.preparationReliabilityExponent) || 1);
	const score = baseScore * Math.pow(reliability, reliabilityExponent);

	return {
		score: score,
		baseScore: baseScore,
		normTH: normTH,
		shrinkedStarsPerf: shrinkedStarsPerf,
		shrinkedDestructionPerf: shrinkedDestructionPerf,
		shrinkedThreeStarRate: shrinkedThreeStarRate,
		hitUpAbility: hitUpAbility,
		hitEvenAbility: hitEvenAbility,
		reliability: reliability,
		reliabilityPenalty: reliabilityPenalty,
	};
}

// Build CWL preparation ranking.
function buildCwlPreparationRanking_(rosterRaw, optionsRaw) {
	const roster = rosterRaw && typeof rosterRaw === "object" ? rosterRaw : {};
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const poolEntries = Array.isArray(options.poolEntries) ? options.poolEntries : collectRosterPoolPlayersWithSection_(roster);
	const cwlStatsByTag = roster && roster.cwlStats && roster.cwlStats.byTag && typeof roster.cwlStats.byTag === "object" ? roster.cwlStats.byTag : {};
	const warPerformance = roster && roster.warPerformance && typeof roster.warPerformance === "object" ? roster.warPerformance : {};
	const warPerformanceByTag = warPerformance.byTag && typeof warPerformance.byTag === "object" ? warPerformance.byTag : {};
	const config = options.config && typeof options.config === "object" ? options.config : CWL_PREPARATION_SCORING_CONFIG;
	const ranked = [];
	let thMin = Number.MAX_SAFE_INTEGER;
	let thMax = 0;
	let sumThreeStarRate = 0;
	let sumMissRate = 0;
	let meanCount = 0;
	for (let i = 0; i < poolEntries.length; i++) {
		const entry = poolEntries[i] && typeof poolEntries[i] === "object" ? poolEntries[i] : {};
		const player = entry.player && typeof entry.player === "object" ? entry.player : {};
		const tag = normalizeTag_(entry.tag || player.tag);
		if (!tag) continue;
		const metrics = deriveCwlMetrics_(cwlStatsByTag[tag]);
		const performanceEntry = warPerformanceByTag[tag] && typeof warPerformanceByTag[tag] === "object" ? warPerformanceByTag[tag] : {};
		const overallPerformance = performanceEntry.overall && typeof performanceEntry.overall === "object" ? performanceEntry.overall : {};
		const historicalOpportunities = toNonNegativeInt_(overallPerformance.possibleAttacks);
		const attackOpportunities = historicalOpportunities > 0 ? historicalOpportunities : toNonNegativeInt_(metrics.resolvedWarDays);
		const missedAttacks = historicalOpportunities > 0 ? toNonNegativeInt_(overallPerformance.attacksMissed) : toNonNegativeInt_(metrics.missedAttacks);
		const th = toNonNegativeInt_(player.th);
		const playerStats = {
			tag: tag,
			th: th,
			countedAttacks: metrics.countedAttacks,
			resolvedWarDays: metrics.resolvedWarDays,
			starsPerf: metrics.starsPerf,
			destructionPerf: metrics.destructionPerf,
			threeStarCount: metrics.threeStarCount,
			hitUpCount: metrics.hitUpCount,
			sameThHitCount: metrics.sameThHitCount,
			missedAttacks: missedAttacks,
			attackOpportunities: attackOpportunities,
			missedAttackRate: attackOpportunities > 0
				? clampNumber_(missedAttacks / attackOpportunities, 0, 1)
				: (missedAttacks > 0 ? 1 : 0),
		};
		ranked.push({
			tag: tag,
			player: player,
			th: th,
			sourceSection: entry.sourceSection || "subs",
			sourceOrder: toNonNegativeInt_(entry.sourceOrder),
			playerStats: playerStats,
			strengthScore: Number.NEGATIVE_INFINITY,
			strengthComponents: null,
		});
		thMin = Math.min(thMin, th);
		thMax = Math.max(thMax, th);
		sumThreeStarRate += toNonNegativeInt_(metrics.threeStarCount) / Math.max(1, toNonNegativeInt_(metrics.countedAttacks));
		sumMissRate += missedAttacks / Math.max(1, attackOpportunities);
		meanCount++;
	}
	if (!ranked.length) {
		return {
			ranked: [],
			byTag: {},
		};
	}
	if (thMin === Number.MAX_SAFE_INTEGER) thMin = 0;
	const planningContext = {
		thMin: thMin,
		thMax: thMax,
		poolThreeStarRateMean: meanCount > 0 ? sumThreeStarRate / meanCount : 0.33,
		poolMissRateMean: meanCount > 0 ? sumMissRate / meanCount : 0.1,
	};
	const sectionPriority = { main: 0, subs: 1, missing: 2 };
	for (let i = 0; i < ranked.length; i++) {
		const strength = computeCwlPreparationStrengthScore_(ranked[i].playerStats, planningContext, config);
		const score = strength && isFinite(Number(strength.score)) ? Number(strength.score) : Number.NEGATIVE_INFINITY;
		ranked[i].strengthScore = score;
		ranked[i].strengthComponents = strength && typeof strength === "object" ? strength : null;
	}
	ranked.sort((left, right) => {
		const leftScore = isFinite(Number(left && left.strengthScore)) ? Number(left.strengthScore) : Number.NEGATIVE_INFINITY;
		const rightScore = isFinite(Number(right && right.strengthScore)) ? Number(right.strengthScore) : Number.NEGATIVE_INFINITY;
		if (leftScore !== rightScore) return rightScore - leftScore;
		const leftTh = toNonNegativeInt_(left && left.th);
		const rightTh = toNonNegativeInt_(right && right.th);
		if (leftTh !== rightTh) return rightTh - leftTh;
		const leftPriority = Object.prototype.hasOwnProperty.call(sectionPriority, left && left.sourceSection) ? sectionPriority[left.sourceSection] : 9;
		const rightPriority = Object.prototype.hasOwnProperty.call(sectionPriority, right && right.sourceSection) ? sectionPriority[right.sourceSection] : 9;
		if (leftPriority !== rightPriority) return leftPriority - rightPriority;
		const leftOrder = toNonNegativeInt_(left && left.sourceOrder);
		const rightOrder = toNonNegativeInt_(right && right.sourceOrder);
		if (leftOrder !== rightOrder) return leftOrder - rightOrder;
		return compareTagsAsc_(left && left.tag, right && right.tag);
	});
	const byTag = {};
	for (let i = 0; i < ranked.length; i++) byTag[ranked[i].tag] = ranked[i];
	return {
		ranked: ranked,
		byTag: byTag,
	};
}

// Apply CWL preparation rebalance.
function applyCwlPreparationRebalance_(rosterRaw, optionsRaw) {
	const roster = rosterRaw && typeof rosterRaw === "object" ? rosterRaw : null;
	if (!roster) throw new Error("Roster is required.");
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const trackingMode = getRosterTrackingMode_(roster);
	if (!Array.isArray(roster.main)) roster.main = [];
	if (!Array.isArray(roster.subs)) roster.subs = [];
	if (!Array.isArray(roster.missing)) roster.missing = [];

	const poolEntries = collectRosterPoolPlayersWithSection_(roster);
	const rosterPoolTagSet = {};
	for (let i = 0; i < poolEntries.length; i++) rosterPoolTagSet[poolEntries[i].tag] = true;
	const reserveTagSet = buildCwlPreparationReserveTagSet_(roster, poolEntries);
	const activePoolCount = poolEntries.filter((entry) => !reserveTagSet[normalizeTag_(entry && entry.tag)]).length;
	const fallbackRosterSize = normalizePreparationRosterSize_(
		Array.isArray(roster.main) ? roster.main.length : 0,
		CWL_PREPARATION_MIN_ROSTER_SIZE,
	);
	const prep =
		sanitizeRosterCwlPreparation_(roster.cwlPreparation, rosterPoolTagSet, trackingMode, {
			defaultRosterSize: fallbackRosterSize,
			enforceLockedInLimit: options.enforceLockedInLimit !== false,
			reserveTagSet: reserveTagSet,
			activePoolCount: activePoolCount,
		}) || {
			enabled: false,
			rosterSize: fallbackRosterSize,
			distributionMode: "subs",
			substituteCount: Math.max(0, Math.min(CWL_PREPARATION_MAX_ROSTER_SIZE - fallbackRosterSize, activePoolCount - fallbackRosterSize)),
			requirements: sanitizeCwlPreparationRequirements_(null),
			lockStateByTag: {},
			assignedTagSet: {},
			excludedTagSet: {},
			clanAbsentTagSet: {},
			algorithm: CWL_PREPARATION_ALGORITHM,
		};
	if (!prep.lockStateByTag || typeof prep.lockStateByTag !== "object") prep.lockStateByTag = {};
	if (!prep.assignedTagSet || typeof prep.assignedTagSet !== "object") prep.assignedTagSet = {};
	if (!prep.excludedTagSet || typeof prep.excludedTagSet !== "object") prep.excludedTagSet = {};
	if (!prep.clanAbsentTagSet || typeof prep.clanAbsentTagSet !== "object") prep.clanAbsentTagSet = {};
	prep.requirements = sanitizeCwlPreparationRequirements_(prep.requirements);
	prep.algorithm = CWL_PREPARATION_ALGORITHM;

	const lockStateByTag = prep.lockStateByTag;
	const lockTags = Object.keys(lockStateByTag);
	let lockedInCount = 0;
	let lockedOutCount = 0;
	for (let i = 0; i < lockTags.length; i++) {
		if (reserveTagSet[normalizeTag_(lockTags[i])]) continue;
		if (lockStateByTag[lockTags[i]] === "lockedIn") lockedInCount++;
		else if (lockStateByTag[lockTags[i]] === "lockedOut") lockedOutCount++;
	}

	const beforeMainTags = roster.main.map((player) => normalizeTag_(player && player.tag)).filter((tag) => tag);
	const beforeSubsTags = roster.subs.map((player) => normalizeTag_(player && player.tag)).filter((tag) => tag);
	const beforeMissingTags = roster.missing.map((player) => normalizeTag_(player && player.tag)).filter((tag) => tag);

	if (trackingMode !== "cwl" || !prep.enabled) {
		prep.enabled = false;
		prep.assignedTagSet = {};
		prep.excludedTagSet = {};
		prep.clanAbsentTagSet = {};
		delete prep.clanAbsentUpdatedAt;
		roster.cwlPreparation = prep;
		return {
			enabled: false,
			rosterSize: prep.rosterSize,
			filledMainCount: beforeMainTags.length,
			underfilled: false,
			lockedInCount: lockedInCount,
			lockedOutCount: lockedOutCount,
			autoSelectedCount: Math.max(0, beforeMainTags.length - lockedInCount),
			changed: false,
			cwlPreparationBlocked: false,
		};
	}

	if (lockedInCount > prep.rosterSize) {
		throw new Error("CWL Preparation Mode invalid: lockedIn count (" + lockedInCount + ") exceeds roster size (" + prep.rosterSize + ").");
	}

	const excludedTagSet = prep.excludedTagSet && typeof prep.excludedTagSet === "object" ? prep.excludedTagSet : {};
	const availablePoolEntries = [];
	const reservePoolEntries = [];
	for (let i = 0; i < poolEntries.length; i++) {
		const tag = normalizeTag_(poolEntries[i] && poolEntries[i].tag);
		if (tag && reserveTagSet[tag]) {
			reservePoolEntries.push(poolEntries[i]);
			continue;
		}
		if (!tag || excludedTagSet[tag]) continue;
		availablePoolEntries.push(poolEntries[i]);
	}
	const ranking = buildCwlPreparationRanking_(roster, { poolEntries: availablePoolEntries });
	const ranked = Array.isArray(ranking.ranked) ? ranking.ranked : [];
	const rankedByTag = ranking.byTag && typeof ranking.byTag === "object" ? ranking.byTag : {};
	const lockedInEntries = [];
	const selectedSet = {};
	for (let i = 0; i < lockTags.length; i++) {
		const tag = lockTags[i];
		if (lockStateByTag[tag] !== "lockedIn") continue;
		const entry = rankedByTag[tag];
		if (!entry || !entry.player) continue;
		if (!meetsCwlPreparationRequirements_(entry.playerStats, prep.requirements)) continue;
		lockedInEntries.push(entry);
		selectedSet[tag] = true;
	}
	lockedInEntries.sort((left, right) => {
		const leftScore = isFinite(Number(left && left.strengthScore)) ? Number(left.strengthScore) : Number.NEGATIVE_INFINITY;
		const rightScore = isFinite(Number(right && right.strengthScore)) ? Number(right.strengthScore) : Number.NEGATIVE_INFINITY;
		if (leftScore !== rightScore) return rightScore - leftScore;
		const leftTh = toNonNegativeInt_(left && left.th);
		const rightTh = toNonNegativeInt_(right && right.th);
		if (leftTh !== rightTh) return rightTh - leftTh;
		return compareTagsAsc_(left && left.tag, right && right.tag);
	});
	const nextMain = [];
	for (let i = 0; i < lockedInEntries.length; i++) nextMain.push(lockedInEntries[i].player);

	let remainingSlots = Math.max(0, prep.rosterSize - nextMain.length);
	for (let i = 0; i < ranked.length && remainingSlots > 0; i++) {
		const entry = ranked[i];
		const tag = entry && entry.tag ? entry.tag : "";
		if (!tag || selectedSet[tag]) continue;
		if (lockStateByTag[tag] === "lockedOut") continue;
		if (!meetsCwlPreparationRequirements_(entry && entry.playerStats, prep.requirements)) continue;
		nextMain.push(entry.player);
		selectedSet[tag] = true;
		remainingSlots--;
	}
	const nextSubs = [];
	for (let i = 0; i < ranked.length; i++) {
		const entry = ranked[i];
		const tag = entry && entry.tag ? entry.tag : "";
		if (!tag || selectedSet[tag]) continue;
		nextSubs.push(entry.player);
	}

	roster.main = nextMain;
	roster.subs = nextSubs;
	roster.missing = reservePoolEntries
		.map((entry) => entry && entry.player)
		.filter((player) => player && typeof player === "object");
	normalizeRosterSlots_(roster);
	const dedupeResult = dedupeRosterSectionsByTag_(roster);
	if (dedupeResult.changed) {
		Logger.log(
			"applyCwlPreparationRebalance_ deduped roster '%s': removed %s duplicate(s). %s",
			String((roster && roster.id) || "").trim() || "unknown",
			dedupeResult.removedCount,
			summarizeRosterSectionDedupe_(dedupeResult, 6),
		);
	}

	const afterMainTags = roster.main.map((player) => normalizeTag_(player && player.tag)).filter((tag) => tag);
	const afterSubsTags = roster.subs.map((player) => normalizeTag_(player && player.tag)).filter((tag) => tag);
	const afterMissingTags = roster.missing.map((player) => normalizeTag_(player && player.tag)).filter((tag) => tag);
	const nextAssignedTagSet = {};
	const assignedPlayers = roster.main.concat(roster.subs);
	for (let i = 0; i < assignedPlayers.length; i++) {
		const tag = normalizeTag_(assignedPlayers[i] && assignedPlayers[i].tag);
		if (tag) nextAssignedTagSet[tag] = true;
	}
	prep.assignedTagSet = nextAssignedTagSet;
	const compositionChanged =
		beforeMainTags.join("|") !== afterMainTags.join("|") ||
		beforeSubsTags.join("|") !== afterSubsTags.join("|") ||
		beforeMissingTags.join("|") !== afterMissingTags.join("|") ||
		!!dedupeResult.changed;
	if (compositionChanged) {
		clearRosterBenchSuggestions_(roster);
	}

	if (options.recordAppliedAt !== false) {
		prep.lastAppliedAt = new Date().toISOString();
	}
	roster.cwlPreparation = prep;
	return {
		enabled: true,
		rosterSize: prep.rosterSize,
		filledMainCount: afterMainTags.length,
		underfilled: afterMainTags.length < prep.rosterSize,
		lockedInCount: lockedInCount,
		lockedOutCount: lockedOutCount,
		autoSelectedCount: Math.max(0, afterMainTags.length - lockedInCount),
		changed: compositionChanged,
		cwlPreparationBlocked: false,
	};
}

// Find roster by ID.
function findRosterById_(rosterData, rosterIdRaw) {
	const rosterDataSafe = validateRosterData_(rosterData);
	const rosterId = String(rosterIdRaw == null ? "" : rosterIdRaw).trim();
	if (!rosterId) throw new Error("Roster ID is required.");

	const rosters = Array.isArray(rosterDataSafe.rosters) ? rosterDataSafe.rosters : [];
	const roster = rosters.find((r) => String((r && r.id) || "").trim() === rosterId);
	if (!roster) throw new Error("Roster not found: " + rosterId);

	return { rosterData: rosterDataSafe, roster: roster, rosterId: rosterId };
}
