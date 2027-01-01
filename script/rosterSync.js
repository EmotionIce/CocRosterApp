// Live roster sync and roster mutation orchestration helpers.

// Find roster for clan sync.
function findRosterForClanSync_(rosterData, rosterIdRaw, optionsRaw) {
	const ctx = findRosterByIdForRefreshStep_(rosterData, rosterIdRaw, optionsRaw);
	const roster = ctx.roster;
	const connectedClanTag = normalizeTag_(roster.connectedClanTag);
	if (!connectedClanTag) {
		throw new Error("Connected clan tag is missing for roster '" + ctx.rosterId + "'.");
	}
	if (!isValidClanTag_(connectedClanTag)) {
		throw new Error("Connected clan tag is invalid for roster '" + ctx.rosterId + "': " + connectedClanTag + ".");
	}
	roster.connectedClanTag = connectedClanTag;
	ctx.trackingMode = getRosterTrackingMode_(roster);
	ctx.clanTag = connectedClanTag;
	return ctx;
}

// Resolve roster pool source.
function resolveRosterPoolSource_(clanTagRaw, rosterIdRaw, ownershipSnapshotRaw) {
	const clanTag = normalizeTag_(clanTagRaw);
	const rosterId = String(rosterIdRaw == null ? "" : rosterIdRaw).trim();
	const snapshot = ownershipSnapshotRaw && typeof ownershipSnapshotRaw === "object" ? ownershipSnapshotRaw : null;
	if (snapshot && clanTag) {
		const poolSyncErrorByTag = snapshot.poolSyncErrorByTag && typeof snapshot.poolSyncErrorByTag === "object" ? snapshot.poolSyncErrorByTag : {};
		const clanError = poolSyncErrorByTag[clanTag] && typeof poolSyncErrorByTag[clanTag] === "object" ? poolSyncErrorByTag[clanTag] : null;
		if (clanError) {
			const step = String(clanError.step == null ? "" : clanError.step).trim() || "build shared ownership snapshot";
			const message = String(clanError.message == null ? "" : clanError.message).trim() || "unknown error";
			throw new Error("Unable to build shared roster ownership snapshot for clan " + clanTag + " (" + step + "): " + message);
		}
	}
	if (snapshot && rosterId) {
		const membersByRosterId = snapshot.membersByRosterId && typeof snapshot.membersByRosterId === "object" ? snapshot.membersByRosterId : {};
		if (Array.isArray(membersByRosterId[rosterId])) {
			return { sourceUsed: "members", members: membersByRosterId[rosterId] };
		}
	}
	if (snapshot && snapshot.autoRefreshSnapshotMode === true) {
		throw buildAutoRefreshSnapshotMissError_("members", clanTag || rosterId || "unknown", "resolveRosterPoolSource");
	}
	return { sourceUsed: "members", members: fetchClanMembers_(clanTag) };
}

// Build roster player seed by tag.
function buildRosterPlayerSeedByTag_(rosterData) {
	const rosters = rosterData && Array.isArray(rosterData.rosters) ? rosterData.rosters : [];
	const out = {};

	for (let i = 0; i < rosters.length; i++) {
		const roster = rosters[i] && typeof rosters[i] === "object" ? rosters[i] : {};
		const players = []
			.concat(Array.isArray(roster.main) ? roster.main : [])
			.concat(Array.isArray(roster.subs) ? roster.subs : [])
			.concat(Array.isArray(roster.missing) ? roster.missing : []);
		for (let j = 0; j < players.length; j++) {
			const player = players[j] && typeof players[j] === "object" ? players[j] : {};
			const tag = normalizeTag_(player.tag);
			if (!tag || out[tag]) continue;
			out[tag] = player;
		}
	}

	return out;
}

// Build CWL preparation assignment owner map from active planned roster sections.
// Archived missing-reserve players do not hold ownership so whichever connected
// clan they are live in can claim them back automatically.
function buildCwlPreparationAssignedRosterIdByTag_(rosterData) {
	const rosters = rosterData && Array.isArray(rosterData.rosters) ? rosterData.rosters : [];
	const out = {};
	for (let i = 0; i < rosters.length; i++) {
		const roster = rosters[i] && typeof rosters[i] === "object" ? rosters[i] : {};
		const rosterId = String(roster.id || "").trim();
		if (!rosterId || getRosterTrackingMode_(roster) !== "cwl" || !isCwlPreparationActive_(roster)) continue;
		const usablePlayers = collectRosterUsablePlayers_(roster);
		for (let j = 0; j < usablePlayers.length; j++) {
			const tag = normalizeTag_(usablePlayers[j] && usablePlayers[j].tag);
			if (!tag || out[tag]) continue;
			out[tag] = rosterId;
		}
	}
	return out;
}

// Build explicit CWL preparation exclusion owner map.
function buildCwlPreparationExcludedRosterIdByTag_(rosterData) {
	const rosters = rosterData && Array.isArray(rosterData.rosters) ? rosterData.rosters : [];
	const out = {};
	for (let i = 0; i < rosters.length; i++) {
		const roster = rosters[i] && typeof rosters[i] === "object" ? rosters[i] : {};
		const rosterId = String(roster.id || "").trim();
		if (!rosterId || getRosterTrackingMode_(roster) !== "cwl" || !isCwlPreparationActive_(roster)) continue;
		const prep = getRosterCwlPreparation_(roster);
		const excludedTagSet = prep && prep.excludedTagSet && typeof prep.excludedTagSet === "object" ? prep.excludedTagSet : {};
		const excludedTags = Object.keys(excludedTagSet);
		for (let j = 0; j < excludedTags.length; j++) {
			const tag = normalizeTag_(excludedTags[j]);
			if (!tag || out[tag]) continue;
			out[tag] = rosterId;
		}
	}
	return out;
}

// Keep newly refreshed CWL preparation joins as subs until an admin changes them.
function lockNewCwlPreparationJoinersAsSubs_(rosterRaw, addedTagsRaw) {
	const roster = rosterRaw && typeof rosterRaw === "object" ? rosterRaw : null;
	const addedTags = Array.isArray(addedTagsRaw) ? addedTagsRaw : [];
	if (!roster || !addedTags.length || getRosterTrackingMode_(roster) !== "cwl" || !isCwlPreparationActive_(roster)) return 0;

	const prep = getRosterCwlPreparation_(roster);
	if (!prep || !prep.enabled) return 0;
	if (!prep.lockStateByTag || typeof prep.lockStateByTag !== "object") prep.lockStateByTag = {};
	const rosterPoolTagSet = buildRosterPoolTagSet_(roster);
	let changed = 0;
	for (let i = 0; i < addedTags.length; i++) {
		const tag = normalizeTag_(addedTags[i]);
		if (!tag || !rosterPoolTagSet[tag]) continue;
		if (prep.lockStateByTag[tag] === "lockedIn" || prep.lockStateByTag[tag] === "lockedOut") continue;
		prep.lockStateByTag[tag] = "lockedOut";
		changed++;
	}
	if (changed > 0) roster.cwlPreparation = prep;
	return changed;
}

// Return active CWL preparation exclusions for a roster.
function getActiveCwlPreparationExcludedTagSet_(rosterRaw) {
	const roster = rosterRaw && typeof rosterRaw === "object" ? rosterRaw : null;
	if (!roster || getRosterTrackingMode_(roster) !== "cwl" || !isCwlPreparationActive_(roster)) return {};
	const prep = getRosterCwlPreparation_(roster);
	return prep && prep.excludedTagSet && typeof prep.excludedTagSet === "object" ? prep.excludedTagSet : {};
}

// Build the set of players observed live in any connected clan.
function buildLiveConnectedClanTagSet_(sourceByTagRaw, ownershipSnapshotRaw) {
	const out = {};
	const sourceByTag = sourceByTagRaw && typeof sourceByTagRaw === "object" ? sourceByTagRaw : {};
	const sourceTags = Object.keys(sourceByTag);
	for (let i = 0; i < sourceTags.length; i++) {
		const tag = normalizeTag_(sourceTags[i]);
		if (tag) out[tag] = true;
	}
	const snapshot = ownershipSnapshotRaw && typeof ownershipSnapshotRaw === "object" ? ownershipSnapshotRaw : {};
	const liveOwnerRosterIdByTag = snapshot.liveOwnerRosterIdByTag && typeof snapshot.liveOwnerRosterIdByTag === "object"
		? snapshot.liveOwnerRosterIdByTag
		: {};
	const liveOwnerTags = Object.keys(liveOwnerRosterIdByTag);
	for (let i = 0; i < liveOwnerTags.length; i++) {
		const tag = normalizeTag_(liveOwnerTags[i]);
		const owner = String(liveOwnerRosterIdByTag[liveOwnerTags[i]] || "").trim();
		if (tag && owner) out[tag] = true;
	}
	const liveMemberByTag = snapshot.liveMemberByTag && typeof snapshot.liveMemberByTag === "object"
		? snapshot.liveMemberByTag
		: {};
	const liveMemberTags = Object.keys(liveMemberByTag);
	for (let i = 0; i < liveMemberTags.length; i++) {
		const tag = normalizeTag_(liveMemberTags[i]);
		if (tag) out[tag] = true;
	}
	return out;
}

// Return whether another connected clan's membership snapshot failed during this run.
function hasIncompleteOtherConnectedClanRead_(rosterRaw, ownershipSnapshotRaw) {
	const ownClanTag = normalizeTag_(rosterRaw && rosterRaw.connectedClanTag);
	const snapshot = ownershipSnapshotRaw && typeof ownershipSnapshotRaw === "object" ? ownershipSnapshotRaw : {};
	const errorMaps = [
		snapshot.poolSyncErrorByTag && typeof snapshot.poolSyncErrorByTag === "object" ? snapshot.poolSyncErrorByTag : {},
		snapshot.liveOwnershipErrorByClanTag && typeof snapshot.liveOwnershipErrorByClanTag === "object"
			? snapshot.liveOwnershipErrorByClanTag
			: {},
	];
	for (let i = 0; i < errorMaps.length; i++) {
		const clanTags = Object.keys(errorMaps[i]);
		for (let j = 0; j < clanTags.length; j++) {
			const clanTag = normalizeTag_(clanTags[j]);
			if (clanTag && clanTag !== ownClanTag) return true;
		}
	}
	return false;
}

// Update CWL preparation markers for players absent from all connected clans.
function updateCwlPreparationClanAbsentTagSet_(rosterRaw, liveTagSetRaw, nowIsoRaw, optionsRaw) {
	const roster = rosterRaw && typeof rosterRaw === "object" ? rosterRaw : null;
	if (!roster || getRosterTrackingMode_(roster) !== "cwl" || !isCwlPreparationActive_(roster)) return 0;
	const liveTagSet = liveTagSetRaw && typeof liveTagSetRaw === "object" ? liveTagSetRaw : {};
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const incompleteOtherClanRead = options.incompleteOtherClanRead === true;
	const prep = getRosterCwlPreparation_(roster);
	const previousClanAbsentTagSet = prep && prep.clanAbsentTagSet && typeof prep.clanAbsentTagSet === "object"
		? prep.clanAbsentTagSet
		: {};
	const poolEntries = collectRosterPoolPlayersWithSection_(roster);
	const clanAbsentTagSet = {};
	for (let i = 0; i < poolEntries.length; i++) {
		const entry = poolEntries[i];
		const tag = normalizeTag_(entry && entry.tag);
		if (!tag || liveTagSet[tag]) continue;
		if (incompleteOtherClanRead && !previousClanAbsentTagSet[tag] && entry.sourceSection !== "missing") continue;
		clanAbsentTagSet[tag] = true;
	}
	prep.clanAbsentTagSet = clanAbsentTagSet;
	prep.clanAbsentUpdatedAt = String(nowIsoRaw == null ? "" : nowIsoRaw).trim() || new Date().toISOString();
	roster.cwlPreparation = prep;
	return Object.keys(clanAbsentTagSet).length;
}

// Build live roster ownership snapshot.
function buildLiveRosterOwnershipSnapshot_(rosterData, optionsRaw) {
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	if (options.recordMetrics === true) {
		Logger.log("buildLiveRosterOwnershipSnapshot_: recordMetrics=true ignored; ownership snapshots are read-only for playerMetrics.");
	}
	const prefetchedClanSnapshotsByTag = options.prefetchedClanSnapshotsByTag && typeof options.prefetchedClanSnapshotsByTag === "object" ? options.prefetchedClanSnapshotsByTag : {};
	const prefetchedClanErrorsByTag = options.prefetchedClanErrorsByTag && typeof options.prefetchedClanErrorsByTag === "object" ? options.prefetchedClanErrorsByTag : {};
	const autoRefreshSnapshotMode = isAutoRefreshSnapshotMode_(options);
	const rosters = rosterData && Array.isArray(rosterData.rosters) ? rosterData.rosters : [];
	const membersByRosterId = {};
	const memberTagSetByRosterId = {};
	const ownerRosterIdByTag = {};
	const liveOwnerRosterIdByTag = {};
	const liveMemberByTag = {};
	const connectedClanTagByRosterId = {};
	const connectedRosterIds = [];
	const membersByClanTag = {};
	const poolSyncErrorByTag = {};

	// Register snapshot clan error.
	const registerSnapshotClanError = (targetMapRaw, errorTypeRaw, clanTagRaw, stepRaw, errRaw, rosterIdRaw) => {
		const targetMap = targetMapRaw && typeof targetMapRaw === "object" ? targetMapRaw : {};
		const clanTag = normalizeTag_(clanTagRaw);
		if (!clanTag) return null;
		if (targetMap[clanTag] && typeof targetMap[clanTag] === "object") return targetMap[clanTag];

		const step = String(stepRaw == null ? "" : stepRaw).trim() || "build snapshot";
		const errorType = String(errorTypeRaw == null ? "" : errorTypeRaw).trim() || "snapshot";
		const message = errorMessage_(errRaw);
		const rosterId = String(rosterIdRaw == null ? "" : rosterIdRaw).trim();
		const payload = {
			clanTag: clanTag,
			rosterId: rosterId,
			step: step,
			message: message,
		};
		targetMap[clanTag] = payload;
		Logger.log(
			"buildLiveRosterOwnershipSnapshot: %s failed for clan '%s' at step '%s'%s: %s",
			errorType,
			clanTag,
			step,
			rosterId ? " (roster " + rosterId + ")" : "",
			message,
		);
		return payload;
	};
	// Register pool sync error.
	const registerPoolSyncError = (clanTagRaw, stepRaw, errRaw, rosterIdRaw) =>
		registerSnapshotClanError(poolSyncErrorByTag, "pool-sync", clanTagRaw, stepRaw, errRaw, rosterIdRaw);

	for (let i = 0; i < rosters.length; i++) {
		const roster = rosters[i] && typeof rosters[i] === "object" ? rosters[i] : {};
		const rosterId = String(roster.id || "").trim();
		if (!rosterId) continue;

		const clanTag = normalizeTag_(roster.connectedClanTag);
		if (!clanTag) continue;

		connectedRosterIds.push(rosterId);
		connectedClanTagByRosterId[rosterId] = clanTag;

		let members = membersByClanTag[clanTag];
		if (!members && !poolSyncErrorByTag[clanTag]) {
			const hasPrefetchedError = Object.prototype.hasOwnProperty.call(prefetchedClanErrorsByTag, clanTag);
			const hasPrefetchedSnapshot = Object.prototype.hasOwnProperty.call(prefetchedClanSnapshotsByTag, clanTag);
			if (hasPrefetchedError) {
				registerPoolSyncError(clanTag, "fetch clan members", prefetchedClanErrorsByTag[clanTag], rosterId);
				membersByClanTag[clanTag] = [];
				members = membersByClanTag[clanTag];
			} else if (!hasPrefetchedSnapshot && autoRefreshSnapshotMode) {
				registerPoolSyncError(clanTag, "fetch clan members", buildAutoRefreshSnapshotMissError_("members", clanTag, "buildLiveRosterOwnershipSnapshot"), rosterId);
				membersByClanTag[clanTag] = [];
				members = membersByClanTag[clanTag];
			} else {
				try {
					const clanSnapshot = hasPrefetchedSnapshot ? prefetchedClanSnapshotsByTag[clanTag] : fetchClanMembersSnapshot_(clanTag);
					members = Array.isArray(clanSnapshot && clanSnapshot.members) ? clanSnapshot.members : [];
					membersByClanTag[clanTag] = members;
				} catch (err) {
					registerPoolSyncError(clanTag, "fetch clan members", err, rosterId);
					membersByClanTag[clanTag] = [];
					members = membersByClanTag[clanTag];
				}
			}
		}

		if (poolSyncErrorByTag[clanTag]) {
			membersByRosterId[rosterId] = [];
			memberTagSetByRosterId[rosterId] = {};
			continue;
		}

		members = Array.isArray(membersByClanTag[clanTag]) ? membersByClanTag[clanTag] : [];
		membersByRosterId[rosterId] = members;

		const tagSet = {};
		for (let j = 0; j < members.length; j++) {
			const member = members[j] && typeof members[j] === "object" ? members[j] : {};
			const tag = normalizeTag_(member.tag);
			if (!tag || tagSet[tag]) continue;
			tagSet[tag] = true;
			if (!ownerRosterIdByTag[tag]) ownerRosterIdByTag[tag] = rosterId;
			if (!liveOwnerRosterIdByTag[tag]) liveOwnerRosterIdByTag[tag] = rosterId;
			if (!liveMemberByTag[tag]) liveMemberByTag[tag] = member;
		}
		memberTagSetByRosterId[rosterId] = tagSet;
	}

	const prepExcludedRosterIdByTag = buildCwlPreparationExcludedRosterIdByTag_(rosterData);
	const prepExcludedTags = Object.keys(prepExcludedRosterIdByTag);
	for (let i = 0; i < prepExcludedTags.length; i++) {
		const tag = normalizeTag_(prepExcludedTags[i]);
		const rosterId = String(prepExcludedRosterIdByTag[prepExcludedTags[i]] || "").trim();
		if (!tag || !rosterId) continue;
		ownerRosterIdByTag[tag] = rosterId;
	}

	const prepAssignedRosterIdByTag = buildCwlPreparationAssignedRosterIdByTag_(rosterData);
	const prepAssignedTags = Object.keys(prepAssignedRosterIdByTag);
	for (let i = 0; i < prepAssignedTags.length; i++) {
		const tag = normalizeTag_(prepAssignedTags[i]);
		const rosterId = String(prepAssignedRosterIdByTag[prepAssignedTags[i]] || "").trim();
		if (!tag || !rosterId) continue;
		ownerRosterIdByTag[tag] = rosterId;
	}

	return {
		membersByRosterId: membersByRosterId,
		memberTagSetByRosterId: memberTagSetByRosterId,
		ownerRosterIdByTag: ownerRosterIdByTag,
		liveOwnerRosterIdByTag: liveOwnerRosterIdByTag,
		prepExcludedRosterIdByTag: prepExcludedRosterIdByTag,
		prepAssignedRosterIdByTag: prepAssignedRosterIdByTag,
		liveMemberByTag: liveMemberByTag,
		connectedClanTagByRosterId: connectedClanTagByRosterId,
		connectedRosterIds: connectedRosterIds,
		poolSyncErrorByTag: poolSyncErrorByTag,
		seedPlayerByTag: buildRosterPlayerSeedByTag_(rosterData),
		autoRefreshSnapshotMode: autoRefreshSnapshotMode,
	};
}

// Apply live member to roster player.
function applyLiveMemberToRosterPlayer_(playerRaw, memberRaw) {
	const player = playerRaw && typeof playerRaw === "object" ? playerRaw : {};
	const member = memberRaw && typeof memberRaw === "object" ? memberRaw : {};
	let changed = false;

	if (member.name && member.name !== player.name) {
		player.name = member.name;
		changed = true;
	}
	if (typeof member.th === "number" && isFinite(member.th) && member.th > 0 && member.th !== player.th) {
		player.th = Math.floor(member.th);
		changed = true;
	}

	return changed;
}

// Create a roster player from seed.
function createRosterPlayerFromSeed_(tagRaw, seedRaw, memberRaw) {
	const tag = normalizeTag_(tagRaw);
	const seed = seedRaw && typeof seedRaw === "object" ? seedRaw : {};
	const member = memberRaw && typeof memberRaw === "object" ? memberRaw : {};

	const seedTh = typeof seed.th === "number" && isFinite(seed.th) ? Math.max(0, Math.floor(seed.th)) : 0;
	const liveTh = typeof member.th === "number" && isFinite(member.th) && member.th > 0 ? Math.floor(member.th) : null;

	return {
		slot: null,
		name: member.name || (typeof seed.name === "string" ? seed.name : ""),
		discord: typeof seed.discord === "string" ? seed.discord : "",
		th: liveTh != null ? liveTh : seedTh,
		tag: tag,
		notes: sanitizeNotes_(seed.notes != null ? seed.notes : seed.note),
		excludeAsSwapTarget: toBooleanFlag_(seed.excludeAsSwapTarget),
		excludeAsSwapSource: toBooleanFlag_(seed.excludeAsSwapSource),
	};
}

// Build canonical roster player by tag.
function buildCanonicalRosterPlayerByTag_(rosterRaw) {
	const roster = rosterRaw && typeof rosterRaw === "object" ? rosterRaw : {};
	const out = {};
	const players = []
		.concat(Array.isArray(roster.main) ? roster.main : [])
		.concat(Array.isArray(roster.subs) ? roster.subs : [])
		.concat(Array.isArray(roster.missing) ? roster.missing : []);
	for (let i = 0; i < players.length; i++) {
		const player = players[i] && typeof players[i] === "object" ? players[i] : {};
		const tag = normalizeTag_(player.tag);
		if (!tag || out[tag]) continue;
		out[tag] = player;
	}
	return out;
}

// Build the single canonical roster placement for every player tag.
function buildCanonicalRosterPlacementByTag_(rosterDataRaw) {
	const rosterData = rosterDataRaw && typeof rosterDataRaw === "object" ? rosterDataRaw : {};
	const out = {};
	const rosters = Array.isArray(rosterData.rosters) ? rosterData.rosters : [];
	for (let i = 0; i < rosters.length; i++) {
		const roster = rosters[i] && typeof rosters[i] === "object" ? rosters[i] : {};
		const players = []
			.concat(Array.isArray(roster.main) ? roster.main : [])
			.concat(Array.isArray(roster.subs) ? roster.subs : [])
			.concat(Array.isArray(roster.missing) ? roster.missing : []);
		for (let j = 0; j < players.length; j++) {
			const tag = normalizeTag_(players[j] && players[j].tag);
			if (!tag || out[tag]) continue;
			out[tag] = {
				rosterId: String(roster.id || ""),
				rosterTitle: String(roster.title || ""),
			};
		}
	}
	return out;
}

// Build roster stats tracked tag set.
function buildRosterStatsTrackedTagSet_(rosterRaw) {
	const roster = rosterRaw && typeof rosterRaw === "object" ? rosterRaw : {};
	const out = Object.assign(buildRosterPoolTagSet_(roster), buildCwlRegisteredTagSet_(roster));
	const projectedTagSet = buildRosterPublicLineupProjectionTagSet_(roster);
	const projectedTags = Object.keys(projectedTagSet);
	for (let i = 0; i < projectedTags.length; i++) {
		const tag = normalizeTag_(projectedTags[i]);
		if (!tag) continue;
		out[tag] = true;
	}
	return out;
}

function getCwlRegistrationFromLeagueGroup_(group, observedAt) {
	if (!group || group.isMalformed || !group.clanFound) return null;
	return sanitizeCwlRegistrationSnapshot_({ season: group.season, observedAt, players: group.members });
}

function updateCwlRosterMembership_(roster, key, snapshot) {
	const clanTag = normalizeTag_(roster.connectedClanTag);
	if (!clanTag || !snapshot) return;
	const membership = roster.cwlRosterMembership;
	const previous = membership && membership.clanTag === clanTag ? membership : {};
	const current = previous[key];
	if (current && (current.season > snapshot.season || parseIsoToMs_(current.observedAt) > parseIsoToMs_(snapshot.observedAt))) return;
	roster.cwlRosterMembership = Object.assign({}, previous, { clanTag, [key]: snapshot });
}

// Build roster public lineup projection from members.
function buildRosterPublicLineupProjectionFromMembers_(rosterDataRaw, rosterRaw, membersRaw, optionsRaw) {
	const rosterData = rosterDataRaw && typeof rosterDataRaw === "object" ? rosterDataRaw : {};
	const roster = rosterRaw && typeof rosterRaw === "object" ? rosterRaw : {};
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const trackingModeRaw = String(options.trackingMode == null ? getRosterTrackingMode_(roster) : options.trackingMode).trim();
	const trackingMode = trackingModeRaw === "regularWar" ? "regularWar" : "cwl";
	const source = String(options.source == null ? "" : options.source).trim();
	const unavailableReason = String(options.unavailableReason == null ? "" : options.unavailableReason).trim();
	const updatedAt = String(options.updatedAt == null ? "" : options.updatedAt).trim() || new Date().toISOString();
	const canonicalPlayerByTag = buildCanonicalRosterPlayerByTag_(roster);
	const canonicalPlacementByTag = buildCanonicalRosterPlacementByTag_(rosterData);
	const canonicalTagSet = buildRosterPoolTagSet_(roster);
	const seedPlayerByTag = buildRosterPlayerSeedByTag_(rosterData);
	const members = mapApiMembers_(membersRaw);
	const hasMapPosition = members.some((member) => typeof member.mapPosition === "number" && isFinite(member.mapPosition));
	const orderedMembers = hasMapPosition
		? members.slice().sort((left, right) => {
				const leftPos = typeof left.mapPosition === "number" && isFinite(left.mapPosition) ? left.mapPosition : Number.MAX_SAFE_INTEGER;
				const rightPos = typeof right.mapPosition === "number" && isFinite(right.mapPosition) ? right.mapPosition : Number.MAX_SAFE_INTEGER;
				if (leftPos !== rightPos) return leftPos - rightPos;
				return compareByOrderingRule_(left, right);
			})
		: members.slice().sort(compareByOrderingRule_);
	const players = [];
	const seen = {};
	for (let i = 0; i < orderedMembers.length; i++) {
		const member = orderedMembers[i] && typeof orderedMembers[i] === "object" ? orderedMembers[i] : {};
		const tag = normalizeTag_(member.tag);
		if (!tag || seen[tag]) continue;
		seen[tag] = true;
		const seed = canonicalPlayerByTag[tag] || seedPlayerByTag[tag];
		const player = createRosterPlayerFromSeed_(tag, seed, member);
		player.slot = null;
		player.mapPosition = typeof member.mapPosition === "number" && isFinite(member.mapPosition) && member.mapPosition > 0 ? Math.floor(member.mapPosition) : null;
		player.trackingMode = trackingMode;
		player.source = source;
		player.synthetic = !canonicalTagSet[tag];
		player.canonicalRosterId = String(canonicalPlacementByTag[tag] && canonicalPlacementByTag[tag].rosterId || "");
		player.canonicalRosterTitle = String(canonicalPlacementByTag[tag] && canonicalPlacementByTag[tag].rosterTitle || "");
		player.updatedAt = updatedAt;
		players.push(player);
	}
	return {
		active: players.length > 0,
		trackingMode: trackingMode,
		source: source,
		unavailableReason: unavailableReason,
		eventId: String(options.eventId || ""),
		warIdentifier: String(options.warIdentifier || ""),
		warState: String(options.warState || ""),
		season: getCwlRosterSeasonMonth_(options.season),
		clanTag: normalizeTag_(roster.connectedClanTag),
		authoritative: options.authoritative !== false,
		stale: options.stale === true,
		staleSince: String(options.staleSince || ""),
		lastAuthoritativeAt: String(options.lastAuthoritativeAt || updatedAt),
		updatedAt: updatedAt,
		players: players,
	};
}

// Set roster public lineup projection.
function setRosterPublicLineupProjection_(rosterRaw, projectionRaw) {
	const roster = rosterRaw && typeof rosterRaw === "object" ? rosterRaw : null;
	if (!roster) return;
	const projection = projectionRaw && typeof projectionRaw === "object" ? projectionRaw : {};
	const playersRaw = Array.isArray(projection.players) ? projection.players : [];
	const players = [];
	const seen = {};
	for (let i = 0; i < playersRaw.length; i++) {
		const player = playersRaw[i] && typeof playersRaw[i] === "object" ? playersRaw[i] : {};
		const tag = normalizeTag_(player.tag);
		if (!tag || seen[tag]) continue;
		seen[tag] = true;
		players.push(player);
	}
	const trackingModeRaw = String(projection.trackingMode == null ? getRosterTrackingMode_(roster) : projection.trackingMode).trim();
	const trackingMode = trackingModeRaw === "regularWar" ? "regularWar" : "cwl";
	const source = String(projection.source == null ? "" : projection.source).trim();
	const unavailableReason = String(projection.unavailableReason == null ? "" : projection.unavailableReason).trim();
	const updatedAt = String(projection.updatedAt == null ? "" : projection.updatedAt).trim() || new Date().toISOString();
	const active = projection.active === true && players.length > 0;
	roster.publicLineupProjection = {
		active: active,
		trackingMode: trackingMode,
		source: source,
		unavailableReason: unavailableReason,
		eventId: String(projection.eventId || ""),
		warIdentifier: String(projection.warIdentifier || ""),
		warState: String(projection.warState || ""),
		authoritative: projection.authoritative !== false,
		stale: projection.stale === true,
		staleSince: String(projection.staleSince || ""),
		lastAuthoritativeAt: String(projection.lastAuthoritativeAt || (projection.authoritative === false ? "" : updatedAt)),
		updatedAt: updatedAt,
		players: active ? players : [],
	};
	if (trackingMode === "cwl") {
		if (projection.season) roster.publicLineupProjection.season = String(projection.season);
		if (projection.clanTag) roster.publicLineupProjection.clanTag = normalizeTag_(projection.clanTag);
	}
}

// Retain the last authoritative participation projection during transient
// source failures. Only authoritative lifecycle evidence may clear it.
function markRosterPublicLineupProjectionStale_(rosterRaw, optionsRaw) {
	const roster = rosterRaw && typeof rosterRaw === "object" ? rosterRaw : null;
	if (!roster) return false;
	const previous = roster.publicLineupProjection && typeof roster.publicLineupProjection === "object"
		? roster.publicLineupProjection
		: null;
	if (!previous || previous.active !== true || !Array.isArray(previous.players) || !previous.players.length) return false;
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const nowIso = String(options.updatedAt || new Date().toISOString());
	setRosterPublicLineupProjection_(roster, Object.assign({}, previous, {
		active: true,
		authoritative: false,
		stale: true,
		staleSince: String(previous.staleSince || nowIso),
		unavailableReason: String(options.unavailableReason || "sourceUnavailable"),
		updatedAt: nowIso,
		players: previous.players,
	}));
	return true;
}

// Mark roster public lineup projection inactive.
function setRosterPublicLineupProjectionInactive_(rosterRaw, optionsRaw) {
	const roster = rosterRaw && typeof rosterRaw === "object" ? rosterRaw : null;
	if (!roster) return;
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	setRosterPublicLineupProjection_(roster, {
		active: false,
		trackingMode: String(options.trackingMode == null ? getRosterTrackingMode_(roster) : options.trackingMode).trim(),
		source: String(options.source == null ? "" : options.source).trim(),
		unavailableReason: String(options.unavailableReason == null ? "" : options.unavailableReason).trim(),
		updatedAt: String(options.updatedAt == null ? "" : options.updatedAt).trim() || new Date().toISOString(),
		players: [],
	});
}

// Derive participation protection from the already-prefetched authoritative war
// snapshot before canonical membership reconciliation can evict a moved player.
function deriveRosterProjectionProtectionFromPrefetch_(rosterDataRaw, rosterIdRaw, optionsRaw) {
	const rosterData = rosterDataRaw && typeof rosterDataRaw === "object" ? rosterDataRaw : {};
	const roster = findRosterInDataById_(rosterData, rosterIdRaw);
	if (!roster) return { changed: false, reason: "roster-not-found" };
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const clanTag = normalizeTag_(roster.connectedClanTag);
	const nowIso = new Date().toISOString();
	const trackingMode = getRosterTrackingMode_(roster);
	if (trackingMode === "regularWar") {
		const errors = options.prefetchedRegularWarErrorByClanTag && typeof options.prefetchedRegularWarErrorByClanTag === "object"
			? options.prefetchedRegularWarErrorByClanTag
			: {};
		if (Object.prototype.hasOwnProperty.call(errors, clanTag)) {
			return { changed: markRosterPublicLineupProjectionStale_(roster, { unavailableReason: "prefetchFailed", updatedAt: nowIso }), reason: "prefetch-failed" };
		}
		const snapshots = options.prefetchedCurrentRegularWarByClanTag && typeof options.prefetchedCurrentRegularWarByClanTag === "object"
			? options.prefetchedCurrentRegularWarByClanTag
			: {};
		if (!Object.prototype.hasOwnProperty.call(snapshots, clanTag)) return { changed: false, reason: "no-prefetch" };
		const war = snapshots[clanTag] && typeof snapshots[clanTag] === "object" ? snapshots[clanTag] : {};
		const state = normalizeWarState_(war.state);
		const live = state === "preparation" || state === "inwar";
		if (!live) {
			setRosterPublicLineupProjectionInactive_(roster, {
				trackingMode: "regularWar",
				source: "regularWarCurrentWar",
				unavailableReason: "authoritativeWarLifecycleComplete",
				updatedAt: nowIso,
			});
			return { changed: true, reason: "authoritative-complete" };
		}
		const warKey = getStableRegularWarKey_(war, clanTag);
		setRosterPublicLineupProjection_(
			roster,
			buildRosterPublicLineupProjectionFromMembers_(rosterData, roster, war.participants, {
				trackingMode: "regularWar",
				source: "regularWarCurrentWar",
				eventId: buildPlayerWarEventId_("regular", clanTag, warKey),
				warIdentifier: warKey,
				warState: state,
				authoritative: true,
				lastAuthoritativeAt: nowIso,
				updatedAt: nowIso,
			}),
		);
		return { changed: true, reason: "authoritative-live-war" };
	}

	const view = options.cwlCoordinatorClanView && typeof options.cwlCoordinatorClanView === "object"
		? options.cwlCoordinatorClanView
		: (typeof getCwlCoordinatorClanViewFromOptions_ === "function" ? getCwlCoordinatorClanViewFromOptions_(options, clanTag) : null);
	if (!view || typeof view !== "object") return { changed: false, reason: "no-cwl-prefetch" };
	const currentWar = view.currentWar && typeof view.currentWar === "object" ? view.currentWar : null;
	const members = Array.isArray(currentWar && currentWar.members) ? currentWar.members : [];
	const state = normalizeWarState_(currentWar && (currentWar.state || currentWar.warState));
	if (currentWar && members.length && (state === "preparation" || state === "inwar")) {
		const warTag = normalizeTag_(currentWar.warTag);
		setRosterPublicLineupProjection_(
			roster,
			buildRosterPublicLineupProjectionFromMembers_(rosterData, roster, members, {
				trackingMode: "cwl",
				source: "cwlRuntime",
				season: view.season,
				eventId: buildPlayerWarEventId_("cwl", clanTag, warTag),
				warIdentifier: warTag,
				warState: state,
				authoritative: true,
				lastAuthoritativeAt: nowIso,
				updatedAt: nowIso,
			}),
		);
		return { changed: true, reason: "authoritative-live-war" };
	}
	const unavailableReason = String(view.unavailableReason || "");
	const authoritativeNoWar = unavailableReason === "leagueGroup404" || unavailableReason === "clanNotInLeagueGroup" || unavailableReason === "noWarTags" || unavailableReason === "noUsableWars";
	if (authoritativeNoWar && view.freshness && view.freshness.discoveryIncomplete !== true) {
		setRosterPublicLineupProjectionInactive_(roster, {
			trackingMode: "cwl",
			source: "cwlRuntime",
			unavailableReason: "authoritativeWarLifecycleComplete",
			updatedAt: nowIso,
		});
		return { changed: true, reason: "authoritative-complete" };
	}
	return {
		changed: markRosterPublicLineupProjectionStale_(roster, { unavailableReason: unavailableReason || "cwlPrefetchUnavailable", updatedAt: nowIso }),
		reason: "stale-retained",
	};
}

// Prune tag from roster tracking state.
function pruneTagFromRosterTrackingState_(roster, tagRaw) {
	const tag = normalizeTag_(tagRaw);
	if (!tag || !roster || typeof roster !== "object") return false;
	const projectedTagSet = buildRosterPublicLineupProjectionTagSet_(roster);
	if (projectedTagSet[tag]) return false;
	let changed = false;

	const regularWar = roster.regularWar && typeof roster.regularWar === "object" ? roster.regularWar : null;
	if (regularWar && regularWar.byTag && typeof regularWar.byTag === "object" && Object.prototype.hasOwnProperty.call(regularWar.byTag, tag)) {
		delete regularWar.byTag[tag];
		changed = true;
	}
	if (regularWar && regularWar.membershipByTag && typeof regularWar.membershipByTag === "object" && Object.prototype.hasOwnProperty.call(regularWar.membershipByTag, tag)) {
		delete regularWar.membershipByTag[tag];
		changed = true;
	}

	// cwlStats and regularWar are live roster state. Finalized aggregates,
	// baselines, form evidence and event history are immutable identity history
	// and deliberately remain attached until the global ledger migration/cutover.
	const warPerformance = roster.warPerformance && typeof roster.warPerformance === "object" ? roster.warPerformance : null;
	if (warPerformance && warPerformance.membershipByTag && typeof warPerformance.membershipByTag === "object" && Object.prototype.hasOwnProperty.call(warPerformance.membershipByTag, tag)) {
		delete warPerformance.membershipByTag[tag];
		changed = true;
	}

	return changed;
}

// A cross-clan handoff removes the roster row, but its clan-specific tracking
// remains on the former roster for the same grace period as a missing member.
// Copying those totals to the new clan would count the same wars twice.
function markCrossRosterTrackingHandoff_(rosterRaw, tagRaw, nowIsoRaw) {
	const roster = rosterRaw && typeof rosterRaw === "object" ? rosterRaw : null;
	const tag = normalizeTag_(tagRaw);
	if (!roster || !tag) return;
	const nowIso = String(nowIsoRaw || new Date().toISOString());
	for (const stateKey of ["warPerformance", "regularWar"]) {
		const state = roster[stateKey] && typeof roster[stateKey] === "object" ? roster[stateKey] : null;
		if (!state) continue;
		if (!state.membershipByTag || typeof state.membershipByTag !== "object") state.membershipByTag = {};
		const membership = sanitizeRegularWarMembershipEntry_(state.membershipByTag[tag]);
		if (!membership.firstSeenAt) membership.firstSeenAt = nowIso;
		if (!(parseIsoToMs_(membership.missingSince) > 0)) membership.missingSince = nowIso;
		membership.status = "temporaryMissing";
		state.membershipByTag[tag] = membership;
	}
}

// Evict owned source tags from other rosters.
function evictOwnedSourceTagsFromOtherRosters_(rosterData, ownerRosterIdRaw, sourceTagsRaw, ownerRosterIdByTagRaw) {
	const ownerRosterId = String(ownerRosterIdRaw == null ? "" : ownerRosterIdRaw).trim();
	const sourceTags = Array.isArray(sourceTagsRaw) ? sourceTagsRaw : [];
	const ownerRosterIdByTag = ownerRosterIdByTagRaw && typeof ownerRosterIdByTagRaw === "object" ? ownerRosterIdByTagRaw : {};
	const ownedTagSet = {};
	const ownedTags = [];
	for (let i = 0; i < sourceTags.length; i++) {
		const tag = normalizeTag_(sourceTags[i]);
		if (!tag || ownedTagSet[tag]) continue;
		const owner = String(ownerRosterIdByTag[tag] || "").trim();
		if (owner && owner !== ownerRosterId) continue;
		ownedTagSet[tag] = true;
		ownedTags.push(tag);
	}

	const seedByTag = {};
	let removedFromOtherRosters = 0;
	if (!ownedTags.length) {
		return {
			ownedTagSet: ownedTagSet,
			ownedTags: ownedTags,
			seedByTag: seedByTag,
			removedFromOtherRosters: removedFromOtherRosters,
		};
	}

	const rosters = rosterData && Array.isArray(rosterData.rosters) ? rosterData.rosters : [];
	for (let i = 0; i < rosters.length; i++) {
		const roster = rosters[i] && typeof rosters[i] === "object" ? rosters[i] : {};
		const rosterId = String(roster.id || "").trim();
		if (!rosterId || rosterId === ownerRosterId) continue;

		let changed = false;
		const removedTagSet = {};
		// Handle filter players.
		const filterPlayers = (playersRaw) => {
			const players = Array.isArray(playersRaw) ? playersRaw : [];
			const next = [];
			for (let j = 0; j < players.length; j++) {
				const player = players[j] && typeof players[j] === "object" ? players[j] : {};
				const tag = normalizeTag_(player.tag);
				if (tag && ownedTagSet[tag]) {
					changed = true;
					removedFromOtherRosters++;
					removedTagSet[tag] = true;
					if (!seedByTag[tag]) seedByTag[tag] = player;
					continue;
				}
				next.push(player);
			}
			return next;
		};

		const nextMain = filterPlayers(roster.main);
		const nextSubs = filterPlayers(roster.subs);
		const nextMissing = filterPlayers(roster.missing);
		if (!changed) continue;

		roster.main = nextMain;
		roster.subs = nextSubs;
		roster.missing = nextMissing;
		const removedTags = Object.keys(removedTagSet);
		for (let j = 0; j < removedTags.length; j++) {
			markCrossRosterTrackingHandoff_(roster, removedTags[j]);
		}
		normalizeRosterSlots_(roster);
		clearRosterBenchSuggestions_(roster);
	}

	return {
		ownedTagSet: ownedTagSet,
		ownedTags: ownedTags,
		seedByTag: seedByTag,
		removedFromOtherRosters: removedFromOtherRosters,
	};
}

// A full-roster refresh must not discard the source row before the destination
// actually contains it. Isolated queue tasks cannot see other roster results;
// their finalizer performs the corresponding handoff check instead.
function isCrossRosterHandoffPending_(rosterData, ownerRosterIdRaw, tagRaw, ownershipSnapshotRaw) {
	const snapshot = ownershipSnapshotRaw && typeof ownershipSnapshotRaw === "object" ? ownershipSnapshotRaw : {};
	if (snapshot.autoRefreshSnapshotMode === true) return false;
	const ownerRosterId = String(ownerRosterIdRaw == null ? "" : ownerRosterIdRaw).trim();
	const tag = normalizeTag_(tagRaw);
	if (!ownerRosterId || !tag) return false;
	const destination = findRosterInDataById_(rosterData, ownerRosterId);
	return !destination || !buildRosterPoolTagSet_(destination)[tag];
}

// Apply roster pool sync.
function applyRosterPoolSync_(rosterData, roster, sourceMembers, sourceUsed, ownershipSnapshotRaw, nowIsoRaw) {
	const nowText = String(nowIsoRaw == null ? "" : nowIsoRaw).trim() || new Date().toISOString();
	const nowMs = parseIsoToMs_(nowText) || Date.now();
	if (!roster || typeof roster !== "object") throw new Error("Roster is required.");
	if (!Array.isArray(roster.main)) roster.main = [];
	if (!Array.isArray(roster.subs)) roster.subs = [];
	if (!Array.isArray(roster.missing)) roster.missing = [];

	const rosterId = String(roster.id || "").trim();
	const sourceList = Array.isArray(sourceMembers) ? sourceMembers : [];
	const ownershipSnapshot = ownershipSnapshotRaw && typeof ownershipSnapshotRaw === "object" ? ownershipSnapshotRaw : {};
	const ownerRosterIdByTag = ownershipSnapshot.ownerRosterIdByTag && typeof ownershipSnapshot.ownerRosterIdByTag === "object" ? ownershipSnapshot.ownerRosterIdByTag : {};
	const liveMemberByTag = ownershipSnapshot.liveMemberByTag && typeof ownershipSnapshot.liveMemberByTag === "object" ? ownershipSnapshot.liveMemberByTag : {};
	const seedPlayerByTag = ownershipSnapshot.seedPlayerByTag && typeof ownershipSnapshot.seedPlayerByTag === "object" ? ownershipSnapshot.seedPlayerByTag : {};

	const sourceByTag = {};
	for (let i = 0; i < sourceList.length; i++) {
		const member = sourceList[i] && typeof sourceList[i] === "object" ? sourceList[i] : {};
		const tag = normalizeTag_(member.tag);
		if (!tag || sourceByTag[tag]) continue;
		sourceByTag[tag] = member;
	}
	const cwlPreparationActive = getRosterTrackingMode_(roster) === "cwl" && isCwlPreparationActive_(roster);
	const cwlPreparationExcludedTagSet = getActiveCwlPreparationExcludedTagSet_(roster);
	const sourceTags = Object.keys(sourceByTag).filter((tag) => !cwlPreparationExcludedTagSet[normalizeTag_(tag)]);
	const ownershipMove = evictOwnedSourceTagsFromOtherRosters_(rosterData, rosterId, sourceTags, ownerRosterIdByTag);
	const sourceSet = ownershipMove.ownedTagSet;
	const ownedSourceTags = ownershipMove.ownedTags;
	const displacedSeedByTag = ownershipMove.seedByTag;

	// Deduplicate players while preserving first-seen order.
	const dedupePlayers = (playersRaw) => {
		const list = Array.isArray(playersRaw) ? playersRaw : [];
		const out = [];
		const seen = {};
		for (let i = 0; i < list.length; i++) {
			const player = list[i] && typeof list[i] === "object" ? list[i] : {};
			const tag = normalizeTag_(player.tag);
			if (!tag || seen[tag]) continue;
			seen[tag] = true;
			out.push(player);
		}
		return out;
	};

	// Mark from live.
	const markFromLive = (playerRaw) => {
		const player = playerRaw && typeof playerRaw === "object" ? playerRaw : {};
		const tag = normalizeTag_(player.tag);
		if (!tag) return;
		const live = sourceByTag[tag] || liveMemberByTag[tag];
		if (!live) return;
		applyLiveMemberToRosterPlayer_(player, live);
	};

	let main = dedupePlayers(roster.main);
	let subs = dedupePlayers(roster.subs);
	let missing = dedupePlayers(roster.missing);
	let movedToMissing = 0;
	let removed = 0;
	let removedCrossOwned = 0;
	let removedCwlPreparationExcluded = 0;
	let cwlPreparationClanAbsent = 0;

	// Remove explicit CWL-prep exclusions without pruning their history.
	const filterCwlPreparationExcludedPlayers = (playersRaw) => {
		const players = Array.isArray(playersRaw) ? playersRaw : [];
		if (!Object.keys(cwlPreparationExcludedTagSet).length) return players;
		const out = [];
		for (let i = 0; i < players.length; i++) {
			const player = players[i] && typeof players[i] === "object" ? players[i] : {};
			const tag = normalizeTag_(player.tag);
			if (tag && cwlPreparationExcludedTagSet[tag]) {
				removed++;
				removedCwlPreparationExcluded++;
				continue;
			}
			out.push(player);
		}
		return out;
	};
	main = filterCwlPreparationExcludedPlayers(main);
	subs = filterCwlPreparationExcludedPlayers(subs);
	missing = filterCwlPreparationExcludedPlayers(missing);

	const trackedByTag = {};
	const trackedTags = [];
	const trackedPlayerByTag = {};
	// Handle collect tracked.
	const collectTracked = (playersRaw) => {
		const players = Array.isArray(playersRaw) ? playersRaw : [];
		for (let i = 0; i < players.length; i++) {
			const player = players[i] && typeof players[i] === "object" ? players[i] : {};
			const tag = normalizeTag_(player.tag);
			if (!tag || trackedByTag[tag]) continue;
			trackedByTag[tag] = true;
			trackedTags.push(tag);
			trackedPlayerByTag[tag] = player;
		}
	};
	collectTracked(main);
	collectTracked(subs);
	collectTracked(missing);

	const warPerformance = ensureWarPerformance_(roster);
	const membershipByTag = warPerformance.membershipByTag && typeof warPerformance.membershipByTag === "object" ? warPerformance.membershipByTag : {};
	warPerformance.membershipByTag = membershipByTag;
	// Ensure membership.
	const ensureMembership = (tag) => {
		const current = sanitizeRegularWarMembershipEntry_(membershipByTag[tag]);
		membershipByTag[tag] = current;
		return current;
	};
	// Set membership active.
	const setMembershipActive = (tag) => {
		const membership = ensureMembership(tag);
		if (!membership.firstSeenAt) membership.firstSeenAt = nowText;
		membership.lastSeenAt = nowText;
		membership.missingSince = "";
		membership.status = "active";
		membershipByTag[tag] = membership;
	};
	// Set membership temporary missing.
	const setMembershipTemporaryMissing = (tag) => {
		const membership = ensureMembership(tag);
		if (!membership.firstSeenAt) membership.firstSeenAt = nowText;
		const missingSinceMs = parseIsoToMs_(membership.missingSince);
		membership.missingSince = missingSinceMs > 0 ? membership.missingSince : nowText;
		membership.status = "temporaryMissing";
		membershipByTag[tag] = membership;
	};

	for (let i = 0; i < main.length; i++) markFromLive(main[i]);
	for (let i = 0; i < subs.length; i++) markFromLive(subs[i]);
	for (let i = 0; i < missing.length; i++) markFromLive(missing[i]);

	const updated = trackedTags.filter((tag) => sourceSet[tag]).length;
	for (let i = 0; i < trackedTags.length; i++) {
		const tag = trackedTags[i];
		if (!sourceSet[tag]) continue;
		setMembershipActive(tag);
	}

	const missingSet = {};
	for (let i = 0; i < missing.length; i++) {
		const tag = normalizeTag_(missing[i] && missing[i].tag);
		if (!tag || missingSet[tag]) continue;
		missingSet[tag] = true;
	}

	const keptMain = [];
	for (let i = 0; i < main.length; i++) {
		const player = main[i] && typeof main[i] === "object" ? main[i] : {};
		const tag = normalizeTag_(player.tag);
		if (!tag) continue;
		if (sourceSet[tag]) {
			keptMain.push(player);
			continue;
		}
		if (cwlPreparationActive) {
			keptMain.push(player);
			setMembershipTemporaryMissing(tag);
			continue;
		}
		const owner = String(ownerRosterIdByTag[tag] || "").trim();
		if (owner && owner !== rosterId) {
			if (isCrossRosterHandoffPending_(rosterData, owner, tag, ownershipSnapshot)) {
				movedToMissing++;
				if (!missingSet[tag]) {
					missing.push(player);
					missingSet[tag] = true;
				}
				setMembershipTemporaryMissing(tag);
				continue;
			}
			removed++;
			removedCrossOwned++;
			markCrossRosterTrackingHandoff_(roster, tag, nowText);
			continue;
		}
		movedToMissing++;
		if (!missingSet[tag]) {
			missing.push(player);
			missingSet[tag] = true;
		}
		setMembershipTemporaryMissing(tag);
	}
	main = keptMain;

	const keptSubs = [];
	for (let i = 0; i < subs.length; i++) {
		const player = subs[i] && typeof subs[i] === "object" ? subs[i] : {};
		const tag = normalizeTag_(player.tag);
		if (!tag) continue;
		if (sourceSet[tag]) {
			keptSubs.push(player);
			continue;
		}
		if (cwlPreparationActive) {
			keptSubs.push(player);
			setMembershipTemporaryMissing(tag);
			continue;
		}
		const owner = String(ownerRosterIdByTag[tag] || "").trim();
		if (owner && owner !== rosterId) {
			if (isCrossRosterHandoffPending_(rosterData, owner, tag, ownershipSnapshot)) {
				movedToMissing++;
				if (!missingSet[tag]) {
					missing.push(player);
					missingSet[tag] = true;
				}
				setMembershipTemporaryMissing(tag);
				continue;
			}
			removed++;
			removedCrossOwned++;
			markCrossRosterTrackingHandoff_(roster, tag, nowText);
			continue;
		}
		movedToMissing++;
		if (!missingSet[tag]) {
			missing.push(player);
			missingSet[tag] = true;
		}
		setMembershipTemporaryMissing(tag);
	}
	subs = keptSubs;

	const mainSet = {};
	const subsSet = {};
	for (let i = 0; i < main.length; i++) {
		const tag = normalizeTag_(main[i] && main[i].tag);
		if (tag) mainSet[tag] = true;
	}
	for (let i = 0; i < subs.length; i++) {
		const tag = normalizeTag_(subs[i] && subs[i].tag);
		if (tag) subsSet[tag] = true;
	}

	let restored = 0;
	let retainedMissing = 0;
	const nextMissing = [];
	for (let i = 0; i < missing.length; i++) {
		const player = missing[i] && typeof missing[i] === "object" ? missing[i] : {};
		const tag = normalizeTag_(player.tag);
		if (!tag) continue;

		if (sourceSet[tag]) {
			restored++;
			if (!mainSet[tag] && !subsSet[tag]) {
				subs.push(player);
				subsSet[tag] = true;
			}
			setMembershipActive(tag);
			continue;
		}

		const owner = String(ownerRosterIdByTag[tag] || "").trim();
		if (owner && owner !== rosterId) {
			if (isCrossRosterHandoffPending_(rosterData, owner, tag, ownershipSnapshot)) {
				setMembershipTemporaryMissing(tag);
				retainedMissing++;
				nextMissing.push(player);
				continue;
			}
			removed++;
			removedCrossOwned++;
			markCrossRosterTrackingHandoff_(roster, tag, nowText);
			continue;
		}

		if (cwlPreparationActive) {
			setMembershipTemporaryMissing(tag);
			retainedMissing++;
			nextMissing.push(player);
			continue;
		}

		const membership = ensureMembership(tag);
		if (!membership.firstSeenAt) membership.firstSeenAt = nowText;
		if (!membership.missingSince || parseIsoToMs_(membership.missingSince) <= 0) membership.missingSince = nowText;
		membership.status = "temporaryMissing";
		membershipByTag[tag] = membership;
		const missingSinceMs = parseIsoToMs_(membership.missingSince);
		const expired = missingSinceMs > 0 && nowMs - missingSinceMs >= REGULAR_WAR_MISSING_GRACE_MS;
		if (expired) {
			removed++;
			pruneTagFromRosterTrackingState_(roster, tag);
			continue;
		}

		retainedMissing++;
		nextMissing.push(player);
	}
	missing = nextMissing;

	const presentSet = {};
	// Mark tags already present in the current roster sections.
	const markPresent = (playersRaw) => {
		const players = Array.isArray(playersRaw) ? playersRaw : [];
		for (let i = 0; i < players.length; i++) {
			const tag = normalizeTag_(players[i] && players[i].tag);
			if (tag) presentSet[tag] = true;
		}
	};
	markPresent(main);
	markPresent(subs);
	markPresent(missing);

	let added = 0;
	const addedTags = [];
	const newJoinerTags = [];
	for (let i = 0; i < ownedSourceTags.length; i++) {
		const tag = ownedSourceTags[i];
		if (!tag || presentSet[tag] || cwlPreparationExcludedTagSet[tag]) continue;
		const source = sourceByTag[tag] || liveMemberByTag[tag];
		const seed = displacedSeedByTag[tag] || trackedPlayerByTag[tag] || seedPlayerByTag[tag];
		if (!seed) newJoinerTags.push(tag);
		const player = createRosterPlayerFromSeed_(tag, seed, source);
		subs.push(player);
		presentSet[tag] = true;
		added++;
		addedTags.push(tag);
		setMembershipActive(tag);
	}
	subs.sort(compareByOrderingRule_);

	roster.main = main;
	roster.subs = subs;
	roster.missing = missing;
	const liveConnectedTagSet = cwlPreparationActive ? buildLiveConnectedClanTagSet_(sourceByTag, ownershipSnapshot) : null;
	const incompleteOtherClanRead = cwlPreparationActive ? hasIncompleteOtherConnectedClanRead_(roster, ownershipSnapshot) : false;
	cwlPreparationClanAbsent = cwlPreparationActive
		? updateCwlPreparationClanAbsentTagSet_(roster, liveConnectedTagSet, nowText, {
			incompleteOtherClanRead: incompleteOtherClanRead,
		})
		: 0;
	roster.warPerformance = warPerformance;
	const dedupeResult = dedupeRosterSectionsByTag_(roster);
	if (dedupeResult.changed) {
		Logger.log(
			"applyRosterPoolSync_ deduped roster '%s': removed %s cross-section duplicate(s). %s",
			rosterId,
			dedupeResult.removedCount,
			summarizeRosterSectionDedupe_(dedupeResult, 6),
		);
	}

	if (added > 0 || movedToMissing > 0 || restored > 0 || removed > 0 || updated > 0 || dedupeResult.changed) {
		clearRosterBenchSuggestions_(roster);
	}

	return {
		added: added,
		removed: removed,
		removedCrossOwned: removedCrossOwned,
		removedCwlPreparationExcluded: removedCwlPreparationExcluded,
		cwlPreparationClanAbsent: cwlPreparationClanAbsent,
		updated: updated,
		movedToMissing: movedToMissing,
		restored: restored,
		retainedMissing: retainedMissing,
		addedTags: addedTags,
		newJoinerTags: newJoinerTags,
		sourceUsed: sourceUsed,
	};
}

// Apply regular war roster pool sync.
function applyRegularWarRosterPoolSync_(rosterData, roster, sourceMembers, nowIso, ownershipSnapshotRaw) {
	const nowText = String(nowIso == null ? "" : nowIso).trim() || new Date().toISOString();
	const nowMs = parseIsoToMs_(nowText) || Date.now();
	if (!roster || typeof roster !== "object") throw new Error("Roster is required.");
	if (!Array.isArray(roster.main)) roster.main = [];
	if (!Array.isArray(roster.subs)) roster.subs = [];
	if (!Array.isArray(roster.missing)) roster.missing = [];

	const rosterId = String(roster.id || "").trim();
	const sourceList = Array.isArray(sourceMembers) ? sourceMembers : [];
	const ownershipSnapshot = ownershipSnapshotRaw && typeof ownershipSnapshotRaw === "object" ? ownershipSnapshotRaw : {};
	const ownerRosterIdByTag = ownershipSnapshot.ownerRosterIdByTag && typeof ownershipSnapshot.ownerRosterIdByTag === "object" ? ownershipSnapshot.ownerRosterIdByTag : {};
	const liveMemberByTag = ownershipSnapshot.liveMemberByTag && typeof ownershipSnapshot.liveMemberByTag === "object" ? ownershipSnapshot.liveMemberByTag : {};
	const seedPlayerByTag = ownershipSnapshot.seedPlayerByTag && typeof ownershipSnapshot.seedPlayerByTag === "object" ? ownershipSnapshot.seedPlayerByTag : {};

	const sourceByTag = {};
	for (let i = 0; i < sourceList.length; i++) {
		const member = sourceList[i] && typeof sourceList[i] === "object" ? sourceList[i] : {};
		const tag = normalizeTag_(member.tag);
		if (!tag || sourceByTag[tag]) continue;
		sourceByTag[tag] = member;
	}
	const sourceTags = Object.keys(sourceByTag);
	const ownershipMove = evictOwnedSourceTagsFromOtherRosters_(rosterData, rosterId, sourceTags, ownerRosterIdByTag);
	const sourceSet = ownershipMove.ownedTagSet;
	const ownedSourceTags = ownershipMove.ownedTags;
	const displacedSeedByTag = ownershipMove.seedByTag;

	// Deduplicate players while preserving first-seen order.
	const dedupePlayers = (playersRaw) => {
		const list = Array.isArray(playersRaw) ? playersRaw : [];
		const out = [];
		const seen = {};
		for (let i = 0; i < list.length; i++) {
			const player = list[i] && typeof list[i] === "object" ? list[i] : {};
			const tag = normalizeTag_(player.tag);
			if (!tag || seen[tag]) continue;
			seen[tag] = true;
			out.push(player);
		}
		return out;
	};

	// Mark from live.
	const markFromLive = (playerRaw) => {
		const player = playerRaw && typeof playerRaw === "object" ? playerRaw : {};
		const tag = normalizeTag_(player.tag);
		if (!tag) return;
		const live = sourceByTag[tag] || liveMemberByTag[tag];
		if (!live) return;
		applyLiveMemberToRosterPlayer_(player, live);
	};

	let main = dedupePlayers(roster.main);
	let subs = dedupePlayers(roster.subs);
	let missing = dedupePlayers(roster.missing);
	const projectedTagSet = buildRosterPublicLineupProjectionTagSet_(roster);

	const trackedByTag = {};
	const trackedTags = [];
	const trackedPlayerByTag = {};
	// Handle collect tracked.
	const collectTracked = (playersRaw) => {
		const players = Array.isArray(playersRaw) ? playersRaw : [];
		for (let i = 0; i < players.length; i++) {
			const player = players[i] && typeof players[i] === "object" ? players[i] : {};
			const tag = normalizeTag_(player.tag);
			if (!tag || trackedByTag[tag]) continue;
			trackedByTag[tag] = true;
			trackedTags.push(tag);
			trackedPlayerByTag[tag] = player;
		}
	};
	collectTracked(main);
	collectTracked(subs);
	collectTracked(missing);

	const regularWar = roster.regularWar && typeof roster.regularWar === "object" ? roster.regularWar : {};
	const byTag = regularWar.byTag && typeof regularWar.byTag === "object" ? regularWar.byTag : {};
	const membershipByTag = regularWar.membershipByTag && typeof regularWar.membershipByTag === "object" ? regularWar.membershipByTag : {};
	regularWar.byTag = byTag;
	regularWar.membershipByTag = membershipByTag;
	roster.regularWar = regularWar;
	// Remove regular-war tracked state unless the tag is currently projected for public active lineup display.
	const pruneRegularWarTrackedTag = (tagRaw) => {
		const tag = normalizeTag_(tagRaw);
		if (!tag || projectedTagSet[tag]) return;
		delete byTag[tag];
		delete membershipByTag[tag];
	};

	// Ensure membership.
	const ensureMembership = (tag) => {
		const current = sanitizeRegularWarMembershipEntry_(membershipByTag[tag]);
		membershipByTag[tag] = current;
		return current;
	};
	// Set membership active.
	const setMembershipActive = (tag) => {
		const membership = ensureMembership(tag);
		if (!membership.firstSeenAt) membership.firstSeenAt = nowText;
		membership.lastSeenAt = nowText;
		membership.missingSince = "";
		membership.status = "active";
		membershipByTag[tag] = membership;
	};
	// Set membership temporary missing.
	const setMembershipTemporaryMissing = (tag) => {
		const membership = ensureMembership(tag);
		if (!membership.firstSeenAt) membership.firstSeenAt = nowText;
		membership.lastSeenAt = membership.lastSeenAt || "";
		const missingSinceMs = parseIsoToMs_(membership.missingSince);
		membership.missingSince = missingSinceMs > 0 ? membership.missingSince : nowText;
		membership.status = "temporaryMissing";
		membershipByTag[tag] = membership;
	};

	for (let i = 0; i < main.length; i++) markFromLive(main[i]);
	for (let i = 0; i < subs.length; i++) markFromLive(subs[i]);
	for (let i = 0; i < missing.length; i++) markFromLive(missing[i]);

	const updated = trackedTags.filter((tag) => sourceSet[tag]).length;
	for (let i = 0; i < trackedTags.length; i++) {
		const tag = trackedTags[i];
		if (!sourceSet[tag]) continue;
		setMembershipActive(tag);
	}

	let movedToMissing = 0;
	const missingSet = {};
	for (let i = 0; i < missing.length; i++) {
		const tag = normalizeTag_(missing[i] && missing[i].tag);
		if (!tag || missingSet[tag]) continue;
		missingSet[tag] = true;
	}

	let removed = 0;
	let removedCrossOwned = 0;

	const keptMain = [];
	for (let i = 0; i < main.length; i++) {
		const player = main[i] && typeof main[i] === "object" ? main[i] : {};
		const tag = normalizeTag_(player.tag);
		if (!tag) continue;
		if (sourceSet[tag]) {
			keptMain.push(player);
			continue;
		}

		const owner = String(ownerRosterIdByTag[tag] || "").trim();
		if (owner && owner !== rosterId) {
			if (isCrossRosterHandoffPending_(rosterData, owner, tag, ownershipSnapshot)) {
				movedToMissing++;
				if (!missingSet[tag]) {
					missing.push(player);
					missingSet[tag] = true;
				}
				setMembershipTemporaryMissing(tag);
				continue;
			}
			removed++;
			removedCrossOwned++;
			markCrossRosterTrackingHandoff_(roster, tag, nowText);
			continue;
		}

		movedToMissing++;
		if (!missingSet[tag]) {
			missing.push(player);
			missingSet[tag] = true;
		}
		setMembershipTemporaryMissing(tag);
	}
	main = keptMain;

	const keptSubs = [];
	for (let i = 0; i < subs.length; i++) {
		const player = subs[i] && typeof subs[i] === "object" ? subs[i] : {};
		const tag = normalizeTag_(player.tag);
		if (!tag) continue;
		if (sourceSet[tag]) {
			keptSubs.push(player);
			continue;
		}

		const owner = String(ownerRosterIdByTag[tag] || "").trim();
		if (owner && owner !== rosterId) {
			if (isCrossRosterHandoffPending_(rosterData, owner, tag, ownershipSnapshot)) {
				movedToMissing++;
				if (!missingSet[tag]) {
					missing.push(player);
					missingSet[tag] = true;
				}
				setMembershipTemporaryMissing(tag);
				continue;
			}
			removed++;
			removedCrossOwned++;
			markCrossRosterTrackingHandoff_(roster, tag, nowText);
			continue;
		}

		movedToMissing++;
		if (!missingSet[tag]) {
			missing.push(player);
			missingSet[tag] = true;
		}
		setMembershipTemporaryMissing(tag);
	}
	subs = keptSubs;

	const mainSet = {};
	const subsSet = {};
	for (let i = 0; i < main.length; i++) {
		const tag = normalizeTag_(main[i] && main[i].tag);
		if (tag) mainSet[tag] = true;
	}
	for (let i = 0; i < subs.length; i++) {
		const tag = normalizeTag_(subs[i] && subs[i].tag);
		if (tag) subsSet[tag] = true;
	}

	let restored = 0;
	let retainedMissing = 0;
	const nextMissing = [];
	for (let i = 0; i < missing.length; i++) {
		const player = missing[i] && typeof missing[i] === "object" ? missing[i] : {};
		const tag = normalizeTag_(player.tag);
		if (!tag) continue;
		if (sourceSet[tag]) {
			restored++;
			if (!mainSet[tag] && !subsSet[tag]) {
				subs.push(player);
				subsSet[tag] = true;
			}
			setMembershipActive(tag);
			continue;
		}

		const owner = String(ownerRosterIdByTag[tag] || "").trim();
		if (owner && owner !== rosterId) {
			if (isCrossRosterHandoffPending_(rosterData, owner, tag, ownershipSnapshot)) {
				setMembershipTemporaryMissing(tag);
				retainedMissing++;
				nextMissing.push(player);
				continue;
			}
			removed++;
			removedCrossOwned++;
			markCrossRosterTrackingHandoff_(roster, tag, nowText);
			continue;
		}

		const membership = ensureMembership(tag);
		if (!membership.firstSeenAt) membership.firstSeenAt = nowText;
		if (!membership.missingSince || parseIsoToMs_(membership.missingSince) <= 0) membership.missingSince = nowText;
		membership.status = "temporaryMissing";
		membershipByTag[tag] = membership;
		const missingSinceMs = parseIsoToMs_(membership.missingSince);
		const expired = missingSinceMs > 0 && nowMs - missingSinceMs >= REGULAR_WAR_MISSING_GRACE_MS;
		if (expired) {
			removed++;
			pruneRegularWarTrackedTag(tag);
			continue;
		}

		retainedMissing++;
		nextMissing.push(player);
	}
	missing = nextMissing;

	const presentSet = {};
	// Mark tags already present in the current roster sections.
	const markPresent = (playersRaw) => {
		const players = Array.isArray(playersRaw) ? playersRaw : [];
		for (let i = 0; i < players.length; i++) {
			const tag = normalizeTag_(players[i] && players[i].tag);
			if (tag) presentSet[tag] = true;
		}
	};
	markPresent(main);
	markPresent(subs);
	markPresent(missing);

	let added = 0;
	for (let i = 0; i < ownedSourceTags.length; i++) {
		const tag = ownedSourceTags[i];
		if (!tag || presentSet[tag]) continue;
		const source = sourceByTag[tag] || liveMemberByTag[tag];
		const seed = displacedSeedByTag[tag] || trackedPlayerByTag[tag] || seedPlayerByTag[tag];
		const player = createRosterPlayerFromSeed_(tag, seed, source);
		subs.push(player);
		presentSet[tag] = true;
		added++;
		setMembershipActive(tag);
	}
	subs.sort(compareByOrderingRule_);

	roster.main = main;
	roster.subs = subs;
	roster.missing = missing;
	const dedupeResult = dedupeRosterSectionsByTag_(roster);
	if (dedupeResult.changed) {
		Logger.log(
			"applyRegularWarRosterPoolSync_ deduped roster '%s': removed %s cross-section duplicate(s). %s",
			rosterId,
			dedupeResult.removedCount,
			summarizeRosterSectionDedupe_(dedupeResult, 6),
		);
	}

	const projectedFinalTagSet = buildRosterPublicLineupProjectionTagSet_(roster);
	const finalTagSet = buildHistoryRetentionTagSet_(buildRosterPoolTagSet_(roster), roster.warPerformance, regularWar, nowText, projectedFinalTagSet);
	const byTagKeys = Object.keys(byTag);
	for (let i = 0; i < byTagKeys.length; i++) {
		const tag = normalizeTag_(byTagKeys[i]);
		if (!tag || finalTagSet[tag]) continue;
		delete byTag[byTagKeys[i]];
	}
	const membershipKeys = Object.keys(membershipByTag);
	for (let i = 0; i < membershipKeys.length; i++) {
		const tag = normalizeTag_(membershipKeys[i]);
		if (!tag || finalTagSet[tag]) continue;
		delete membershipByTag[membershipKeys[i]];
	}

	if (added > 0 || movedToMissing > 0 || restored > 0 || removed > 0 || dedupeResult.changed) {
		clearRosterBenchSuggestions_(roster);
	}

	return {
		mode: "regularWar",
		added: added,
		removed: removed,
		removedCrossOwned: removedCrossOwned,
		updated: updated,
		movedToMissing: movedToMissing,
		restored: restored,
		retainedMissing: retainedMissing,
		sourceUsed: "members",
	};
}

// Build CWL lineup unavailable noop result.
function buildCwlLineupUnavailableNoopResult_(rosterRaw, unavailableReasonRaw) {
	const roster = rosterRaw && typeof rosterRaw === "object" ? rosterRaw : {};
	const result = {
		mode: "cwl",
		activeSet: Array.isArray(roster.main) ? roster.main.length : 0,
		benched: Array.isArray(roster.subs) ? roster.subs.length : 0,
		updated: 0,
		message: "no current CWL war found",
	};
	const unavailableReason = String(unavailableReasonRaw == null ? "" : unavailableReasonRaw).trim();
	if (unavailableReason) result.unavailableReason = unavailableReason;
	return result;
}

// Build CWL stats unavailable noop result.
function buildCwlStatsUnavailableNoopResult_(unavailableReasonRaw, messageRaw) {
	const unavailableReason = String(unavailableReasonRaw == null ? "" : unavailableReasonRaw).trim();
	const message = String(messageRaw == null ? "" : messageRaw).trim() || "CWL unavailable; stats unchanged";
	const result = {
		mode: "cwl",
		warsProcessed: 0,
		playersTracked: 0,
		cwlUnavailable: true,
		statsUnchanged: true,
		message: message,
	};
	if (unavailableReason) result.unavailableReason = unavailableReason;
	return result;
}

function mergeFilteredCwlAggregateByTag_(destRaw, srcRaw, tagSetRaw) {
	const dest = destRaw && typeof destRaw === "object" ? destRaw : {};
	const src = srcRaw && typeof srcRaw === "object" ? srcRaw : {};
	const tagSet = tagSetRaw && typeof tagSetRaw === "object" ? tagSetRaw : {};
	const useFilter = Object.keys(tagSet).length > 0;
	const tags = Object.keys(src);
	for (let i = 0; i < tags.length; i++) {
		const tag = normalizeTag_(tags[i]);
		if (!tag || (useFilter && !tagSet[tag])) continue;
		if (!dest[tag]) dest[tag] = createEmptyCwlStatEntry_();
		mergeCwlStatEntry_(dest[tag], src[tags[i]]);
	}
	return dest;
}

function filterWarPerformanceStatsByTag_(statsByTagRaw, tagSetRaw) {
	const statsByTag = statsByTagRaw && typeof statsByTagRaw === "object" ? statsByTagRaw : {};
	const tagSet = tagSetRaw && typeof tagSetRaw === "object" ? tagSetRaw : {};
	const useFilter = Object.keys(tagSet).length > 0;
	const out = {};
	const tags = Object.keys(statsByTag);
	for (let i = 0; i < tags.length; i++) {
		const tag = normalizeTag_(tags[i]);
		if (!tag || (useFilter && !tagSet[tag])) continue;
		out[tag] = sanitizeWarPerformanceStatsEntry_(statsByTag[tags[i]]);
	}
	return out;
}

// Apply only settled coordinator contributions to the durable per-roster and
// canonical player-war histories. This is intentionally independent of the
// roster's display mode so a live CWL event can be captured while the roster
// continues to show and refresh its regular-war panels.
function captureSettledCwlHistoryFromCoordinatorView_(warPerformanceRaw, cwlViewRaw, ctxRaw, trackedHistoryTagSetRaw, nowIsoRaw) {
	const warPerformance = warPerformanceRaw && typeof warPerformanceRaw === "object" ? warPerformanceRaw : null;
	const cwlView = cwlViewRaw && typeof cwlViewRaw === "object" ? cwlViewRaw : {};
	const ctx = ctxRaw && typeof ctxRaw === "object" ? ctxRaw : {};
	const trackedHistoryTagSet = trackedHistoryTagSetRaw && typeof trackedHistoryTagSetRaw === "object" ? trackedHistoryTagSetRaw : {};
	const nowIso = String(nowIsoRaw || new Date().toISOString());
	const contributions = Array.isArray(cwlView.contributions) ? cwlView.contributions : [];
	const result = {
		settledWarsSeen: 0,
		finalizedCwlWars: 0,
	};
	if (!warPerformance) return result;

	for (let i = 0; i < contributions.length; i++) {
		const contribution = contributions[i] && typeof contributions[i] === "object" ? contributions[i] : {};
		const warTag = normalizeTag_(contribution.warTag);
		if (!warTag || String(contribution.status || "") !== "settled") continue;
		result.settledWarsSeen++;
		const filteredStats = filterWarPerformanceStatsByTag_(contribution.historyStatsByTag, trackedHistoryTagSet);
		const applied = applyWarSnapshotToLongTermAggregate_(
			warPerformance,
			"cwl",
			warTag,
			filteredStats,
			nowIso,
			"cwlRuntimeSettled",
			"cwlRuntimeSettled",
			false,
			null,
			{ endTime: contribution.endTime },
		);
		if (applied && applied.applied && typeof emitPlayerWarEventCandidate_ === "function") {
			emitPlayerWarEventCandidate_(
				buildCwlPlayerWarCandidate_(filteredStats, warTag, ctx.clanTag, ctx.rosterId, {
					season: cwlView.season,
					startTime: contribution.startTime,
					endTime: contribution.endTime,
					observedAt: nowIso,
					source: "cwlRuntimeSettled",
				}),
			);
		}
		if (applied && applied.applied) result.finalizedCwlWars++;
	}
	return result;
}

function refreshCwlStatsFromCoordinatorView_(ctxRaw, cwlViewRaw, optionsRaw, nowIsoRaw) {
	const ctx = ctxRaw && typeof ctxRaw === "object" ? ctxRaw : {};
	const cwlView = cwlViewRaw && typeof cwlViewRaw === "object" ? cwlViewRaw : {};
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const nowIso = String(nowIsoRaw || new Date().toISOString());
	const contributions = Array.isArray(cwlView.contributions) ? cwlView.contributions : [];
	if (!contributions.length && !Object.keys(cwlView.aggregateByTag || {}).length) {
		const outRosterData = finalizeRefreshStepRosterDataForReturn_(ctx.rosterData, options, "refresh step");
		return {
			ok: true,
			rosterData: outRosterData,
			result: buildCwlStatsUnavailableNoopResult_(String(cwlView.unavailableReason || "noUsableWars")),
		};
	}
	const warPerformance = prepareWarPerformanceForRefresh_(ctx.roster, nowIso);
	ensureCwlPreSeasonBaselineForSeason_(
		warPerformance,
		typeof cwlView.season === "string" ? cwlView.season : "",
		ctx.roster.cwlStats,
		nowIso,
	);
	const statsTrackedTagSet = buildRosterStatsTrackedTagSet_(ctx.roster);
	const trackedHistoryTagSet = buildTrackedWarHistoryTagSet_(ctx.roster, warPerformance, nowIso);
	const byTag = {};
	mergeFilteredCwlAggregateByTag_(byTag, cwlView.aggregateByTag, statsTrackedTagSet);
	const cwlHistoryCapture = captureSettledCwlHistoryFromCoordinatorView_(
		warPerformance,
		cwlView,
		ctx,
		trackedHistoryTagSet,
		nowIso,
	);
	const cwlCurrentWar = sanitizeCwlCurrentWar_(cwlView.currentWar);
	const attackDays = contributions.map((contribution) => buildCwlAttackDay_(
		contribution.roundIndex, contribution.warTag, contribution.state, contribution.aggregateByTag, statsTrackedTagSet,
		contribution.verifiedEndedAt,
	)).filter(Boolean);
	if (cwlCurrentWar && !attackDays.some((day) => day.warTag === cwlCurrentWar.warTag)) {
		const lineup = {};
		const members = Array.isArray(cwlView.currentWar.members) ? cwlView.currentWar.members : [];
		members.forEach((member) => { const tag = normalizeTag_(member && member.tag); if (tag) lineup[tag] = {}; });
		const day = buildCwlAttackDay_(cwlCurrentWar.roundIndex, cwlCurrentWar.warTag, cwlCurrentWar.state, lineup, statsTrackedTagSet);
		if (day && members.length) attackDays.push(day);
	}
	ctx.roster.cwlStats = {
		lastRefreshedAt:
			cwlView.freshness && typeof cwlView.freshness.dataSuccessAt === "string" && cwlView.freshness.dataSuccessAt
				? cwlView.freshness.dataSuccessAt
				: nowIso,
		season: typeof cwlView.season === "string" ? cwlView.season : "",
		byTag: byTag,
		attackDays: sanitizeCwlAttackDays_(attackDays, statsTrackedTagSet),
	};
	if (cwlCurrentWar) ctx.roster.cwlStats.currentWar = cwlCurrentWar;
	ctx.roster.cwlStats.reminderWar = sanitizeAttackReminderWarSnapshot_(cwlView.reminderWar);
	warPerformance.lastRefreshedAt = nowIso;
	ctx.roster.warPerformance = warPerformance;
	clearRosterBenchSuggestions_(ctx.roster);
	const outRosterData = finalizeRefreshStepRosterDataForReturn_(ctx.rosterData, options, "refresh step");
	return {
		ok: true,
		rosterData: outRosterData,
		result: {
			mode: "cwl",
			source: "cwlRuntime",
			warsProcessed: contributions.length,
			playersTracked: Object.keys(byTag).length,
			finalizedCwlWars: cwlHistoryCapture.finalizedCwlWars,
			discoveryIncomplete: !!(cwlView.freshness && cwlView.freshness.discoveryIncomplete),
		},
	};
}

// Find current CWL war for clan.
function findCurrentCwlWarForClan_(clanTagRaw, warTagsRaw, optionsRaw) {
	const clanTag = normalizeTag_(clanTagRaw);
	const warTags = Array.isArray(warTagsRaw) ? warTagsRaw : [];
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const prefetchedCwlWarRawByTag = options.prefetchedCwlWarRawByTag && typeof options.prefetchedCwlWarRawByTag === "object" ? options.prefetchedCwlWarRawByTag : {};
	const prefetchedCwlWarErrorByTag = options.prefetchedCwlWarErrorByTag && typeof options.prefetchedCwlWarErrorByTag === "object" ? options.prefetchedCwlWarErrorByTag : {};
	const autoRefreshSnapshotMode = isAutoRefreshSnapshotMode_(options);
	for (let i = 0; i < warTags.length; i++) {
		const warTag = normalizeTag_(warTags[i]);
		if (!warTag || warTag === "#0") continue;

		let war = null;
		if (Object.prototype.hasOwnProperty.call(prefetchedCwlWarErrorByTag, warTag)) {
			const prefetchedErr = prefetchedCwlWarErrorByTag[warTag];
			if (prefetchedErr && Number(prefetchedErr.statusCode) === 404) continue;
			throw prefetchedErr;
		}
		if (Object.prototype.hasOwnProperty.call(prefetchedCwlWarRawByTag, warTag)) {
			war = prefetchedCwlWarRawByTag[warTag];
		} else if (autoRefreshSnapshotMode) {
			throw buildAutoRefreshSnapshotMissError_("cwlWar", warTag, "findCurrentCwlWarForClan");
		} else {
			try {
				war = cocFetch_("/clanwarleagues/wars/" + encodeTagForPath_(warTag));
			} catch (err) {
				if (err && Number(err.statusCode) === 404) continue;
				throw err;
			}
		}
		if (!war || typeof war !== "object" || Array.isArray(war)) {
			throw new Error("Invalid CWL war payload for war tag " + warTag + ".");
		}
		const state = normalizeWarState_(war && war.state);
		if (state !== "preparation" && state !== "inwar") continue;

		const side = pickWarSideForClan_(war, clanTag);
		if (!side) continue;

		return {
			warTag: warTag,
			warState: state,
			members: mapApiMembers_(side.members),
		};
	}
	return null;
}

// Apply today lineup sync.
function applyTodayLineupSync_(roster, participantsRaw) {
	const main = Array.isArray(roster && roster.main) ? roster.main : [];
	const subs = Array.isArray(roster && roster.subs) ? roster.subs : [];
	const missing = Array.isArray(roster && roster.missing) ? roster.missing : [];
	const rosterPool = main.concat(subs).concat(missing);
	const beforeMainOrder = main.map((player) => normalizeTag_(player && player.tag)).filter((tag) => tag);
	const beforeSubsOrder = subs.map((player) => normalizeTag_(player && player.tag)).filter((tag) => tag);
	const beforeMissingOrder = missing.map((player) => normalizeTag_(player && player.tag)).filter((tag) => tag);

	const poolByTag = {};
	const poolTagsInOrder = [];
	for (let i = 0; i < rosterPool.length; i++) {
		const p = rosterPool[i] && typeof rosterPool[i] === "object" ? rosterPool[i] : {};
		const tag = normalizeTag_(p.tag);
		if (!tag || poolByTag[tag]) continue;
		poolByTag[tag] = p;
		poolTagsInOrder.push(tag);
	}

	const participantsAll = mapApiMembers_(participantsRaw);
	const participantsByTag = {};
	for (let i = 0; i < participantsAll.length; i++) {
		participantsByTag[participantsAll[i].tag] = participantsAll[i];
	}

	const participantsFiltered = participantsAll.filter((m) => !!poolByTag[m.tag]);
	const hasAnyMapPosition = participantsFiltered.some((m) => typeof m.mapPosition === "number" && isFinite(m.mapPosition));

	let orderedParticipantTags = [];
	if (hasAnyMapPosition) {
		const sorted = participantsFiltered.slice().sort((a, b) => {
			const aPos = typeof a.mapPosition === "number" && isFinite(a.mapPosition) ? a.mapPosition : Number.MAX_SAFE_INTEGER;
			const bPos = typeof b.mapPosition === "number" && isFinite(b.mapPosition) ? b.mapPosition : Number.MAX_SAFE_INTEGER;
			if (aPos !== bPos) return aPos - bPos;
			return compareByOrderingRule_(a, b);
		});
		orderedParticipantTags = sorted.map((x) => x.tag);
	} else {
		const wantedSet = {};
		for (let i = 0; i < participantsFiltered.length; i++) wantedSet[participantsFiltered[i].tag] = true;

		const ordered = [];
		for (let i = 0; i < poolTagsInOrder.length; i++) {
			const tag = poolTagsInOrder[i];
			if (wantedSet[tag]) ordered.push(tag);
		}

		const orderedSet = {};
		for (let i = 0; i < ordered.length; i++) orderedSet[ordered[i]] = true;
		const unplaced = participantsFiltered
			.filter((p) => !orderedSet[p.tag])
			.sort(compareByOrderingRule_)
			.map((p) => p.tag);

		orderedParticipantTags = ordered.concat(unplaced);
	}

	let updated = 0;
	for (let i = 0; i < orderedParticipantTags.length; i++) {
		const tag = orderedParticipantTags[i];
		const player = poolByTag[tag];
		const src = participantsByTag[tag];
		if (!player || !src) continue;

		let changed = false;
		if (src.name && src.name !== player.name) {
			player.name = src.name;
			changed = true;
		}
		if (typeof src.th === "number" && isFinite(src.th) && src.th > 0 && src.th !== player.th) {
			player.th = src.th;
			changed = true;
		}
		if (changed) updated++;
	}

	const participantSet = {};
	for (let i = 0; i < orderedParticipantTags.length; i++) participantSet[orderedParticipantTags[i]] = true;
	const nonParticipantTags = poolTagsInOrder.filter((tag) => !participantSet[tag]);
	const nonSet = {};
	for (let i = 0; i < nonParticipantTags.length; i++) nonSet[nonParticipantTags[i]] = true;
	const missingTagSet = {};
	for (let i = 0; i < missing.length; i++) {
		const tag = normalizeTag_(missing[i] && missing[i].tag);
		if (!tag) continue;
		missingTagSet[tag] = true;
	}

	const subsOrderedTags = [];
	for (let i = 0; i < subs.length; i++) {
		const tag = normalizeTag_(subs[i] && subs[i].tag);
		if (tag && nonSet[tag] && !missingTagSet[tag]) subsOrderedTags.push(tag);
	}
	const subsOrderedSet = {};
	for (let i = 0; i < subsOrderedTags.length; i++) subsOrderedSet[subsOrderedTags[i]] = true;

	for (let i = 0; i < main.length; i++) {
		const tag = normalizeTag_(main[i] && main[i].tag);
		if (tag && nonSet[tag] && !subsOrderedSet[tag] && !missingTagSet[tag]) {
			subsOrderedTags.push(tag);
			subsOrderedSet[tag] = true;
		}
	}

	const remainder = nonParticipantTags
		.filter((tag) => !subsOrderedSet[tag] && !missingTagSet[tag])
		.map((tag) => poolByTag[tag])
		.sort(compareByOrderingRule_)
		.map((p) => normalizeTag_(p && p.tag));
	for (let i = 0; i < remainder.length; i++) subsOrderedTags.push(remainder[i]);
	const missingOrderedTags = [];
	for (let i = 0; i < missing.length; i++) {
		const tag = normalizeTag_(missing[i] && missing[i].tag);
		if (!tag || !nonSet[tag]) continue;
		missingOrderedTags.push(tag);
	}

	roster.main = orderedParticipantTags.map((tag) => poolByTag[tag]).filter(Boolean);
	roster.subs = subsOrderedTags.map((tag) => poolByTag[tag]).filter(Boolean);
	roster.missing = missingOrderedTags.map((tag) => poolByTag[tag]).filter(Boolean);
	const dedupeResult = dedupeRosterSectionsByTag_(roster);
	if (dedupeResult.changed) {
		const rosterId = String((roster && roster.id) || "").trim() || "unknown";
		Logger.log(
			"applyTodayLineupSync_ deduped roster '%s': removed %s cross-section duplicate(s). %s",
			rosterId,
			dedupeResult.removedCount,
			summarizeRosterSectionDedupe_(dedupeResult, 6),
		);
	}

	const afterMainOrder = roster.main.map((player) => normalizeTag_(player && player.tag)).filter((tag) => tag);
	const afterSubsOrder = roster.subs.map((player) => normalizeTag_(player && player.tag)).filter((tag) => tag);
	const afterMissingOrder = roster.missing.map((player) => normalizeTag_(player && player.tag)).filter((tag) => tag);
	if (
		beforeMainOrder.join("|") !== afterMainOrder.join("|") ||
		beforeSubsOrder.join("|") !== afterSubsOrder.join("|") ||
		beforeMissingOrder.join("|") !== afterMissingOrder.join("|") ||
		updated > 0 ||
		dedupeResult.changed
	) {
		clearRosterBenchSuggestions_(roster);
	}

	return {
		activeSet: roster.main.length,
		benched: roster.subs.length,
		updated: updated,
	};
}

// Sync clan roster pool core.
function syncClanRosterPoolCore_(rosterData, rosterId, optionsRaw) {
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const ctx = findRosterForClanSync_(rosterData, rosterId, options);
	const ownershipSnapshot =
		options.ownershipSnapshot && typeof options.ownershipSnapshot === "object"
			? options.ownershipSnapshot
			: buildLiveRosterOwnershipSnapshot_(ctx.rosterData, { recordMetrics: false });
	const nowIso = new Date().toISOString();
	let result = null;
	const source = resolveRosterPoolSource_(ctx.clanTag, ctx.rosterId, ownershipSnapshot);
	if (ctx.trackingMode === "regularWar") {
		result = applyRegularWarRosterPoolSync_(ctx.rosterData, ctx.roster, source.members, nowIso, ownershipSnapshot);
	} else {
		result = applyRosterPoolSync_(ctx.rosterData, ctx.roster, source.members, source.sourceUsed, ownershipSnapshot, nowIso);
		updateCwlRosterMembership_(ctx.roster, "clanMembers", sanitizeCwlMemberSnapshot_({ observedAt: nowIso, players: source.members }));
	}
	if (ctx.trackingMode === "cwl" && isCwlPreparationActive_(ctx.roster)) {
		const tagsToLockAsNewJoiners = result && typeof result === "object"
			? (Array.isArray(result.newJoinerTags) ? result.newJoinerTags : result.addedTags)
			: [];
		const lockedOutNewJoiners = lockNewCwlPreparationJoinersAsSubs_(ctx.roster, tagsToLockAsNewJoiners);
		const prepSummary = reconcileCwlPreparationAssignments_(ctx.roster);
		if (result && typeof result === "object") {
			result.cwlPreparation = prepSummary;
			if (lockedOutNewJoiners > 0) result.cwlPreparationNewJoinersLockedOut = lockedOutNewJoiners;
		}
	}
	updateWarPerformanceMembership_(ctx.roster, nowIso);
	const outRosterData = finalizeRefreshStepRosterDataForReturn_(ctx.rosterData, options, "sync clan roster pool");
	return { ok: true, rosterData: outRosterData, result: result };
}

// Sync clan today lineup core.
function syncClanTodayLineupCore_(rosterData, rosterId, optionsRaw) {
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const ctx = findRosterForClanSync_(rosterData, rosterId, options);
	const nowIso = new Date().toISOString();
	const prefetchedCurrentRegularWarByClanTag =
		options.prefetchedCurrentRegularWarByClanTag && typeof options.prefetchedCurrentRegularWarByClanTag === "object" ? options.prefetchedCurrentRegularWarByClanTag : {};
	const prefetchedRegularWarErrorByClanTag =
		options.prefetchedRegularWarErrorByClanTag && typeof options.prefetchedRegularWarErrorByClanTag === "object" ? options.prefetchedRegularWarErrorByClanTag : {};
	const prefetchedLeaguegroupRawByClanTag =
		options.prefetchedLeaguegroupRawByClanTag && typeof options.prefetchedLeaguegroupRawByClanTag === "object" ? options.prefetchedLeaguegroupRawByClanTag : {};
	const prefetchedLeaguegroupErrorByClanTag =
		options.prefetchedLeaguegroupErrorByClanTag && typeof options.prefetchedLeaguegroupErrorByClanTag === "object" ? options.prefetchedLeaguegroupErrorByClanTag : {};
	const prefetchedCwlWarRawByTag = options.prefetchedCwlWarRawByTag && typeof options.prefetchedCwlWarRawByTag === "object" ? options.prefetchedCwlWarRawByTag : {};
	const prefetchedCwlWarErrorByTag = options.prefetchedCwlWarErrorByTag && typeof options.prefetchedCwlWarErrorByTag === "object" ? options.prefetchedCwlWarErrorByTag : {};
	const autoRefreshSnapshotMode = isAutoRefreshSnapshotMode_(options);
	try {
	if (ctx.trackingMode === "cwl" && isCwlPreparationActive_(ctx.roster)) {
		setRosterPublicLineupProjectionInactive_(ctx.roster, {
			trackingMode: "cwl",
			source: "cwlPreparation",
			unavailableReason: "cwlPreparationBlocked",
			updatedAt: nowIso,
		});
		const prep = getRosterCwlPreparation_(ctx.roster);
		const outRosterData = finalizeRefreshStepRosterDataForReturn_(ctx.rosterData, options, "refresh step");
		return {
			ok: true,
			rosterData: outRosterData,
			result: {
				mode: "cwl",
				activeSet: Array.isArray(ctx.roster.main) ? ctx.roster.main.length : 0,
				benched: Array.isArray(ctx.roster.subs) ? ctx.roster.subs.length : 0,
				updated: 0,
				cwlPreparationBlocked: true,
				rosterSize: normalizePreparationRosterSize_(prep && prep.rosterSize, CWL_PREPARATION_MIN_ROSTER_SIZE),
				message: "CWL Preparation Mode active; live CWL lineup sync blocked",
			},
		};
	}
	if (ctx.trackingMode === "regularWar") {
		let currentWar = null;
		if (Object.prototype.hasOwnProperty.call(prefetchedRegularWarErrorByClanTag, ctx.clanTag)) {
			throw prefetchedRegularWarErrorByClanTag[ctx.clanTag];
		}
		if (Object.prototype.hasOwnProperty.call(prefetchedCurrentRegularWarByClanTag, ctx.clanTag)) {
			currentWar = prefetchedCurrentRegularWarByClanTag[ctx.clanTag];
		} else if (autoRefreshSnapshotMode) {
			throw buildAutoRefreshSnapshotMissError_("currentWar", ctx.clanTag, "syncClanTodayLineupCore");
		} else {
			currentWar = fetchCurrentRegularWar_(ctx.clanTag);
		}
		const currentWarMeta = currentWar && currentWar.currentWarMeta && typeof currentWar.currentWarMeta === "object" ? currentWar.currentWarMeta : {};
		const unavailableReason = String((currentWarMeta && currentWarMeta.unavailableReason) || "").trim();
		if (unavailableReason === "privateWarLog") {
			markRosterPublicLineupProjectionStale_(ctx.roster, {
				unavailableReason: "privateWarLog",
				updatedAt: nowIso,
			});
			const previousRegularWar = ctx.roster.regularWar && typeof ctx.roster.regularWar === "object" ? ctx.roster.regularWar : {};
			const previousCurrentWar = sanitizeRegularWarCurrentWar_(previousRegularWar.currentWar);
			const nextCurrentWar = Object.assign({}, previousCurrentWar);
			if (!nextCurrentWar.clanTag) nextCurrentWar.clanTag = ctx.clanTag;
			if (!nextCurrentWar.warKey || nextCurrentWar.warKey === "||") nextCurrentWar.warKey = normalizeTag_(ctx.clanTag) + "||";
			nextCurrentWar.available = false;
			nextCurrentWar.state = "notinwar";
			nextCurrentWar.unavailableReason = "privateWarLog";
			nextCurrentWar.statusMessage = "Live war data unavailable because the clan war log is private.";
			if (!ctx.roster.regularWar || typeof ctx.roster.regularWar !== "object") ctx.roster.regularWar = {};
			ctx.roster.regularWar.currentWar = nextCurrentWar;
			const outRosterData = finalizeRefreshStepRosterDataForReturn_(ctx.rosterData, options, "refresh step");
			return {
				ok: true,
				rosterData: outRosterData,
				result: {
					mode: "regularWar",
					activeSet: Array.isArray(ctx.roster.main) ? ctx.roster.main.length : 0,
					benched: Array.isArray(ctx.roster.subs) ? ctx.roster.subs.length : 0,
					missing: Array.isArray(ctx.roster.missing) ? ctx.roster.missing.length : 0,
					updated: 0,
					unavailableReason: "privateWarLog",
					message: "current war lineup unavailable: private war log",
				},
			};
		}
		const state = normalizeWarState_(currentWar && currentWar.state);
		const isLiveRegularWar = state === "preparation" || state === "inwar";
		if (!isLiveRegularWar) {
			setRosterPublicLineupProjectionInactive_(ctx.roster, {
				trackingMode: "regularWar",
				source: "regularWarCurrentWar",
				unavailableReason: "noCurrentWar",
				updatedAt: nowIso,
			});
			const outRosterData = finalizeRefreshStepRosterDataForReturn_(ctx.rosterData, options, "refresh step");
			return {
				ok: true,
				rosterData: outRosterData,
				result: {
					mode: "regularWar",
					activeSet: Array.isArray(ctx.roster.main) ? ctx.roster.main.length : 0,
					benched: Array.isArray(ctx.roster.subs) ? ctx.roster.subs.length : 0,
					missing: Array.isArray(ctx.roster.missing) ? ctx.roster.missing.length : 0,
					updated: 0,
					message: "no current regular war found",
				},
			};
		}
		setRosterPublicLineupProjection_(
			ctx.roster,
			buildRosterPublicLineupProjectionFromMembers_(ctx.rosterData, ctx.roster, currentWar.participants, {
				trackingMode: "regularWar",
				source: "regularWarCurrentWar",
				eventId: buildPlayerWarEventId_("regular", ctx.clanTag, getStableRegularWarKey_(currentWar, ctx.clanTag)),
				warIdentifier: getStableRegularWarKey_(currentWar, ctx.clanTag),
				warState: state,
				authoritative: true,
				lastAuthoritativeAt: nowIso,
				updatedAt: nowIso,
			}),
		);
		const result = applyTodayLineupSync_(ctx.roster, currentWar.participants);
		const outRosterData = finalizeRefreshStepRosterDataForReturn_(ctx.rosterData, options, "refresh step");
		return {
			ok: true,
			rosterData: outRosterData,
			result: {
				mode: "regularWar",
				activeSet: result.activeSet,
				benched: result.benched,
				missing: Array.isArray(ctx.roster.missing) ? ctx.roster.missing.length : 0,
				updated: result.updated,
				message: "",
			},
		};
	}

	const cwlCoordinatorView = typeof getCwlCoordinatorClanViewFromOptions_ === "function" ? getCwlCoordinatorClanViewFromOptions_(options, ctx.clanTag) : null;
	if (cwlCoordinatorView && typeof cwlCoordinatorView === "object") {
		updateCwlRosterMembership_(ctx.roster, "registration", sanitizeCwlRegistrationSnapshot_(cwlCoordinatorView.registration));
		const currentWar = cwlCoordinatorView.currentWar && typeof cwlCoordinatorView.currentWar === "object" ? cwlCoordinatorView.currentWar : null;
		const members = Array.isArray(currentWar && currentWar.members) ? currentWar.members : [];
		if (!currentWar || !members.length) {
			const discoveryIncomplete = !!(cwlCoordinatorView.freshness && cwlCoordinatorView.freshness.discoveryIncomplete);
			if (discoveryIncomplete) {
				markRosterPublicLineupProjectionStale_(ctx.roster, {
					unavailableReason: String(cwlCoordinatorView.unavailableReason || "cwlDiscoveryIncomplete"),
					updatedAt: nowIso,
				});
			} else {
				setRosterPublicLineupProjectionInactive_(ctx.roster, {
					trackingMode: "cwl",
					source: "cwlRuntime",
					unavailableReason: String(cwlCoordinatorView.unavailableReason || "authoritativeWarLifecycleComplete"),
					updatedAt: nowIso,
				});
			}
			const outRosterData = finalizeRefreshStepRosterDataForReturn_(ctx.rosterData, options, "refresh step");
			return {
				ok: true,
				rosterData: outRosterData,
				result: buildCwlLineupUnavailableNoopResult_(ctx.roster, String(cwlCoordinatorView.unavailableReason || "noUsableWars")),
			};
		}
		setRosterPublicLineupProjection_(
			ctx.roster,
			buildRosterPublicLineupProjectionFromMembers_(ctx.rosterData, ctx.roster, members, {
				trackingMode: "cwl",
				source: "cwlRuntime",
				season: cwlCoordinatorView.season,
				eventId: buildPlayerWarEventId_("cwl", ctx.clanTag, currentWar.warTag),
				warIdentifier: normalizeTag_(currentWar.warTag),
				warState: normalizeWarState_(currentWar.state || currentWar.warState),
				authoritative: true,
				lastAuthoritativeAt: nowIso,
				updatedAt: nowIso,
			}),
		);
		const result = applyTodayLineupSync_(ctx.roster, members);
		const outRosterData = finalizeRefreshStepRosterDataForReturn_(ctx.rosterData, options, "refresh step");
		return {
			ok: true,
			rosterData: outRosterData,
			result: Object.assign({ mode: "cwl", source: "cwlRuntime" }, result),
		};
	}

	let leaguegroup = null;
	try {
		if (Object.prototype.hasOwnProperty.call(prefetchedLeaguegroupErrorByClanTag, ctx.clanTag)) {
			throw prefetchedLeaguegroupErrorByClanTag[ctx.clanTag];
		}
		if (Object.prototype.hasOwnProperty.call(prefetchedLeaguegroupRawByClanTag, ctx.clanTag)) {
			leaguegroup = mapLeagueGroupDataForClan_(ctx.clanTag, prefetchedLeaguegroupRawByClanTag[ctx.clanTag]);
		} else if (autoRefreshSnapshotMode) {
			throw buildAutoRefreshSnapshotMissError_("leagueGroup", ctx.clanTag, "syncClanTodayLineupCore");
		} else {
			leaguegroup = fetchLeagueGroupData_(ctx.clanTag);
		}
	} catch (err) {
		if (err && Number(err.statusCode) === 404) {
			setRosterPublicLineupProjectionInactive_(ctx.roster, {
				trackingMode: "cwl",
				source: "cwlCurrentWar",
				unavailableReason: "leagueGroup404",
				updatedAt: nowIso,
			});
			const outRosterData = finalizeRefreshStepRosterDataForReturn_(ctx.rosterData, options, "refresh step");
			return {
				ok: true,
				rosterData: outRosterData,
				result: buildCwlLineupUnavailableNoopResult_(ctx.roster, "leagueGroup404"),
			};
		}
		throw err;
	}

	if (!leaguegroup || leaguegroup.isMalformed) {
		throw new Error("Invalid CWL league group payload.");
	}
	if (!leaguegroup.clanFound) {
		setRosterPublicLineupProjectionInactive_(ctx.roster, {
			trackingMode: "cwl",
			source: "cwlCurrentWar",
			unavailableReason: "clanNotInLeagueGroup",
			updatedAt: nowIso,
		});
		const outRosterData = finalizeRefreshStepRosterDataForReturn_(ctx.rosterData, options, "refresh step");
		return {
			ok: true,
			rosterData: outRosterData,
			result: buildCwlLineupUnavailableNoopResult_(ctx.roster, "clanNotInLeagueGroup"),
		};
	}
	updateCwlRosterMembership_(ctx.roster, "registration", getCwlRegistrationFromLeagueGroup_(leaguegroup, nowIso));
	if (!Array.isArray(leaguegroup.warTags) || !leaguegroup.warTags.length) {
		setRosterPublicLineupProjectionInactive_(ctx.roster, {
			trackingMode: "cwl",
			source: "cwlCurrentWar",
			unavailableReason: "noWarTags",
			updatedAt: nowIso,
		});
		const outRosterData = finalizeRefreshStepRosterDataForReturn_(ctx.rosterData, options, "refresh step");
		return {
			ok: true,
			rosterData: outRosterData,
			result: buildCwlLineupUnavailableNoopResult_(ctx.roster, "noWarTags"),
		};
	}

	const currentWar = findCurrentCwlWarForClan_(ctx.clanTag, leaguegroup.warTags, {
		prefetchedCwlWarRawByTag: prefetchedCwlWarRawByTag,
		prefetchedCwlWarErrorByTag: prefetchedCwlWarErrorByTag,
		autoRefreshSnapshotMode: autoRefreshSnapshotMode,
	});
	if (!currentWar) {
		setRosterPublicLineupProjectionInactive_(ctx.roster, {
			trackingMode: "cwl",
			source: "cwlCurrentWar",
			unavailableReason: "noUsableWars",
			updatedAt: nowIso,
		});
		const outRosterData = finalizeRefreshStepRosterDataForReturn_(ctx.rosterData, options, "refresh step");
		return {
			ok: true,
			rosterData: outRosterData,
			result: buildCwlLineupUnavailableNoopResult_(ctx.roster, "noUsableWars"),
		};
	}

	setRosterPublicLineupProjection_(
		ctx.roster,
		buildRosterPublicLineupProjectionFromMembers_(ctx.rosterData, ctx.roster, currentWar.members, {
			trackingMode: "cwl",
			source: "cwlCurrentWar",
			season: leaguegroup.season,
			eventId: buildPlayerWarEventId_("cwl", ctx.clanTag, currentWar.warTag),
			warIdentifier: normalizeTag_(currentWar.warTag),
			warState: normalizeWarState_(currentWar.state || currentWar.warState),
			authoritative: true,
			lastAuthoritativeAt: nowIso,
			updatedAt: nowIso,
		}),
	);
	const result = applyTodayLineupSync_(ctx.roster, currentWar.members);
	const outRosterData = finalizeRefreshStepRosterDataForReturn_(ctx.rosterData, options, "refresh step");
	return {
		ok: true,
		rosterData: outRosterData,
		result: Object.assign({ mode: "cwl" }, result),
	};
	} catch (err) {
		const mode = ctx.trackingMode === "regularWar" ? "regularWar" : "cwl";
		const source = mode === "regularWar" ? "regularWarCurrentWar" : "cwlCurrentWar";
		const failureMessage = errorMessage_(err);
		Logger.log("syncClanTodayLineupCore unexpected failure rosterId=%s mode=%s error=%s", ctx.rosterId, mode, failureMessage);
		markRosterPublicLineupProjectionStale_(ctx.roster, {
			unavailableReason: "syncFailed",
			updatedAt: nowIso,
		});
		const outRosterData = finalizeRefreshStepRosterDataForReturn_(ctx.rosterData, options, "refresh step");
		return {
			ok: false,
			rosterData: outRosterData,
			result: {
				mode: mode,
				activeSet: Array.isArray(ctx.roster.main) ? ctx.roster.main.length : 0,
				benched: Array.isArray(ctx.roster.subs) ? ctx.roster.subs.length : 0,
				missing: Array.isArray(ctx.roster.missing) ? ctx.roster.missing.length : 0,
				updated: 0,
				unavailableReason: "syncFailed",
				message: "lineup sync failed: " + failureMessage,
			},
			error: {
				step: "syncClanTodayLineup",
				code: "lineupSyncUnexpectedFailure",
				message: failureMessage,
			},
		};
	}
}

// Refresh CWL stats core.
function refreshCwlStatsCore_(rosterData, rosterId, optionsRaw) {
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const ctx = findRosterForClanSync_(rosterData, rosterId, options);
	const prefetchedLeaguegroupRawByClanTag =
		options.prefetchedLeaguegroupRawByClanTag && typeof options.prefetchedLeaguegroupRawByClanTag === "object" ? options.prefetchedLeaguegroupRawByClanTag : {};
	const prefetchedLeaguegroupErrorByClanTag =
		options.prefetchedLeaguegroupErrorByClanTag && typeof options.prefetchedLeaguegroupErrorByClanTag === "object" ? options.prefetchedLeaguegroupErrorByClanTag : {};
	const prefetchedCwlWarRawByTag = options.prefetchedCwlWarRawByTag && typeof options.prefetchedCwlWarRawByTag === "object" ? options.prefetchedCwlWarRawByTag : {};
	const prefetchedCwlWarErrorByTag = options.prefetchedCwlWarErrorByTag && typeof options.prefetchedCwlWarErrorByTag === "object" ? options.prefetchedCwlWarErrorByTag : {};
	const autoRefreshSnapshotMode = isAutoRefreshSnapshotMode_(options);
	const nowIso = new Date().toISOString();
	const cwlCoordinatorView = typeof getCwlCoordinatorClanViewFromOptions_ === "function" ? getCwlCoordinatorClanViewFromOptions_(options, ctx.clanTag) : null;
	if (cwlCoordinatorView && typeof cwlCoordinatorView === "object") {
		return refreshCwlStatsFromCoordinatorView_(ctx, cwlCoordinatorView, options, nowIso);
	}
	let leaguegroup = null;
	try {
		if (Object.prototype.hasOwnProperty.call(prefetchedLeaguegroupErrorByClanTag, ctx.clanTag)) {
			throw prefetchedLeaguegroupErrorByClanTag[ctx.clanTag];
		}
		if (Object.prototype.hasOwnProperty.call(prefetchedLeaguegroupRawByClanTag, ctx.clanTag)) {
			leaguegroup = prefetchedLeaguegroupRawByClanTag[ctx.clanTag];
		} else if (autoRefreshSnapshotMode) {
			throw buildAutoRefreshSnapshotMissError_("leagueGroup", ctx.clanTag, "refreshCwlStatsCore");
		} else {
			leaguegroup = cocFetch_("/clans/" + encodeTagForPath_(ctx.clanTag) + "/currentwar/leaguegroup");
		}
	} catch (err) {
		if (err && Number(err.statusCode) === 404) {
			const outRosterData = finalizeRefreshStepRosterDataForReturn_(ctx.rosterData, options, "refresh step");
			return {
				ok: true,
				rosterData: outRosterData,
				result: buildCwlStatsUnavailableNoopResult_("leagueGroup404"),
			};
		}
		throw err;
	}

	const isMalformedLeaguegroup =
		!leaguegroup ||
		typeof leaguegroup !== "object" ||
		Array.isArray(leaguegroup) ||
		!Array.isArray(leaguegroup.clans) ||
		!Array.isArray(leaguegroup.rounds);
	if (isMalformedLeaguegroup) {
		throw new Error("Invalid CWL league group payload.");
	}

	const warTags = extractLeagueGroupWarTags_(leaguegroup);
	if (!leagueGroupContainsClan_(leaguegroup, ctx.clanTag)) {
		const outRosterData = finalizeRefreshStepRosterDataForReturn_(ctx.rosterData, options, "refresh step");
		return {
			ok: true,
			rosterData: outRosterData,
			result: buildCwlStatsUnavailableNoopResult_("clanNotInLeagueGroup"),
		};
	}
	if (!warTags.length) {
		const outRosterData = finalizeRefreshStepRosterDataForReturn_(ctx.rosterData, options, "refresh step");
		return {
			ok: true,
			rosterData: outRosterData,
			result: buildCwlStatsUnavailableNoopResult_("noWarTags"),
		};
	}

	const usableWars = [];
	let preparationWar = null;
	let sawWarTag404 = false;
	const roundIndexByWarTag = {};
	leaguegroup.rounds.forEach((round, roundIndex) => {
		const tags = Array.isArray(round && round.warTags) ? round.warTags : [];
		tags.forEach((tag) => { roundIndexByWarTag[normalizeTag_(tag)] = roundIndex; });
	});
	for (let i = 0; i < warTags.length; i++) {
		const warTag = warTags[i];
		let war = null;
		if (Object.prototype.hasOwnProperty.call(prefetchedCwlWarErrorByTag, warTag)) {
			const prefetchedErr = prefetchedCwlWarErrorByTag[warTag];
			if (prefetchedErr && Number(prefetchedErr.statusCode) === 404) {
				sawWarTag404 = true;
				continue;
			}
			throw prefetchedErr;
		}
		if (Object.prototype.hasOwnProperty.call(prefetchedCwlWarRawByTag, warTag)) {
			war = prefetchedCwlWarRawByTag[warTag];
		} else if (autoRefreshSnapshotMode) {
			throw buildAutoRefreshSnapshotMissError_("cwlWar", warTag, "refreshCwlStatsCore");
		} else {
			try {
				war = cocFetch_("/clanwarleagues/wars/" + encodeTagForPath_(warTag));
			} catch (err) {
				if (err && Number(err.statusCode) === 404) {
					sawWarTag404 = true;
					continue;
				}
				throw err;
			}
		}
		if (!war || typeof war !== "object" || Array.isArray(war)) {
			throw new Error("Invalid CWL war payload for war tag " + warTag + ".");
		}
		const warState = normalizeWarState_(war && war.state);
		if (warState !== "preparation" && warState !== "inwar" && warState !== "warended") continue;

		const side = pickWarSideForClan_(war, ctx.clanTag);
		if (!side) continue;
		if (warState === "preparation") {
			if (!preparationWar) preparationWar = { warTag: warTag, war: war, roundIndex: roundIndexByWarTag[warTag] };
			continue;
		}

		usableWars.push({
			warTag: warTag,
			war: war,
			warState: warState,
			roundIndex: roundIndexByWarTag[warTag],
		});
	}
	if (!usableWars.length && !preparationWar) {
		const outRosterData = finalizeRefreshStepRosterDataForReturn_(ctx.rosterData, options, "refresh step");
		return {
			ok: true,
			rosterData: outRosterData,
			result: buildCwlStatsUnavailableNoopResult_(sawWarTag404 ? "warTag404" : "noUsableWars"),
		};
	}

	const warPerformance = prepareWarPerformanceForRefresh_(ctx.roster, nowIso);
	ensureCwlPreSeasonBaselineForSeason_(
		warPerformance,
		typeof leaguegroup.season === "string" ? leaguegroup.season : "",
		ctx.roster.cwlStats,
		nowIso,
	);
	const statsTrackedTagSet = buildRosterStatsTrackedTagSet_(ctx.roster);
	const trackedHistoryTagSet = buildTrackedWarHistoryTagSet_(ctx.roster, warPerformance, nowIso);
	const byTag = {};
	let warsProcessed = 0;
	let finalizedCwlWars = 0;
	let cwlCurrentWar = preparationWar
		? buildCwlCurrentWarFromWar_(preparationWar.war, preparationWar.warTag, ctx.clanTag, preparationWar.roundIndex)
		: null;
	let reminderWar = null;
	const attackDays = [];
	if (preparationWar) attackDays.push(buildCwlAttackDay_(
		preparationWar.roundIndex, preparationWar.warTag, "preparation",
		buildCwlWarAggregateForClan_(preparationWar.war, ctx.clanTag, statsTrackedTagSet, preparationWar.warTag), statsTrackedTagSet,
	));

	for (let i = 0; i < usableWars.length; i++) {
		const warTag = usableWars[i].warTag;
		const war = usableWars[i].war;
		const warState = usableWars[i].warState;
		warsProcessed++;
		if (warState === "inwar" && (!cwlCurrentWar || cwlCurrentWar.state !== "inwar")) {
			cwlCurrentWar = buildCwlCurrentWarFromWar_(war, warTag, ctx.clanTag, usableWars[i].roundIndex);
			reminderWar = buildAttackReminderWarSnapshot_(war, ctx.clanTag, "cwl", warTag, war._warObservedAt);
		}
		if (warState === "warended") {
			const ingested = ingestCwlWarIntoWarPerformance_(
				warPerformance,
				war,
				warTag,
				ctx.clanTag,
				trackedHistoryTagSet,
				nowIso,
				"cwlRefreshWarEnded",
				{ season: leaguegroup.season, rosterId: ctx.rosterId },
			);
			if (ingested) finalizedCwlWars++;
		}

		const aggregate = buildCwlWarAggregateForClan_(war, ctx.clanTag, statsTrackedTagSet, warTag);
		mergeCwlAggregateByTag_(byTag, aggregate);
		const finalWar = warState === "warended" ? buildModerationFinalWarSnapshot_(war, ctx.clanTag, "cwl", warTag, nowIso) : null;
		attackDays.push(buildCwlAttackDay_(usableWars[i].roundIndex, warTag, warState, aggregate, statsTrackedTagSet, finalWar && finalWar.endTime));
	}

	ctx.roster.cwlStats = {
		lastRefreshedAt: nowIso,
		season: typeof leaguegroup.season === "string" ? leaguegroup.season : "",
		byTag: byTag,
		attackDays: sanitizeCwlAttackDays_(attackDays, statsTrackedTagSet),
	};
	if (cwlCurrentWar) ctx.roster.cwlStats.currentWar = cwlCurrentWar;
	ctx.roster.cwlStats.reminderWar = reminderWar;
	warPerformance.lastRefreshedAt = nowIso;
	ctx.roster.warPerformance = warPerformance;
	clearRosterBenchSuggestions_(ctx.roster);

	const outRosterData = finalizeRefreshStepRosterDataForReturn_(ctx.rosterData, options, "refresh step");
	return {
		ok: true,
		rosterData: outRosterData,
		result: {
			mode: "cwl",
			warsProcessed: warsProcessed,
			playersTracked: Object.keys(byTag).length,
			finalizedCwlWars: finalizedCwlWars,
		},
	};
}

// Refresh regular war stats core.
function refreshRegularWarStatsCore_(rosterData, rosterId, optionsRaw) {
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const ctx = findRosterForClanSync_(rosterData, rosterId, options);
	const prefetchedCurrentRegularWarByClanTag =
		options.prefetchedCurrentRegularWarByClanTag && typeof options.prefetchedCurrentRegularWarByClanTag === "object" ? options.prefetchedCurrentRegularWarByClanTag : {};
	const prefetchedRegularWarErrorByClanTag =
		options.prefetchedRegularWarErrorByClanTag && typeof options.prefetchedRegularWarErrorByClanTag === "object" ? options.prefetchedRegularWarErrorByClanTag : {};
	const prefetchedRegularWarLogByClanTag =
		options.prefetchedRegularWarLogByClanTag && typeof options.prefetchedRegularWarLogByClanTag === "object" ? options.prefetchedRegularWarLogByClanTag : {};
	const prefetchedRegularWarLogErrorByClanTag =
		options.prefetchedRegularWarLogErrorByClanTag && typeof options.prefetchedRegularWarLogErrorByClanTag === "object" ? options.prefetchedRegularWarLogErrorByClanTag : {};
	const autoRefreshSnapshotMode = isAutoRefreshSnapshotMode_(options);
	const nowIso = new Date().toISOString();

	const previousRegularWar = ctx.roster.regularWar && typeof ctx.roster.regularWar === "object" ? ctx.roster.regularWar : {};
	const previousByTag = previousRegularWar.byTag && typeof previousRegularWar.byTag === "object" ? previousRegularWar.byTag : {};
	const previousMembershipByTag = previousRegularWar.membershipByTag && typeof previousRegularWar.membershipByTag === "object" ? previousRegularWar.membershipByTag : {};
	const previousCurrentWarMeta = sanitizeRegularWarCurrentWar_(previousRegularWar.currentWar);

	const warPerformance = prepareWarPerformanceForRefresh_(ctx.roster, nowIso);
	const previousSnapshot = sanitizeRegularWarSnapshot_(warPerformance.lastRegularWarSnapshot);
	const lifecycle = sanitizeRegularWarLifecycleState_(warPerformance.regularWarLifecycle);
	warPerformance.regularWarLifecycle = lifecycle;
	const trackedTagSet = buildRosterStatsTrackedTagSet_(ctx.roster);
	const trackedTags = Object.keys(trackedTagSet);

	let currentWar = null;
	if (Object.prototype.hasOwnProperty.call(prefetchedRegularWarErrorByClanTag, ctx.clanTag)) {
		throw prefetchedRegularWarErrorByClanTag[ctx.clanTag];
	}
	if (Object.prototype.hasOwnProperty.call(prefetchedCurrentRegularWarByClanTag, ctx.clanTag)) {
		currentWar = prefetchedCurrentRegularWarByClanTag[ctx.clanTag];
	} else if (autoRefreshSnapshotMode) {
		throw buildAutoRefreshSnapshotMissError_("currentWar", ctx.clanTag, "refreshRegularWarStatsCore");
	} else {
		currentWar = fetchCurrentRegularWar_(ctx.clanTag);
	}
	const currentWarMetaBase = currentWar && currentWar.currentWarMeta && typeof currentWar.currentWarMeta === "object" ? currentWar.currentWarMeta : buildNoCurrentRegularWarResult_(ctx.clanTag).currentWarMeta;
	const fetchedCurrentWarMeta = sanitizeRegularWarCurrentWar_(Object.assign({}, currentWarMetaBase, { available: !!(currentWar && currentWar.available) }));
	const currentWarUnavailableReason = String(fetchedCurrentWarMeta.unavailableReason || "").trim();
	const isCurrentWarPrivate = currentWarUnavailableReason === "privateWarLog";
	const currentWarMeta = isCurrentWarPrivate ? Object.assign({}, previousCurrentWarMeta) : fetchedCurrentWarMeta;
	if (!currentWarMeta.clanTag) currentWarMeta.clanTag = ctx.clanTag;
	if (!currentWarMeta.warKey || currentWarMeta.warKey === "||") {
		currentWarMeta.warKey = getStableRegularWarKey_(currentWarMeta, ctx.clanTag);
	}
	if (!currentWarMeta.warKey || currentWarMeta.warKey === "||") currentWarMeta.warKey = normalizeTag_(ctx.clanTag) + "||";
	if (isCurrentWarPrivate) {
		currentWarMeta.available = false;
		currentWarMeta.state = "notinwar";
		currentWarMeta.unavailableReason = "privateWarLog";
		currentWarMeta.statusMessage = "Live war data unavailable because the clan war log is private.";
	} else {
		currentWarMeta.unavailableReason = "";
		currentWarMeta.statusMessage = "";
	}
	const currentWarState = normalizeWarState_((currentWar && currentWar.state) || currentWarMeta.state) || "notinwar";
	currentWarMeta.state = currentWarState;

	const trackedHistoryTagSet = buildTrackedWarHistoryTagSet_(ctx.roster, warPerformance, nowIso);
	const liveSnapshot = isCurrentWarPrivate ? null : buildRegularWarLiveSnapshot_(currentWar, ctx.clanTag, trackedHistoryTagSet, nowIso);
	const currentLiveWarKey = liveSnapshot && liveSnapshot.warMeta ? String(liveSnapshot.warMeta.warKey || "").trim() : "";
	const trackedWarKey = String(lifecycle.activeWarKey || (previousSnapshot && previousSnapshot.warMeta.warKey) || "").trim();
	const trackedResult = warPerformance.regularWarHistoryByKey[trackedWarKey];
	const currentHistory = warPerformance.regularWarHistoryByKey[currentLiveWarKey];
	const currentHasUncapturedResult = currentWarState === "warended" && currentLiveWarKey && !currentHistory?.moderationTiming &&
		warHasMemberLevelDataForClan_(currentWar, ctx.clanTag);
	const previousActiveWarKey = trackedResult?.authoritative ? "" : trackedWarKey;
	const sameTrackedLiveWar = !!(previousActiveWarKey && currentLiveWarKey && previousActiveWarKey === currentLiveWarKey);
	const finalizationDueNow = isRegularWarFinalizationDue_(lifecycle, nowIso);
	const allowRegularWarProvisionalFallback = options.allowRegularWarProvisionalFallback === true;
	const retryBudgetExhaustedWithoutDueAt =
		String(lifecycle.finalizationStatus || "") === "exhausted" && !String(lifecycle.finalizationDueAt || "").trim();
	const allowRetryAfterExhausted = options.allowRegularWarHistoryRepair === true;
	const skipAutomaticRetryAfterExhausted = retryBudgetExhaustedWithoutDueAt && !allowRetryAfterExhausted;
	if (skipAutomaticRetryAfterExhausted) {
		Logger.log(
			"regularWar finalization exhausted retry skipped rosterId=%s clanTag=%s previousActiveWarKey=%s finalizationStatus=%s reason=%s",
			ctx.rosterId,
			ctx.clanTag,
			previousActiveWarKey || "",
			String(lifecycle.finalizationStatus || ""),
			"retryBudgetExhaustedNoDueAt",
		);
	}
	if (isCurrentWarPrivate) {
		Logger.log(
			"refreshRegularWarStatsCore private-war-log rosterId=%s clanTag=%s previousActiveWarKey=%s",
			ctx.rosterId,
			ctx.clanTag,
			previousActiveWarKey || "",
		);
	}

	let finalization = { attempted: false, finalized: false, source: "", incomplete: false, reason: "" };
	// The live endpoint retains one war. Capture its finished lineup while it
	// is still available, even if an older tracked war could not be finalized.
	const shouldFinalizeCurrent = currentHasUncapturedResult &&
		(currentLiveWarKey !== previousActiveWarKey || !skipAutomaticRetryAfterExhausted);
	const finalizationWarKey = shouldFinalizeCurrent ? currentLiveWarKey : previousActiveWarKey;
	if (!isCurrentWarPrivate && (shouldFinalizeCurrent || (!skipAutomaticRetryAfterExhausted &&
		shouldFinalizePreviousRegularWar_(previousActiveWarKey, currentLiveWarKey || currentWarMeta.warKey, currentWarState)))) {
		finalization = tryFinalizePreviousRegularWar_({
			warPerformance: warPerformance,
			previousWarKey: finalizationWarKey,
			currentWar: currentWar,
			currentWarMeta: liveSnapshot && liveSnapshot.warMeta ? liveSnapshot.warMeta : currentWarMeta,
			previousSnapshot: shouldFinalizeCurrent ? liveSnapshot : previousSnapshot,
			clanTag: ctx.clanTag,
			trackedTagSet: trackedHistoryTagSet,
			nowIso: nowIso,
			allowProvisionalFallback: allowRegularWarProvisionalFallback &&
				!(sameTrackedLiveWar && currentWarState === "warended" && hasRegularWarFinalizationRetryBudget_(lifecycle)),
			prefetchedRegularWarLogByClanTag: prefetchedRegularWarLogByClanTag,
			prefetchedRegularWarLogErrorByClanTag: prefetchedRegularWarLogErrorByClanTag,
			autoRefreshSnapshotMode: autoRefreshSnapshotMode,
		});
	}
	const shouldAttemptRepair = options.allowRegularWarHistoryRepair !== false;
	const repairResult = shouldAttemptRepair
		? attemptRepairIncompleteRegularWarHistory_({
				warPerformance: warPerformance,
				clanTag: ctx.clanTag,
				trackedTagSet: trackedHistoryTagSet,
				nowIso: nowIso,
				prefetchedRegularWarLogByClanTag: prefetchedRegularWarLogByClanTag,
				prefetchedRegularWarLogErrorByClanTag: prefetchedRegularWarLogErrorByClanTag,
				autoRefreshSnapshotMode: autoRefreshSnapshotMode,
			})
		: {
				attemptedWarCount: 0,
				repairedWarCount: 0,
				warLogAvailable: false,
				warLogUnavailableReason: "",
				errorCount: 0,
				summary: summarizeRegularWarHistoryState_(warPerformance, nowIso),
			};

	const nextLifecycle = sanitizeRegularWarLifecycleState_(warPerformance.regularWarLifecycle);
	const pendingFinalizationWarKey =
		finalization && finalization.attempted && !finalization.finalized ? finalizationWarKey : "";
	const keepPendingFinalization = !!pendingFinalizationWarKey;
	const hasNewLiveWar =
		!!(liveSnapshot && currentWarState !== "warended" && currentLiveWarKey && currentLiveWarKey !== previousActiveWarKey);
	const keepExhaustedPendingFinalization = skipAutomaticRetryAfterExhausted && !!previousActiveWarKey && !hasNewLiveWar;
	const repairAttemptedWarCount = toNonNegativeInt_(repairResult && repairResult.attemptedWarCount);
	const repairedWarCount = toNonNegativeInt_(repairResult && repairResult.repairedWarCount);
	if (finalization && finalization.attempted) {
		Logger.log(
			"regularWar finalization rosterId=%s attempted=%s finalized=%s source=%s reason=%s incomplete=%s",
			ctx.rosterId,
			!!finalization.attempted,
			!!finalization.finalized,
			String(finalization.source || ""),
			String(finalization.reason || ""),
			!!finalization.incomplete,
		);
	}
	if (finalization && finalization.finalized && !finalization.incomplete) {
		Logger.log(
			"regularWar finalization authoritative success rosterId=%s warKey=%s source=%s",
			ctx.rosterId,
			finalizationWarKey || "",
			String(finalization.source || ""),
		);
	}
	if ((finalization && finalization.attempted) || repairAttemptedWarCount > 0 || repairedWarCount > 0 || keepPendingFinalization) {
		Logger.log(
			"refreshRegularWarStatsCore repair-path rosterId=%s clanTag=%s currentWarState=%s finalizationAttempted=%s finalized=%s finalizationSource=%s finalizationReason=%s finalizationIncomplete=%s repairAttemptedWarCount=%s repairedWarCount=%s keepPendingFinalization=%s",
			ctx.rosterId,
			ctx.clanTag,
			currentWarState,
			!!(finalization && finalization.attempted),
			!!(finalization && finalization.finalized),
			String((finalization && finalization.source) || ""),
			String((finalization && finalization.reason) || ""),
			!!(finalization && finalization.incomplete),
			repairAttemptedWarCount,
			repairedWarCount,
			keepPendingFinalization,
		);
	}
	if (keepPendingFinalization && !hasNewLiveWar) {
		nextLifecycle.activeWarKey = pendingFinalizationWarKey;
		nextLifecycle.activeWarState = "pendingfinalization";
		nextLifecycle.activeWarLastSeenAt = nowIso;
		if (liveSnapshot && currentLiveWarKey === pendingFinalizationWarKey) {
			warPerformance.lastRegularWarSnapshot = liveSnapshot;
			nextLifecycle.activeWarEndTime = String(liveSnapshot.warMeta && liveSnapshot.warMeta.endTime ? liveSnapshot.warMeta.endTime : nextLifecycle.activeWarEndTime || "");
		}
		if (finalizationDueNow || !nextLifecycle.finalizationDueAt) {
			const retryLifecycle = recordRegularWarFinalizationRetry_(nextLifecycle, nowIso, finalization.reason || "awaitingFinalData");
			nextLifecycle.finalizationStatus = retryLifecycle.finalizationStatus;
			nextLifecycle.finalizationDueAt = retryLifecycle.finalizationDueAt;
			nextLifecycle.finalizationAttemptCount = retryLifecycle.finalizationAttemptCount;
			nextLifecycle.lastFinalizationAttemptAt = retryLifecycle.lastFinalizationAttemptAt;
			nextLifecycle.lastFinalizationError = retryLifecycle.lastFinalizationError;
			Logger.log(
				"regularWar finalization retry scheduled rosterId=%s warKey=%s dueAt=%s reason=%s",
				ctx.rosterId,
				pendingFinalizationWarKey,
				String(nextLifecycle.finalizationDueAt || ""),
				String(finalization.reason || "awaitingFinalData"),
			);
			if (!nextLifecycle.finalizationDueAt) {
				Logger.log("regularWar finalization retry budget exhausted rosterId=%s warKey=%s", ctx.rosterId, pendingFinalizationWarKey);
			}
		}
	} else if (isCurrentWarPrivate) {
		nextLifecycle.activeWarKey = previousActiveWarKey || nextLifecycle.activeWarKey;
		nextLifecycle.activeWarState = nextLifecycle.activeWarState || "notinwar";
		nextLifecycle.activeWarLastSeenAt = nextLifecycle.activeWarLastSeenAt || nowIso;
	} else if (liveSnapshot && currentWarState !== "warended") {
		const liveWarKey = String(liveSnapshot.warMeta && liveSnapshot.warMeta.warKey ? liveSnapshot.warMeta.warKey : "");
		nextLifecycle.activeWarKey = liveWarKey;
		nextLifecycle.activeWarState = currentWarState;
		nextLifecycle.activeWarLastSeenAt = nowIso;
		nextLifecycle.activeWarEndTime = String(liveSnapshot.warMeta && liveSnapshot.warMeta.endTime ? liveSnapshot.warMeta.endTime : "");
		if (hasNewLiveWar) {
			const resetLifecycle = resetRegularWarFinalizationLifecycleForLiveWar_(nextLifecycle, liveSnapshot.warMeta);
			nextLifecycle.activeWarEndTime = resetLifecycle.activeWarEndTime;
			nextLifecycle.finalizationStatus = resetLifecycle.finalizationStatus;
			nextLifecycle.finalizationDueAt = resetLifecycle.finalizationDueAt;
			nextLifecycle.finalizationAttemptCount = resetLifecycle.finalizationAttemptCount;
			nextLifecycle.lastFinalizationAttemptAt = resetLifecycle.lastFinalizationAttemptAt;
			nextLifecycle.lastFinalizationError = resetLifecycle.lastFinalizationError;
		} else if (!nextLifecycle.finalizationDueAt && nextLifecycle.activeWarEndTime) {
			nextLifecycle.finalizationStatus = "tracking";
			nextLifecycle.finalizationDueAt = buildRegularWarFinalizationInitialDueAt_(nextLifecycle.activeWarEndTime);
		} else if (finalizationDueNow) {
			const retryLifecycle = recordRegularWarFinalizationRetry_(nextLifecycle, nowIso, "liveWarNotEndedYet");
			nextLifecycle.finalizationStatus = retryLifecycle.finalizationStatus;
			nextLifecycle.finalizationDueAt = retryLifecycle.finalizationDueAt;
			nextLifecycle.finalizationAttemptCount = retryLifecycle.finalizationAttemptCount;
			nextLifecycle.lastFinalizationAttemptAt = retryLifecycle.lastFinalizationAttemptAt;
			nextLifecycle.lastFinalizationError = retryLifecycle.lastFinalizationError;
		}
		warPerformance.lastRegularWarSnapshot = liveSnapshot;
	} else if (keepExhaustedPendingFinalization) {
		nextLifecycle.activeWarKey = previousActiveWarKey;
		nextLifecycle.activeWarState = "pendingfinalization";
		nextLifecycle.activeWarLastSeenAt = nextLifecycle.activeWarLastSeenAt || nowIso;
	} else {
		nextLifecycle.activeWarKey = "";
		nextLifecycle.activeWarState = currentWarState || "notinwar";
		nextLifecycle.activeWarLastSeenAt = nowIso;
		nextLifecycle.activeWarEndTime = "";
		if (!finalization || !finalization.finalized) {
			nextLifecycle.finalizationDueAt = "";
		}
		if (liveSnapshot && currentWarState === "warended") {
			warPerformance.lastRegularWarSnapshot = liveSnapshot;
		}
	}
	if (finalization && finalization.finalized) {
		nextLifecycle.lastFinalizedWarKey = finalizationWarKey || nextLifecycle.lastFinalizedWarKey;
		nextLifecycle.lastFinalizedAt = nowIso;
		nextLifecycle.lastFinalizationSource = String(finalization.source || "");
		nextLifecycle.lastFinalizationIncomplete = !!finalization.incomplete;
		if (!hasNewLiveWar) {
			nextLifecycle.finalizationStatus = finalization.incomplete ? "provisional" : "finalized";
			nextLifecycle.finalizationDueAt = "";
			nextLifecycle.lastFinalizationAttemptAt = nowIso;
			nextLifecycle.lastFinalizationError = finalization.incomplete ? String(finalization.reason || "") : "";
		}
	}
	warPerformance.regularWarLifecycle = nextLifecycle;
	let cwlHistoryFinalizedWars = 0;
	const cwlCoordinatorView =
		typeof getCwlCoordinatorClanViewFromOptions_ === "function"
			? getCwlCoordinatorClanViewFromOptions_(options, ctx.clanTag)
			: null;
	if (cwlCoordinatorView && typeof cwlCoordinatorView === "object") {
		ensureCwlPreSeasonBaselineForSeason_(
			warPerformance,
			typeof cwlCoordinatorView.season === "string" ? cwlCoordinatorView.season : "",
			ctx.roster.cwlStats,
			nowIso,
		);
		const cwlHistoryCapture = captureSettledCwlHistoryFromCoordinatorView_(
			warPerformance,
			cwlCoordinatorView,
			ctx,
			trackedHistoryTagSet,
			nowIso,
		);
		cwlHistoryFinalizedWars = cwlHistoryCapture.finalizedCwlWars;
	}
	warPerformance.lastRefreshedAt = nowIso;
	ctx.roster.warPerformance = warPerformance;
	const aggregateMeta = buildRegularWarAggregateMetaFromWarPerformance_(warPerformance, repairResult, nowIso);

	const attacksPerMember = toNonNegativeInt_(currentWarMeta.attacksPerMember);
	const liveCurrentByTag = liveSnapshot && liveSnapshot.currentByTag && typeof liveSnapshot.currentByTag === "object" ? liveSnapshot.currentByTag : {};
	const byTag = {};
	for (let i = 0; i < trackedTags.length; i++) {
		const tag = trackedTags[i];
		const previousEntry = previousByTag[tag] && typeof previousByTag[tag] === "object" ? previousByTag[tag] : {};
		let currentEntry = createEmptyRegularWarCurrentEntry_(attacksPerMember);
		if (isCurrentWarPrivate && previousEntry.current) {
			currentEntry = sanitizeRegularWarCurrentEntry_(previousEntry.current, previousEntry.current && previousEntry.current.attacksAllowed);
		} else if (Object.prototype.hasOwnProperty.call(liveCurrentByTag, tag)) {
			currentEntry = sanitizeRegularWarCurrentEntry_(liveCurrentByTag[tag], attacksPerMember);
		}

		const perfEntry = warPerformance && warPerformance.byTag && typeof warPerformance.byTag === "object" && warPerformance.byTag[tag] && typeof warPerformance.byTag[tag] === "object" ? warPerformance.byTag[tag] : null;
		const perfRegular = perfEntry && perfEntry.regular ? sanitizeWarPerformanceStatsEntry_(perfEntry.regular) : null;
		const aggregateEntry = perfRegular
			? sanitizeRegularWarAggregateEntry_({
					warsInLineup: perfRegular.warsInLineup,
					attacksMade: perfRegular.attacksMade,
					attacksMissed: perfRegular.attacksMissed,
					starsTotal: perfRegular.starsTotal,
					totalDestruction: perfRegular.totalDestruction,
					countedAttacks: perfRegular.countedAttacks,
					threeStarCount: perfRegular.threeStarCount,
					hitUpCount: perfRegular.hitUpCount,
					sameThHitCount: perfRegular.sameThHitCount,
					hitDownCount: perfRegular.hitDownCount,
				})
			: previousEntry.aggregate
				? sanitizeRegularWarAggregateEntry_(previousEntry.aggregate)
				: createEmptyRegularWarAggregateEntry_();
		byTag[tag] = {
			current: sanitizeRegularWarCurrentEntry_(currentEntry, attacksPerMember),
			aggregate: aggregateEntry,
		};
	}

	const membershipByTag = {};
	// Rebuild tracked membership state from the roster's current sections.
	const setMembership = (playersRaw, role) => {
		const players = Array.isArray(playersRaw) ? playersRaw : [];
		for (let i = 0; i < players.length; i++) {
			const tag = normalizeTag_(players[i] && players[i].tag);
			if (!tag || !trackedTagSet[tag]) continue;
			const previousMembership = sanitizeRegularWarMembershipEntry_(previousMembershipByTag[tag]);
			const isMissing = role === "temporaryMissing";
			membershipByTag[tag] = {
				firstSeenAt: previousMembership.firstSeenAt || nowIso,
				lastSeenAt: isMissing ? previousMembership.lastSeenAt || "" : nowIso,
				missingSince: isMissing ? previousMembership.missingSince || nowIso : "",
				status: isMissing ? "temporaryMissing" : "active",
			};
		}
	};
	setMembership(ctx.roster.main, "active");
	setMembership(ctx.roster.subs, "active");
	setMembership(ctx.roster.missing, "temporaryMissing");
	const projectedActiveTagSet = buildRosterPublicLineupProjectionTagSet_(ctx.roster);
	const projectedActiveTags = Object.keys(projectedActiveTagSet);
	for (let i = 0; i < projectedActiveTags.length; i++) {
		const tag = normalizeTag_(projectedActiveTags[i]);
		if (!tag || !trackedTagSet[tag]) continue;
		const previousMembership = sanitizeRegularWarMembershipEntry_(previousMembershipByTag[tag]);
		membershipByTag[tag] = {
			firstSeenAt: previousMembership.firstSeenAt || nowIso,
			lastSeenAt: nowIso,
			missingSince: "",
			status: "active",
		};
	}
	// Keep detached cross-clan tracking until its existing missing grace expires.
	// A returning player can then recover the former clan's war aggregates.
	const previousMembershipTags = Object.keys(previousMembershipByTag);
	for (let i = 0; i < previousMembershipTags.length; i++) {
		const tag = normalizeTag_(previousMembershipTags[i]);
		if (!tag || trackedTagSet[tag]) continue;
		const previousMembership = sanitizeRegularWarMembershipEntry_(previousMembershipByTag[previousMembershipTags[i]]);
		const missingSinceMs = parseIsoToMs_(previousMembership.missingSince);
		if (previousMembership.status !== "temporaryMissing" || !(missingSinceMs > 0) || Date.now() - missingSinceMs >= REGULAR_WAR_MISSING_GRACE_MS) continue;
		membershipByTag[tag] = previousMembership;
		if (previousByTag[tag]) byTag[tag] = previousByTag[tag];
	}

	ctx.roster.regularWar = {
		lastRefreshedAt: nowIso,
		currentWar: currentWarMeta,
		reminderWar: !isCurrentWarPrivate && currentWar ? sanitizeAttackReminderWarSnapshot_(currentWar.reminderWar) : null,
		aggregateMeta: sanitizeRegularWarAggregateMeta_(aggregateMeta),
		byTag: byTag,
		membershipByTag: membershipByTag,
	};
	updateWarPerformanceMembership_(ctx.roster, nowIso);
	const refreshedWarPerformance = ensureWarPerformance_(ctx.roster);
	ctx.roster.warPerformance = refreshedWarPerformance;
	const aggregateMetaFinal = buildRegularWarAggregateMetaFromWarPerformance_(refreshedWarPerformance, repairResult, nowIso);
	ctx.roster.regularWar.aggregateMeta = sanitizeRegularWarAggregateMeta_(aggregateMetaFinal);
	clearRosterBenchSuggestions_(ctx.roster);

	const outRosterData = finalizeRefreshStepRosterDataForReturn_(ctx.rosterData, options, "refresh step");
	return {
		ok: true,
		rosterData: outRosterData,
		result: {
			mode: "regularWar",
			currentWarState: currentWarState,
			playersTracked: trackedTags.length,
			warsProcessed: toNonNegativeInt_(aggregateMetaFinal.warsTracked),
			warLogAvailable: toBooleanFlag_(aggregateMetaFinal.warLogAvailable),
			finalizationAttempted: !!(finalization && finalization.attempted),
			finalizedRegularWar: !!(finalization && finalization.finalized),
			finalizationSource: String((finalization && finalization.source) || ""),
			finalizationReason: String((finalization && finalization.reason) || ""),
			finalizationIncomplete: !!(finalization && finalization.incomplete),
			cwlHistoryFinalizedWars: cwlHistoryFinalizedWars,
			repairAttemptedWarCount: repairAttemptedWarCount,
			repairedWarCount: repairedWarCount,
			teamSize: toNonNegativeInt_(currentWarMeta.teamSize),
			attacksPerMember: toNonNegativeInt_(currentWarMeta.attacksPerMember),
			currentWarUnavailableReason: String(currentWarMeta.unavailableReason || ""),
			currentWarStatusMessage: String(currentWarMeta.statusMessage || ""),
			aggregateUnavailableReason: String(aggregateMetaFinal && aggregateMetaFinal.unavailableReason ? aggregateMetaFinal.unavailableReason : ""),
			aggregateStatusMessage: String(aggregateMetaFinal && aggregateMetaFinal.statusMessage ? aggregateMetaFinal.statusMessage : ""),
		},
	};
}

// Refresh tracking stats core.
function refreshTrackingStatsCore_(rosterData, rosterId, optionsRaw) {
	const statsStartMs = Date.now();
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const autoRefreshFinalValidationMode = isAutoRefreshFinalValidationMode_(options);
	const prefetchedClanSnapshotsByTag = options.prefetchedClanSnapshotsByTag && typeof options.prefetchedClanSnapshotsByTag === "object" ? options.prefetchedClanSnapshotsByTag : {};
	const prefetchedClanErrorsByTag = options.prefetchedClanErrorsByTag && typeof options.prefetchedClanErrorsByTag === "object" ? options.prefetchedClanErrorsByTag : {};
	const metricsRunState = options.metricsRunState && typeof options.metricsRunState === "object" ? options.metricsRunState : null;
	const ctx = findRosterByIdForRefreshStep_(rosterData, rosterId, options);
	let capture = null;
	let postCaptureRosterData = null;
	let postCaptureRollbackSnapshot = null;
	let captureDurationMs = 0;
	let warRefreshDurationMs = 0;
	const captureStartMs = Date.now();
	try {
		capture = captureMemberTrackingForRoster_(ctx.rosterData, ctx.rosterId, {
			continueOnError: true,
			runState: metricsRunState,
			prefetchedClanSnapshotsByTag: prefetchedClanSnapshotsByTag,
			prefetchedClanErrorsByTag: prefetchedClanErrorsByTag,
			autoRefreshSnapshotMode: options.autoRefreshSnapshotMode === true,
			deferFinalStoreSanitize: autoRefreshFinalValidationMode,
			skipDonationCycles: true,
		});
		if (capture && capture.errors && capture.errors.length) {
			Logger.log(
				"refreshTrackingStatsCore metrics capture for roster '%s' had %s error(s), first=%s",
				ctx.rosterId,
				capture.errors.length,
				capture.errors[0] && capture.errors[0].message ? capture.errors[0].message : "",
			);
		}
	} catch (err) {
		Logger.log("refreshTrackingStatsCore metrics capture failed for roster '%s': %s", ctx.rosterId, errorMessage_(err));
	}
	captureDurationMs = Math.max(0, Date.now() - captureStartMs);
	const captureTiming = capture && capture.captureTimingMs && typeof capture.captureTimingMs === "object" ? capture.captureTimingMs : null;
	if (captureTiming) {
		Logger.log(
			"refreshTrackingStatsCore capture-breakdown rosterId=%s primaryMs=%s finalizeMs=%s totalMs=%s recorded=%s deferredFinalSanitize=%s",
			ctx.rosterId,
			toNonNegativeInt_(captureTiming.primary),
			toNonNegativeInt_(captureTiming.finalize),
			toNonNegativeInt_(captureTiming.total),
			toNonNegativeInt_(capture && capture.recorded),
			capture && capture.deferredFinalSanitize === true,
		);
	}
	if (capture) {
		try {
			// Keep a clean post-capture snapshot so later war-refresh failures can preserve metrics safely.
			if (autoRefreshFinalValidationMode) {
				postCaptureRollbackSnapshot = snapshotRefreshStepRollbackState_(ctx.rosterData, ctx.rosterId, false, false);
			} else {
				postCaptureRosterData = validateRosterData_(ctx.rosterData);
			}
		} catch (snapshotErr) {
			Logger.log("refreshTrackingStatsCore unable to create post-capture snapshot for roster '%s': %s", ctx.rosterId, errorMessage_(snapshotErr));
		}
	}
	const restorePostCaptureRosterData = () => {
		if (autoRefreshFinalValidationMode) {
			const restoredRosterData = postCaptureRollbackSnapshot ? restoreRefreshStepRollbackState_(ctx.rosterData, postCaptureRollbackSnapshot) : ctx.rosterData;
			return finalizeRefreshStepRosterDataForReturn_(restoredRosterData, options, "refresh tracking stats post-capture rollback");
		}
		return postCaptureRosterData || validateRosterData_(ctx.rosterData);
	};
	const trackingMode = getRosterTrackingMode_(ctx.roster);
	let refresh = null;
	const warRefreshStartMs = Date.now();
	try {
		refresh = trackingMode === "regularWar" ? refreshRegularWarStatsCore_(ctx.rosterData, ctx.rosterId, options) : refreshCwlStatsCore_(ctx.rosterData, ctx.rosterId, options);
		warRefreshDurationMs = Math.max(0, Date.now() - warRefreshStartMs);
	} catch (err) {
		warRefreshDurationMs = Math.max(0, Date.now() - warRefreshStartMs);
		// Keep member metrics updates even when optional war endpoints are blocked by private war logs.
		if (capture && isPrivateWarLogError_(err)) {
			const captureErrorCount = capture && Array.isArray(capture.errors) ? capture.errors.length : 0;
			const totalDurationMs = Math.max(0, Date.now() - statsStartMs);
			Logger.log(
				"refreshTrackingStatsCore private-war-log fallback rosterId=%s mode=%s captureMs=%s warRefreshMs=%s totalMs=%s captureRecorded=%s captureErrors=%s error=%s",
				ctx.rosterId,
				trackingMode,
				captureDurationMs,
				warRefreshDurationMs,
				totalDurationMs,
				toNonNegativeInt_(capture.recorded),
				captureErrorCount,
				errorMessage_(err),
			);
			return {
				ok: true,
				rosterData: restorePostCaptureRosterData(),
				result: {
					mode: trackingMode,
					warDataSkipped: true,
					currentWarUnavailableReason: "privateWarLog",
					message: "war data unavailable: private war log",
					memberTracking: capture,
				},
			};
		}
		if (capture && (postCaptureRosterData || autoRefreshFinalValidationMode)) {
			const warRefreshError = errorMessage_(err);
			const refreshLabel = trackingMode === "regularWar" ? "regular war refresh" : "CWL refresh";
			const captureErrorCount = capture && Array.isArray(capture.errors) ? capture.errors.length : 0;
			const totalDurationMs = Math.max(0, Date.now() - statsStartMs);
			Logger.log(
				"refreshTrackingStatsCore partial-failure fallback rosterId=%s mode=%s captureMs=%s warRefreshMs=%s totalMs=%s captureRecorded=%s captureErrors=%s error=%s",
				ctx.rosterId,
				trackingMode,
				captureDurationMs,
				warRefreshDurationMs,
				totalDurationMs,
				toNonNegativeInt_(capture.recorded),
				captureErrorCount,
				warRefreshError,
			);
			return {
				ok: false,
				rosterData: restorePostCaptureRosterData(),
				result: {
					mode: trackingMode,
					memberTracking: capture,
					partialFailure: true,
					warRefreshFailed: true,
					memberTrackingPreserved: true,
					warRefreshError: warRefreshError,
					message: "member tracking captured; " + refreshLabel + " failed: " + warRefreshError,
				},
				error: {
					step: trackingMode === "regularWar" ? "refreshRegularWarStats" : "refreshCwlStats",
					code: "warRefreshFailedAfterMemberTracking",
					message: warRefreshError,
				},
			};
		}
		throw err;
	}
	if (capture && refresh && refresh.result && typeof refresh.result === "object") {
		refresh.result.memberTracking = capture;
	}
	const refreshResult = refresh && refresh.result && typeof refresh.result === "object" ? refresh.result : {};
	const captureErrorCount = capture && Array.isArray(capture.errors) ? capture.errors.length : 0;
	const totalDurationMs = Math.max(0, Date.now() - statsStartMs);
	if (refreshResult.cwlUnavailable === true || refreshResult.warDataSkipped === true) {
		Logger.log(
			"refreshTrackingStatsCore unavailable-path rosterId=%s mode=%s reason=%s statsUnchanged=%s",
			ctx.rosterId,
			trackingMode,
			String(refreshResult.unavailableReason || refreshResult.currentWarUnavailableReason || ""),
			refreshResult.statsUnchanged === true,
		);
	}
	Logger.log(
		"refreshTrackingStatsCore timing rosterId=%s mode=%s captureMs=%s warRefreshMs=%s totalMs=%s captureRecorded=%s captureErrors=%s partialFailure=%s warDataSkipped=%s cwlUnavailable=%s statsUnchanged=%s repairAttemptedWarCount=%s repairedWarCount=%s",
		ctx.rosterId,
		trackingMode,
		captureDurationMs,
		warRefreshDurationMs,
		totalDurationMs,
		toNonNegativeInt_(capture && capture.recorded),
		captureErrorCount,
		refreshResult.partialFailure === true,
		refreshResult.warDataSkipped === true,
		refreshResult.cwlUnavailable === true,
		refreshResult.statsUnchanged === true,
		toNonNegativeInt_(refreshResult.repairAttemptedWarCount),
		toNonNegativeInt_(refreshResult.repairedWarCount),
	);
	return refresh;
}
