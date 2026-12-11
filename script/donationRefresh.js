// Detached donation refresh trigger and overlay storage.

function parseDonationRefreshLockState_(raw) {
	const text = String(raw == null ? "" : raw).trim();
	if (!text) return null;
	try {
		const parsed = JSON.parse(text);
		const token = String((parsed && parsed.token) || "").trim();
		const owner = String((parsed && parsed.owner) || "").trim();
		const expiresAt = Number(parsed && parsed.expiresAt);
		if (!token || !isFinite(expiresAt)) return null;
		return {
			token: token,
			owner: owner,
			expiresAt: Math.floor(expiresAt),
		};
	} catch (err) {
		return null;
	}
}

function tryAcquireDonationRefreshLock_(ownerRaw, waitMsRaw) {
	const owner = String(ownerRaw == null ? "donation-refresh" : ownerRaw).trim() || "donation-refresh";
	const waitMs = Math.max(0, Number(waitMsRaw) || 0);
	const deadlineMs = Date.now() + waitMs;
	const props = PropertiesService.getScriptProperties();
	const token = Utilities.getUuid();

	while (true) {
		const scriptLock = LockService.getScriptLock();
		const remainingMs = waitMs > 0 ? Math.max(250, deadlineMs - Date.now()) : 250;
		const didLock = scriptLock.tryLock(Math.min(5000, remainingMs));
		if (didLock) {
			try {
				const nowMs = Date.now();
				const current = parseDonationRefreshLockState_(props.getProperty(DONATION_REFRESH_LOCK_KEY));
				if (!current || current.expiresAt <= nowMs) {
					props.setProperty(
						DONATION_REFRESH_LOCK_KEY,
						JSON.stringify({
							token: token,
							owner: owner,
							expiresAt: nowMs + DONATION_REFRESH_LOCK_LEASE_MS,
						}),
					);
					return { token: token, owner: owner };
				}
			} finally {
				scriptLock.releaseLock();
			}
		}
		if (waitMs <= 0 || Date.now() >= deadlineMs) return null;
		Utilities.sleep(ACTIVE_ROSTER_JOB_LOCK_POLL_MS);
	}
}

function releaseDonationRefreshLock_(tokenRaw) {
	const token = String(tokenRaw == null ? "" : tokenRaw).trim();
	if (!token) return false;
	const props = PropertiesService.getScriptProperties();
	const scriptLock = LockService.getScriptLock();
	const didLock = scriptLock.tryLock(5000);
	if (!didLock) return false;
	try {
		const current = parseDonationRefreshLockState_(props.getProperty(DONATION_REFRESH_LOCK_KEY));
		if (current && current.token === token) {
			props.deleteProperty(DONATION_REFRESH_LOCK_KEY);
			return true;
		}
		return false;
	} finally {
		scriptLock.releaseLock();
	}
}

function createDonationRefreshLockBusyError_(ownerRaw, waitMsRaw) {
	const err = new Error("Another donation refresh flow is running. Please wait and try again.");
	err.code = "donationRefreshLockBusy";
	err.lockOwner = String(ownerRaw == null ? "donation-refresh" : ownerRaw).trim() || "donation-refresh";
	err.lockWaitMs = Math.max(0, Number(waitMsRaw) || 0);
	return err;
}

function isDonationRefreshLockBusyError_(errRaw) {
	const err = errRaw && typeof errRaw === "object" ? errRaw : null;
	if (err && String(err.code || "").trim() === "donationRefreshLockBusy") return true;
	return errorMessage_(errRaw).toLowerCase().indexOf("another donation refresh flow is running") >= 0;
}

function withDonationRefreshLock_(ownerRaw, waitMsRaw, callback) {
	if (typeof callback !== "function") throw new Error("Donation refresh callback is required.");
	const owner = String(ownerRaw == null ? "donation-refresh" : ownerRaw).trim() || "donation-refresh";
	const waitMs = Math.max(0, Number(waitMsRaw) || 0);
	const acquired = tryAcquireDonationRefreshLock_(owner, waitMs);
	if (!acquired) throw createDonationRefreshLockBusyError_(owner, waitMs);
	try {
		return callback();
	} finally {
		releaseDonationRefreshLock_(acquired.token);
	}
}

function buildDonationRefreshSeasonPath_(seasonIdRaw, childPathRaw) {
	const seasonId = sanitizeDonationCycleKey_(seasonIdRaw);
	if (!seasonId) throw new Error("Donation refresh season id is required.");
	const base = buildFirebaseChildPath_(
		buildFirebaseChildPath_(FIREBASE_DONATION_REFRESH_PATH, "bySeason"),
		encodeFirebaseObjectKey_(seasonId),
	);
	const childPath = normalizeFirebasePath_(childPathRaw);
	return childPath ? buildFirebaseChildPath_(base, childPath) : base;
}

function buildDonationRefreshSeasonTagPath_(seasonIdRaw, tagRaw) {
	const tag = normalizeTag_(tagRaw);
	if (!tag) throw new Error("Donation refresh player tag is required.");
	return buildDonationRefreshSeasonPath_(seasonIdRaw, "byTag/" + encodeFirebaseObjectKey_(tag));
}

function sanitizeDonationRefreshEntry_(entryRaw, seasonIdRaw, tagRaw) {
	const entry = entryRaw && typeof entryRaw === "object" ? entryRaw : {};
	const seasonId = sanitizeDonationCycleKey_(seasonIdRaw || entry.seasonId);
	const tag = normalizeTag_(tagRaw || entry.tag || (entry.identity && entry.identity.tag));
	if (!seasonId || !tag) return null;
	const donationCycles = entry.donationCycles && typeof entry.donationCycles === "object" ? entry.donationCycles : {};
	const ledgerRaw = entry.donationCycle || entry.ledger || donationCycles[seasonId];
	const ledger = sanitizeMetricsDonationCycleLedger_(ledgerRaw, seasonId);
	if (!ledger) return null;
	const updatedAtMs = parseIsoToMs_(entry.updatedAt || ledger.lastSeenAt);
	const clanTag = normalizeTag_(entry.clanTag || ledger.lastClanTag);
	const out = {
		tag: tag,
		name: String(entry.name == null ? "" : entry.name).trim(),
		seasonId: seasonId,
		donationCycle: ledger,
		updatedAt: updatedAtMs > 0 ? new Date(updatedAtMs).toISOString() : String(ledger.lastSeenAt || ""),
	};
	if (clanTag) out.clanTag = clanTag;
	const sourceVersionId = normalizeActiveVersionId_(entry.sourceVersionId);
	if (sourceVersionId) out.sourceVersionId = sourceVersionId;
	return out;
}

function getDonationLedgerLastSeenMs_(ledgerRaw) {
	const ledger = ledgerRaw && typeof ledgerRaw === "object" ? ledgerRaw : {};
	return parseIsoToMs_(ledger.lastSeenAt) || parseIsoToMs_(ledger.firstSeenAt) || 0;
}

function chooseLatestDonationLedger_(baseLedgerRaw, overlayLedgerRaw, seasonIdRaw) {
	const seasonId = sanitizeDonationCycleKey_(seasonIdRaw);
	const base = sanitizeMetricsDonationCycleLedger_(baseLedgerRaw, seasonId);
	const overlay = sanitizeMetricsDonationCycleLedger_(overlayLedgerRaw, seasonId);
	if (!base) return overlay;
	if (!overlay) return base;
	if (base.rolloverCorrected !== overlay.rolloverCorrected) return overlay.rolloverCorrected ? overlay : base;
	const baseMs = getDonationLedgerLastSeenMs_(base);
	const overlayMs = getDonationLedgerLastSeenMs_(overlay);
	const newer = overlayMs >= baseMs ? overlay : base;
	const older = newer === overlay ? base : overlay;
	const firstSeenValues = [parseIsoToMs_(base.firstSeenAt), parseIsoToMs_(overlay.firstSeenAt)].filter((value) => value > 0);
	const latestSeenMs = Math.max(baseMs, overlayMs);
	// Active versions and detached overlays can advance independently. Merge the
	// cumulative maxima while taking raw counters from the newest observation;
	// the next snapshot then adds only the delta from that raw baseline and can
	// never reset a larger additive total from either canonical source.
	return sanitizeMetricsDonationCycleLedger_(Object.assign({}, newer, {
		seasonId: seasonId,
		startsAt: newer.startsAt || older.startsAt,
		endsAt: newer.endsAt || older.endsAt,
		rawDonationsLastSeen: toNonNegativeInt_(newer.rawDonationsLastSeen),
		rawDonationsReceivedLastSeen: toNonNegativeInt_(newer.rawDonationsReceivedLastSeen),
		cycleTotalDonations: Math.max(toNonNegativeInt_(base.cycleTotalDonations), toNonNegativeInt_(overlay.cycleTotalDonations)),
		cycleTotalDonationsReceived: Math.max(toNonNegativeInt_(base.cycleTotalDonationsReceived), toNonNegativeInt_(overlay.cycleTotalDonationsReceived)),
		firstSeenAt: firstSeenValues.length ? new Date(Math.min.apply(Math, firstSeenValues)).toISOString() : (newer.firstSeenAt || older.firstSeenAt || ""),
		lastSeenAt: latestSeenMs > 0 ? new Date(latestSeenMs).toISOString() : (newer.lastSeenAt || older.lastSeenAt || ""),
		lastClanTag: newer.lastClanTag || older.lastClanTag || "",
		resetCount: Math.max(toNonNegativeInt_(base.resetCount), toNonNegativeInt_(overlay.resetCount)),
		receivedResetCount: Math.max(toNonNegativeInt_(base.receivedResetCount), toNonNegativeInt_(overlay.receivedResetCount)),
	}), seasonId);
}

function readActiveDonationLedgersForTags_(versionIdRaw, seasonIdRaw, tagsRaw) {
	const versionId = normalizeActiveVersionId_(versionIdRaw);
	const seasonId = sanitizeDonationCycleKey_(seasonIdRaw);
	const tags = Array.isArray(tagsRaw) ? tagsRaw : [];
	const paths = [];
	const pathByTag = {};
	const seen = {};
	for (let i = 0; i < tags.length; i++) {
		const tag = normalizeTag_(tags[i]);
		if (!versionId || !seasonId || !tag || seen[tag]) continue;
		seen[tag] = true;
		const path = buildActiveVersionPath_(
			versionId,
			"playerMetrics/byTag/" + encodeFirebaseObjectKey_(tag) + "/donationCycles/" + encodeFirebaseObjectKey_(seasonId),
		);
		pathByTag[tag] = path;
		paths.push(path);
	}
	if (typeof assertExecutionBudget_ === "function") assertExecutionBudget_(20000, "donation canonical ledger batch read");
	const encodedByPath = firebaseBatchGetJson_(paths, { disableFallback: true });
	const out = {};
	const outTags = Object.keys(pathByTag);
	for (let i = 0; i < outTags.length; i++) {
		const tag = outTags[i];
		const ledger = sanitizeMetricsDonationCycleLedger_(decodeFirebaseObjectKeysRecursive_(encodedByPath[pathByTag[tag]]), seasonId);
		if (ledger) out[tag] = ledger;
	}
	return out;
}

function readDonationRefreshOverlayBySeason_(seasonIdRaw) {
	const seasonId = sanitizeDonationCycleKey_(seasonIdRaw);
	if (!seasonId) return { seasonId: "", byTag: {}, meta: null };
	const encoded = firebaseRequestJson_(buildDonationRefreshSeasonPath_(seasonId, ""), "GET");
	const decoded = decodeFirebaseObjectKeysRecursive_(encoded);
	const source = decoded && typeof decoded === "object" && !Array.isArray(decoded) ? decoded : {};
	const byTagRaw = source.byTag && typeof source.byTag === "object" ? source.byTag : {};
	const byTag = {};
	const keys = Object.keys(byTagRaw);
	for (let i = 0; i < keys.length; i++) {
		const tag = normalizeTag_(keys[i]);
		const entry = sanitizeDonationRefreshEntry_(byTagRaw[keys[i]], seasonId, tag);
		if (entry) byTag[entry.tag] = entry;
	}
	return {
		seasonId: seasonId,
		byTag: byTag,
		meta: source.meta && typeof source.meta === "object" ? source.meta : null,
	};
}

function sanitizeDonationRefreshMeta_(metaRaw, seasonIdRaw) {
	const meta = metaRaw && typeof metaRaw === "object" ? metaRaw : {};
	const seasonId = sanitizeDonationCycleKey_(seasonIdRaw || meta.seasonId);
	if (!seasonId) return null;
	const normalizeIso = function (valueRaw) {
		const ms = parseIsoToMs_(valueRaw);
		return ms > 0 ? new Date(ms).toISOString() : "";
	};
	const errorsRaw = Array.isArray(meta.errors) ? meta.errors : [];
	const errors = [];
	for (let i = 0; i < errorsRaw.length && errors.length < 10; i++) {
		const clanTag = normalizeTag_(errorsRaw[i] && errorsRaw[i].clanTag);
		const message = String(errorsRaw[i] && errorsRaw[i].message || "").trim().slice(0, 500);
		if (clanTag || message) errors.push({ clanTag: clanTag, message: message });
	}
	return {
		seasonId: seasonId,
		startsAt: normalizeIso(meta.startsAt),
		endsAt: normalizeIso(meta.endsAt),
		updatedAt: normalizeIso(meta.updatedAt),
		sourceVersionId: normalizeActiveVersionId_(meta.sourceVersionId),
		clanCount: toNonNegativeInt_(meta.clanCount),
		capturedClanCount: toNonNegativeInt_(meta.capturedClanCount),
		playerCount: toNonNegativeInt_(meta.playerCount),
		updatedPlayerCount: toNonNegativeInt_(meta.updatedPlayerCount),
		requestCount: toNonNegativeInt_(meta.requestCount),
		errorCount: toNonNegativeInt_(meta.errorCount),
		errors: errors,
	};
}

function areDonationRefreshEntriesEqual_(leftRaw, rightRaw, seasonIdRaw, tagRaw) {
	const left = sanitizeDonationRefreshEntry_(leftRaw, seasonIdRaw, tagRaw);
	const right = sanitizeDonationRefreshEntry_(rightRaw, seasonIdRaw, tagRaw);
	return JSON.stringify(left) === JSON.stringify(right);
}

function areDonationRefreshMetaEqual_(leftRaw, rightRaw, seasonIdRaw) {
	return JSON.stringify(sanitizeDonationRefreshMeta_(leftRaw, seasonIdRaw)) === JSON.stringify(sanitizeDonationRefreshMeta_(rightRaw, seasonIdRaw));
}

function mergeDonationRefreshOverlayIntoPlayerMetricsByTag_(playerMetricsByTagRaw, overlayByTagRaw, seasonIdRaw) {
	const seasonId = sanitizeDonationCycleKey_(seasonIdRaw);
	const baseByTag = playerMetricsByTagRaw && typeof playerMetricsByTagRaw === "object" ? playerMetricsByTagRaw : {};
	const overlayByTag = overlayByTagRaw && typeof overlayByTagRaw === "object" ? overlayByTagRaw : {};
	const out = {};
	const baseKeys = Object.keys(baseByTag);
	for (let i = 0; i < baseKeys.length; i++) out[baseKeys[i]] = baseByTag[baseKeys[i]];
	if (!seasonId) return out;
	const overlayKeys = Object.keys(overlayByTag);
	for (let i = 0; i < overlayKeys.length; i++) {
		const tag = normalizeTag_(overlayKeys[i]);
		const overlayEntry = sanitizeDonationRefreshEntry_(overlayByTag[overlayKeys[i]], seasonId, tag);
		if (!overlayEntry) continue;
		const currentEntry = out[tag] && typeof out[tag] === "object" ? out[tag] : {};
		const currentCycles = currentEntry.donationCycles && typeof currentEntry.donationCycles === "object" ? currentEntry.donationCycles : {};
		const currentLedger = sanitizeMetricsDonationCycleLedger_(currentCycles[seasonId], seasonId);
		const overlayLedger = sanitizeMetricsDonationCycleLedger_(overlayEntry.donationCycle, seasonId);
		const chosen = chooseLatestDonationLedger_(currentLedger, overlayLedger, seasonId);
		if (!chosen || JSON.stringify(chosen) !== JSON.stringify(overlayLedger)) continue;
		const nextEntry = JSON.parse(JSON.stringify(currentEntry || {}));
		const identity = nextEntry.identity && typeof nextEntry.identity === "object" ? nextEntry.identity : {};
		if (!identity.tag) identity.tag = tag;
		if (!identity.name && overlayEntry.name) identity.name = overlayEntry.name;
		nextEntry.identity = identity;
		const nextCycles = nextEntry.donationCycles && typeof nextEntry.donationCycles === "object" ? nextEntry.donationCycles : {};
		nextCycles[seasonId] = chosen;
		nextEntry.donationCycles = nextCycles;
		out[tag] = nextEntry;
	}
	return out;
}

function listDonationRefreshConnectedClanTags_(activeVersionIdRaw, manifestRaw) {
	const manifest = manifestRaw && typeof manifestRaw === "object" ? manifestRaw : {};
	const tagsRaw = Array.isArray(manifest.connectedClanTags) ? manifest.connectedClanTags : [];
	const tags = [];
	const seen = {};
	for (let i = 0; i < tagsRaw.length; i++) {
		const tag = normalizeTag_(tagsRaw[i]);
		if (!tag || seen[tag]) continue;
		seen[tag] = true;
		tags.push(tag);
	}
	if (tags.length) return tags;
	const rosterShardResult = readActiveVersionRosterShards_(activeVersionIdRaw, manifest);
	const rosters = Array.isArray(rosterShardResult && rosterShardResult.rosters) ? rosterShardResult.rosters : [];
	return listConnectedClanTagsForMetrics_({ rosters: rosters }, "");
}

function readDonationRefreshSource_() {
	const versionId = readPublishedActiveVersionId_();
	if (!versionId) throw new Error("No published active version is available for donation refresh.");
	const encodedManifest = firebaseRequestJson_(buildActiveVersionPath_(versionId, "manifest"), "GET");
	if (!encodedManifest || typeof encodedManifest !== "object" || Array.isArray(encodedManifest)) {
		throw new Error("Missing active version manifest for donation refresh.");
	}
	const manifest = decodeFirebaseObjectKeysRecursive_(encodedManifest);
	const clanTags = listDonationRefreshConnectedClanTags_(versionId, manifest);
	return {
		versionId: versionId,
		manifest: manifest,
		clanTags: clanTags,
	};
}

function collectDonationRefreshSnapshots_(clanTagsRaw, optionsRaw) {
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	if (options.prefetched && typeof options.prefetched === "object") return options.prefetched;
	return prefetchClanMembersSnapshotsByTag_(clanTagsRaw, {
		batchSize: Math.max(1, toNonNegativeInt_(options.batchSize || AUTO_REFRESH_PREFETCH_BATCH_SIZE)),
		batchDelayMs: Math.max(0, toNonNegativeInt_(options.batchDelayMs || AUTO_REFRESH_PREFETCH_BATCH_DELAY_MS)),
	});
}

function buildDonationRefreshEntryForSnapshot_(snapshotRaw, clanTagRaw, seasonIdRaw, sourceVersionIdRaw, baseLedgerRaw, overlayEntryRaw) {
	const snapshot = sanitizeMetricsSnapshotPayload_(snapshotRaw, "");
	const clanTag = normalizeTag_(clanTagRaw || (snapshot && snapshot.clanTag));
	const seasonId = sanitizeDonationCycleKey_(seasonIdRaw);
	if (!snapshot || !clanTag || !seasonId) return null;
	const overlayEntry = sanitizeDonationRefreshEntry_(overlayEntryRaw, seasonId, snapshot.tag);
	const initialLedger = chooseLatestDonationLedger_(baseLedgerRaw, overlayEntry && overlayEntry.donationCycle, seasonId);
	const entry = createEmptyPlayerMetricsEntry_(snapshot.tag, snapshot.name || "");
	if (initialLedger) entry.donationCycles[seasonId] = initialLedger;
	const captureCtx = buildMetricsCaptureContext_(snapshot.capturedAt);
	captureCtx.clanTag = clanTag;
	updateDonationCycleLedgerForSnapshot_(entry, Object.assign({}, snapshot, { clanTag: clanTag }), captureCtx);
	const ledger = sanitizeMetricsDonationCycleLedger_(entry.donationCycles && entry.donationCycles[seasonId], seasonId);
	if (!ledger) return null;
	const sourceVersionId = normalizeActiveVersionId_(sourceVersionIdRaw);
	const out = sanitizeDonationRefreshEntry_(
		{
			tag: normalizeTag_(snapshot.tag),
			name: String(snapshot.name || "").trim(),
			seasonId: seasonId,
			donationCycle: ledger,
			updatedAt: ledger.lastSeenAt || captureCtx.capturedAt,
			clanTag: clanTag,
			sourceVersionId: sourceVersionId,
		},
		seasonId,
		snapshot.tag,
	);
	if (!out) return null;
	return out;
}

function cleanupDonationRefreshSeasonRetentionWrites_(currentSeasonIdRaw) {
	const keepCount = Math.max(1, toNonNegativeInt_(FIREBASE_DONATION_REFRESH_SEASON_KEEP_COUNT) || 16);
	let keys = [];
	try {
		keys = listFirebaseChildKeys_(buildFirebaseChildPath_(FIREBASE_DONATION_REFRESH_PATH, "bySeason"));
	} catch (err) {
		Logger.log("Donation refresh retention key read failed: %s", errorMessage_(err));
		return { ok: false, writes: [], error: errorMessage_(err) };
	}
	const seasons = [];
	const seenSeasonIds = {};
	for (let i = 0; i < keys.length; i++) {
		let decoded = keys[i];
		try {
			decoded = decodeFirebaseObjectKey_(keys[i]);
		} catch (err) {
			decoded = keys[i];
		}
		const seasonId = sanitizeDonationCycleKey_(decoded);
		if (!seasonId) continue;
		seenSeasonIds[seasonId] = true;
		seasons.push({ key: keys[i], seasonId: seasonId, sort: getDonationCycleSortValue_({ seasonId: seasonId }, seasonId) });
	}
	const currentSeasonId = sanitizeDonationCycleKey_(currentSeasonIdRaw);
	if (currentSeasonId && !seenSeasonIds[currentSeasonId]) {
		seasons.push({ key: encodeFirebaseObjectKey_(currentSeasonId), seasonId: currentSeasonId, sort: getDonationCycleSortValue_({ seasonId: currentSeasonId }, currentSeasonId) });
	}
	seasons.sort((left, right) => left.sort - right.sort || (left.seasonId < right.seasonId ? -1 : left.seasonId > right.seasonId ? 1 : 0));
	const writes = [];
	for (let i = 0; i < seasons.length - keepCount; i++) {
		writes.push({
			path: buildFirebaseChildPath_(buildFirebaseChildPath_(FIREBASE_DONATION_REFRESH_PATH, "bySeason"), seasons[i].key),
			payload: null,
		});
	}
	return { ok: true, writes: writes };
}

function shouldRunDonationRefreshRetentionMaintenance_(seasonIdRaw, overlayMetaRaw) {
	const seasonId = sanitizeDonationCycleKey_(seasonIdRaw);
	if (!overlayMetaRaw || typeof overlayMetaRaw !== "object") return true;
	const overlayMeta = sanitizeDonationRefreshMeta_(overlayMetaRaw, seasonId);
	if (!overlayMeta || overlayMeta.seasonId !== seasonId) return true;
	const lastAtMs = Math.max(0, Number(PropertiesService.getScriptProperties().getProperty(DONATION_REFRESH_RETENTION_LAST_MAINTENANCE_AT_PROPERTY) || 0));
	return !lastAtMs || Date.now() - lastAtMs >= DONATION_REFRESH_RETENTION_MAINTENANCE_INTERVAL_MS;
}

function listDonationPublicationRecoverySeasonIds_() {
	const marker = typeof readRuntimeRecoveryMarker_ === "function" ? readRuntimeRecoveryMarker_() : { scopes: {} };
	const scope = marker.scopes && marker.scopes.donationPublication && typeof marker.scopes.donationPublication === "object"
		? marker.scopes.donationPublication
		: {};
	const values = (Array.isArray(scope.seasonIds) ? scope.seasonIds : []).concat([scope.seasonId]);
	const seen = {};
	const out = [];
	for (let i = 0; i < values.length; i++) {
		const seasonId = sanitizeDonationCycleKey_(values[i]);
		if (!seasonId || seen[seasonId]) continue;
		seen[seasonId] = true;
		out.push(seasonId);
	}
	return out;
}

function markDonationPublicationRecovery_(seasonIdRaw, reasonRaw, extraRaw) {
	const seasonId = sanitizeDonationCycleKey_(seasonIdRaw);
	if (!seasonId || typeof markRuntimeRecoveryNeeded_ !== "function") return null;
	const seasonIds = listDonationPublicationRecoverySeasonIds_();
	if (seasonIds.indexOf(seasonId) < 0) seasonIds.push(seasonId);
	return markRuntimeRecoveryNeeded_("donationPublication", reasonRaw || "enqueue-required", Object.assign({
		seasonId: seasonId,
		seasonIds: seasonIds,
	}, extraRaw && typeof extraRaw === "object" ? extraRaw : {}));
}

function clearDonationPublicationRecoverySeason_(seasonIdRaw) {
	const seasonId = sanitizeDonationCycleKey_(seasonIdRaw);
	if (!seasonId || typeof readRuntimeRecoveryMarker_ !== "function") return false;
	const marker = readRuntimeRecoveryMarker_();
	const scope = marker.scopes && marker.scopes.donationPublication && typeof marker.scopes.donationPublication === "object"
		? marker.scopes.donationPublication
		: null;
	if (!scope) return false;
	const remaining = listDonationPublicationRecoverySeasonIds_().filter(function (value) { return value !== seasonId; });
	if (!remaining.length) return typeof clearRuntimeRecoveryNeeded_ === "function" ? clearRuntimeRecoveryNeeded_("donationPublication") : false;
	scope.seasonIds = remaining;
	scope.seasonId = remaining[0];
	scope.updatedAt = new Date().toISOString();
	PropertiesService.getScriptProperties().setProperty(RUNTIME_RECOVERY_MARKER_PROPERTY, JSON.stringify(marker));
	return true;
}

function setDonationRefreshRunResult_(statusRaw, summaryRaw, errorRaw, startedAtRaw, finishedAtRaw, extraRaw) {
	const status = String(statusRaw == null ? "" : statusRaw).trim() || "error";
	const summary = String(summaryRaw == null ? "" : summaryRaw).trim().slice(0, 500);
	const error = String(errorRaw == null ? "" : errorRaw).trim().slice(0, 2000);
	const startedAt = String(startedAtRaw == null ? "" : startedAtRaw).trim() || new Date().toISOString();
	const finishedAt = String(finishedAtRaw == null ? "" : finishedAtRaw).trim() || new Date().toISOString();
	const extra = extraRaw && typeof extraRaw === "object" ? extraRaw : {};
	const props = PropertiesService.getScriptProperties();
	const values = {
		[DONATION_REFRESH_LAST_RUN_STARTED_AT_PROPERTY]: startedAt,
		[DONATION_REFRESH_LAST_RUN_FINISHED_AT_PROPERTY]: finishedAt,
		[DONATION_REFRESH_LAST_RUN_STATUS_PROPERTY]: status,
		[DONATION_REFRESH_LAST_RUN_SUMMARY_PROPERTY]: summary,
		[DONATION_REFRESH_LAST_RUN_ERROR_PROPERTY]: error,
	};
	const seasonId = sanitizeDonationCycleKey_(extra.seasonId);
	if (seasonId) values[DONATION_REFRESH_LAST_SEASON_ID_PROPERTY] = seasonId;
	const writeAt = String(extra.writtenAt == null ? "" : extra.writtenAt).trim();
	if (writeAt) values[DONATION_REFRESH_LAST_WRITE_AT_PROPERTY] = writeAt;
	props.setProperties(values, false);
}

function runDonationRefreshCore_(optionsRaw) {
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	if (options.executionDeadlineActive !== true && typeof isExecutionDeadlineActive_ === "function" && !isExecutionDeadlineActive_()) {
		return runWithExecutionDeadline_("donation-refresh-core", DONATION_REFRESH_EXECUTION_BUDGET_MS, function () {
			return runDonationRefreshCore_(Object.assign({}, options, { executionDeadlineActive: true }));
		}, {
			cleanupReserveMs: DONATION_REFRESH_CLEANUP_RESERVE_MS,
			recoveryScope: "donationRefresh",
		});
	}
	const startedAt = String(options.startedAt || new Date().toISOString());
	const refreshResult = withDonationRefreshLock_(options.lockOwner || "donation-refresh", Math.max(0, Number(options.lockWaitMs) || 0), function () {
		if (typeof assertExecutionBudget_ === "function") assertExecutionBudget_(30000, "donation source read");
		const source = readDonationRefreshSource_();
		const clanTags = Array.isArray(source.clanTags) ? source.clanTags : [];
		if (!clanTags.length) {
			return { ok: true, status: "skipped", skipped: true, reason: "noConnectedClans", seasonId: "" };
		}
		if (typeof assertExecutionBudget_ === "function") assertExecutionBudget_(45000, "donation clan collection");
		const fetched = collectDonationRefreshSnapshots_(clanTags, options);
		const snapshotByClanTag = fetched.snapshotByClanTag && typeof fetched.snapshotByClanTag === "object" ? fetched.snapshotByClanTag : {};
		const errorByClanTag = fetched.errorByClanTag && typeof fetched.errorByClanTag === "object" ? fetched.errorByClanTag : {};
		const capturedAt = String(options.capturedAt || (snapshotByClanTag[clanTags[0]] && snapshotByClanTag[clanTags[0]].capturedAt) || new Date().toISOString());
		const captureCtx = buildMetricsCaptureContext_(capturedAt);
		const cycle = resolveDonationCycleForMetricsCapture_(captureCtx);
		const seasonId = sanitizeDonationCycleKey_(cycle && cycle.seasonId);
		if (!seasonId) throw new Error("Unable to resolve donation refresh season.");
		if (isDonationSeasonRolloverSnapshot_(captureCtx.capturedAt, cycle)) {
			return { ok: true, status: "skipped", skipped: true, reason: "seasonRollover", seasonId: seasonId };
		}

		const snapshots = [];
		const touchedTags = [];
		const touchedTagSet = {};
		let capturedClans = 0;
		for (let i = 0; i < clanTags.length; i++) {
			const clanTag = clanTags[i];
			const snapshot = snapshotByClanTag[clanTag] && typeof snapshotByClanTag[clanTag] === "object" ? snapshotByClanTag[clanTag] : null;
			if (!snapshot) continue;
			capturedClans++;
			const members = Array.isArray(snapshot.metricsMembers) ? snapshot.metricsMembers : [];
			for (let j = 0; j < members.length; j++) {
				const member = sanitizeMetricsSnapshotPayload_(members[j], "");
				const tag = normalizeTag_(member && member.tag);
				if (!member || !tag) continue;
				member.tag = tag;
				member.clanTag = clanTag;
				member.capturedAt = String(snapshot.capturedAt || capturedAt);
				snapshots.push({ clanTag: clanTag, member: member });
				if (!touchedTagSet[tag]) {
					touchedTagSet[tag] = true;
					touchedTags.push(tag);
				}
			}
		}

		if (clanTags.length > 0 && capturedClans < 1) {
			const failed = new Error("Donation refresh could not capture any configured clan; the previous overlay remains current.");
			failed.code = "DONATION_REFRESH_COLLECTION_FAILED";
			throw failed;
		}
		if (typeof assertExecutionBudget_ === "function") assertExecutionBudget_(20000, "donation overlay read");
		const overlay = readDonationRefreshOverlayBySeason_(seasonId);
		const overlayEntries = overlay && overlay.byTag && typeof overlay.byTag === "object" ? overlay.byTag : {};
		const overlayMetaRaw = overlay && overlay.meta && typeof overlay.meta === "object" ? overlay.meta : null;
		const overlayMeta = overlayMetaRaw ? sanitizeDonationRefreshMeta_(overlayMetaRaw, seasonId) : null;
		let latestDataUpdatedAtMs = parseIsoToMs_(overlayMeta && overlayMeta.updatedAt);
		const baseReadTags = [];
		const overlaySourceVersionId = normalizeActiveVersionId_(overlayMeta && overlayMeta.sourceVersionId);
		const sourceChanged = overlaySourceVersionId !== source.versionId;
		for (let i = 0; i < touchedTags.length; i++) {
			const tag = normalizeTag_(touchedTags[i]);
			const overlayEntry = sanitizeDonationRefreshEntry_(overlayEntries[tag], seasonId, tag);
			if (tag && (sourceChanged || !overlayEntry || normalizeActiveVersionId_(overlayEntry.sourceVersionId) !== source.versionId)) baseReadTags.push(tag);
		}
		const baseLedgers = baseReadTags.length ? readActiveDonationLedgersForTags_(source.versionId, seasonId, baseReadTags) : {};
		const writes = [];
		let updatedPlayers = 0;
		for (let i = 0; i < snapshots.length; i++) {
			const item = snapshots[i];
			const tag = normalizeTag_(item.member && item.member.tag);
			const entry = buildDonationRefreshEntryForSnapshot_(
				item.member,
				item.clanTag,
				seasonId,
				source.versionId,
				baseLedgers[tag],
				overlayEntries[tag],
			);
			if (!entry) continue;
			const entryChanged = !areDonationRefreshEntriesEqual_(entry, overlayEntries[tag], seasonId, tag);
			if (entryChanged) updatedPlayers++;
			const entryUpdatedAtMs = parseIsoToMs_(entry.updatedAt);
			if (entryChanged && entryUpdatedAtMs > latestDataUpdatedAtMs) latestDataUpdatedAtMs = entryUpdatedAtMs;
			if (entryChanged) {
				writes.push({
					path: buildDonationRefreshSeasonTagPath_(seasonId, tag),
					payload: encodeFirebaseObjectKeysRecursive_(entry),
				});
			}
		}
		const finishedAt = new Date().toISOString();
		const dataUpdatedAt = latestDataUpdatedAtMs > 0 ? new Date(latestDataUpdatedAtMs).toISOString() : finishedAt;
		const errorKeys = Object.keys(errorByClanTag);
		let meta = sanitizeDonationRefreshMeta_({
			seasonId: seasonId,
			startsAt: cycle.startsAt,
			endsAt: cycle.endsAt,
			updatedAt: dataUpdatedAt,
			sourceVersionId: source.versionId,
			clanCount: clanTags.length,
			capturedClanCount: capturedClans,
			playerCount: touchedTags.length,
			updatedPlayerCount: updatedPlayers,
			requestCount: toNonNegativeInt_(fetched.requestCount || clanTags.length),
			errorCount: errorKeys.length,
			errors: errorKeys.slice(0, 10).map((clanTag) => ({
				clanTag: clanTag,
				message: errorMessage_(errorByClanTag[clanTag]),
			})),
		}, seasonId);
		// Persisted meta describes the last content-changing observation. An
		// otherwise identical run must not flip updatedPlayerCount back to zero and
		// dirty the public overlay/pointer solely for operational bookkeeping.
		if (updatedPlayers === 0 && overlayMeta) meta.updatedPlayerCount = overlayMeta.updatedPlayerCount;
		const metaChanged = !areDonationRefreshMetaEqual_(meta, overlayMeta, seasonId);
		if (metaChanged) {
			writes.push({ path: buildDonationRefreshSeasonPath_(seasonId, "meta"), payload: encodeFirebaseObjectKeysRecursive_(meta) });
			writes.push({ path: buildFirebaseChildPath_(FIREBASE_DONATION_REFRESH_PATH, "current"), payload: encodeFirebaseObjectKeysRecursive_(meta) });
		}
		const publicDonationPayloadChanged = updatedPlayers > 0 || metaChanged;
		// Write-ahead intent closes the hard-stop window between a successful
		// canonical PATCH and asynchronous queue enqueue. A false-positive marker
		// after a failed PATCH is safe and idempotent.
		if (publicDonationPayloadChanged) markDonationPublicationRecovery_(seasonId, "canonical-write-pending-enqueue", { sourceVersionId: source.versionId });
		if (typeof assertExecutionBudget_ === "function") assertExecutionBudget_(20000, "donation retention and atomic write");
		const retentionDue = shouldRunDonationRefreshRetentionMaintenance_(seasonId, overlayMetaRaw);
		const retention = retentionDue ? cleanupDonationRefreshSeasonRetentionWrites_(seasonId) : { ok: true, writes: [], skipped: true };
		const cleanupWrites = retention && Array.isArray(retention.writes) ? retention.writes : [];
		for (let i = 0; i < cleanupWrites.length; i++) writes.push(cleanupWrites[i]);
		if (writes.length) {
			if (typeof assertExecutionBudget_ === "function") assertExecutionBudget_(20000, "donation source revalidation");
			const currentSourceVersionId = readPublishedActiveVersionId_();
			if (currentSourceVersionId !== source.versionId) {
				const changed = new Error("Donation refresh source version changed before commit; retrying from the new canonical version.");
				changed.code = "DONATION_REFRESH_SOURCE_CHANGED";
				changed.autoRefreshDefer = true;
				changed.reason = "donationSourceChanged";
				throw changed;
			}
			try {
				firebaseBatchPutJson_(writes, { disableFallback: true });
			} catch (err) {
				if (typeof markRuntimeRecoveryNeeded_ === "function") markRuntimeRecoveryNeeded_("donationRefresh", "atomic-write-failed", { error: errorMessage_(err).slice(0, 500) });
				throw err;
			}
		}
		if (retentionDue && retention && retention.ok === true) PropertiesService.getScriptProperties().setProperty(DONATION_REFRESH_RETENTION_LAST_MAINTENANCE_AT_PROPERTY, String(Date.now()));
		if (typeof clearRuntimeRecoveryNeeded_ === "function") clearRuntimeRecoveryNeeded_("donationRefresh");
		const cloudflareDonationPublish = { ok: true, skipped: true, reason: "queued-after-lock" };
		const cloudflareActiveMirrorRepair = { ok: true, skipped: true, reason: "not-run-for-donation-refresh" };
		return {
			ok: errorKeys.length < clanTags.length,
			status: errorKeys.length ? "partial" : "ok",
			seasonId: seasonId,
			sourceVersionId: source.versionId,
			clanCount: clanTags.length,
			capturedClanCount: capturedClans,
			playerCount: touchedTags.length,
			updatedPlayerCount: updatedPlayers,
			canonicalLedgerReadCount: baseReadTags.length,
			canonicalWriteCount: writes.length,
			publicDonationPayloadChanged: publicDonationPayloadChanged,
			errorCount: errorKeys.length,
			writtenAt: writes.length ? finishedAt : "",
			cloudflareDonationPublish: cloudflareDonationPublish,
			cloudflareActiveMirrorRepair: cloudflareActiveMirrorRepair,
		};
	});
	return enqueuePendingDonationRefreshSeasons_(refreshResult, "donation-refresh-write");
}

function enqueuePendingDonationRefreshSeasons_(refreshResult, writeReason) {
	const publicationSeasonIds = listDonationPublicationRecoverySeasonIds_();
	if (refreshResult && refreshResult.publicDonationPayloadChanged && refreshResult.seasonId && publicationSeasonIds.indexOf(refreshResult.seasonId) < 0) publicationSeasonIds.push(refreshResult.seasonId);
	if (publicationSeasonIds.length && typeof enqueueCloudflareDonationSeasonPublication_ === "function") {
		const publicationResults = [];
		for (let i = 0; i < publicationSeasonIds.length; i++) {
			const seasonId = publicationSeasonIds[i];
			let enqueued;
			try {
				if (typeof assertExecutionBudget_ === "function") assertExecutionBudget_(5000, "donation Cloudflare enqueue");
				enqueued = enqueueCloudflareDonationSeasonPublication_(seasonId, refreshResult && refreshResult.publicDonationPayloadChanged && seasonId === refreshResult.seasonId ? writeReason : "donation-publication-recovery");
			} catch (err) {
				enqueued = { ok: false, error: errorMessage_(err), queued: false, seasonId: seasonId };
			}
			publicationResults.push({ seasonId: seasonId, result: enqueued });
			if (enqueued && enqueued.ok === true) clearDonationPublicationRecoverySeason_(seasonId);
			else {
				Logger.log("Donation refresh Cloudflare enqueue failed seasonId=%s error=%s", seasonId, errorMessage_(enqueued && (enqueued.error || enqueued.reason) || "enqueue failed"));
				markDonationPublicationRecovery_(seasonId, "enqueue-failed", { error: String(enqueued && (enqueued.error || enqueued.reason) || "enqueue failed").slice(0, 500) });
			}
		}
		refreshResult.cloudflareDonationPublish = publicationResults.length === 1
			? Object.assign({ seasonId: publicationResults[0].seasonId }, publicationResults[0].result)
			: { ok: publicationResults.every(function (item) { return item.result && item.result.ok === true; }), results: publicationResults };
	} else if (refreshResult) {
		refreshResult.cloudflareDonationPublish = { ok: true, skipped: true, reason: "unchanged-no-recovery" };
	}
	return refreshResult;
}

function repairDonationRefreshRollover(payloadRaw, password) {
	assertAdminPassword_(password);
	const payload = payloadRaw && typeof payloadRaw === "object" ? payloadRaw : {};
	const openingMs = parseIsoToMs_(payload.openingCaptureAt);
	const seasonId = sanitizeDonationCycleKey_(payload.seasonId);
	if (!seasonId || !openingMs) throw new Error("The donation season and opening capture timestamp are required.");
	const openingCaptureAt = new Date(openingMs).toISOString();
	const cycle = resolveDonationCycleForMetricsCapture_({ capturedAt: openingCaptureAt });
	if (cycle.seasonId !== seasonId || !isDonationSeasonRolloverSnapshot_(openingCaptureAt, cycle)) {
		throw new Error("The opening capture must be within the specified donation season's rollover window.");
	}
	const previousCycle = resolveDonationCycleForMetricsCapture_({ capturedAt: new Date(parseIsoToMs_(cycle.startsAt) - 1).toISOString() });
	const dryRun = payload.apply !== true;
	const result = withDonationRefreshLock_("donation-rollover-repair", ACTIVE_ROSTER_JOB_LOCK_WAIT_MS, function () {
		const currentPath = buildFirebaseChildPath_(FIREBASE_DONATION_REFRESH_PATH, "current");
		const current = decodeFirebaseObjectKeysRecursive_(firebaseRequestJson_(currentPath, "GET"));
		if (!current || current.seasonId !== seasonId) throw new Error("Only the current donation season can be repaired.");
		const overlay = readDonationRefreshOverlayBySeason_(seasonId);
		const previous = readDonationRefreshOverlayBySeason_(previousCycle.seasonId);
		if (!overlay.meta || !previous.meta || previous.meta.endsAt !== cycle.startsAt) {
			throw new Error("Both the current and immediately preceding donation overlays are required.");
		}

		const summary = {
			ok: true, seasonId: seasonId, dryRun: dryRun, matchedPlayerCount: 0, correctedPlayerCount: 0,
			alreadyCorrectedPlayerCount: 0, playersWithUnresolvedOpeningBalance: 0,
			donationsRemoved: 0, donationsReceivedRemoved: 0, publicDonationPayloadChanged: false,
		};
		const writes = [];
		for (const tag of Object.keys(overlay.byTag)) {
			const entry = overlay.byTag[tag];
			const ledger = entry.donationCycle;
			if (ledger.firstSeenAt !== openingCaptureAt) continue;
			summary.matchedPlayerCount++;
			if (ledger.rolloverCorrected === true) {
				summary.alreadyCorrectedPlayerCount++;
				continue;
			}
			const previousLedger = previous.byTag[tag] && previous.byTag[tag].donationCycle;
			const openingOnly = isDonationSeasonRolloverSnapshot_(ledger.lastSeenAt || ledger.firstSeenAt, cycle);
			// After a reset, the raw counter is from the new season. Use the last
			// recorded prior-season balance to bound the subtraction and preserve
			// any balance accumulated across later clan or counter resets.
			const donationsBeforeLatestReset = Math.max(0, ledger.cycleTotalDonations - ledger.rawDonationsLastSeen);
			const receivedBeforeLatestReset = Math.max(0, ledger.cycleTotalDonationsReceived - ledger.rawDonationsReceivedLastSeen);
			const donations = openingOnly ? ledger.cycleTotalDonations : Math.min(donationsBeforeLatestReset, previousLedger ? previousLedger.rawDonationsLastSeen : 0);
			const received = openingOnly ? ledger.cycleTotalDonationsReceived : Math.min(receivedBeforeLatestReset, previousLedger ? previousLedger.rawDonationsReceivedLastSeen : 0);
			if (!openingOnly && donationsBeforeLatestReset > donations) summary.playersWithUnresolvedOpeningBalance++;
			if (!donations && !received) continue;

			ledger.cycleTotalDonations -= donations;
			ledger.cycleTotalDonationsReceived -= received;
			if (openingOnly) {
				ledger.rawDonationsLastSeen = 0;
				ledger.rawDonationsReceivedLastSeen = 0;
			}
			ledger.rolloverCorrected = true;
			summary.correctedPlayerCount++;
			summary.donationsRemoved += donations;
			summary.donationsReceivedRemoved += received;
			writes.push({ path: buildDonationRefreshSeasonTagPath_(seasonId, tag), payload: encodeFirebaseObjectKeysRecursive_(entry) });
		}
		if (!summary.matchedPlayerCount) throw new Error("No donation ledgers match the specified opening capture.");
		if (!dryRun && writes.length) {
			const updatedAt = new Date().toISOString();
			writes.push({ path: buildDonationRefreshSeasonPath_(seasonId, "meta"), payload: encodeFirebaseObjectKeysRecursive_(Object.assign({}, overlay.meta, { updatedAt: updatedAt })) });
			writes.push({ path: currentPath, payload: encodeFirebaseObjectKeysRecursive_(Object.assign({}, current, { updatedAt: updatedAt })) });
			markDonationPublicationRecovery_(seasonId, "canonical-write-pending-enqueue");
			firebaseBatchPutJson_(writes, { disableFallback: true });
			summary.publicDonationPayloadChanged = true;
			summary.writtenAt = updatedAt;
		}
		return summary;
	});
	return dryRun ? result : enqueuePendingDonationRefreshSeasons_(result, "donation-rollover-repair");
}

function isDonationRefreshEnabled_() {
	const raw = String(PropertiesService.getScriptProperties().getProperty(DONATION_REFRESH_ENABLED_PROPERTY) || "")
		.trim()
		.toLowerCase();
	return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

function listDonationRefreshTriggers_(inventoryRaw) {
	const all = getProjectTriggersFromInventory_(inventoryRaw);
	return all.filter((trigger) => {
		try {
			return String(trigger.getHandlerFunction() || "") === DONATION_REFRESH_HANDLER_NAME;
		} catch (err) {
			return false;
		}
	});
}

function removeDonationRefreshTriggers_(inventoryRaw) {
	const triggers = listDonationRefreshTriggers_(inventoryRaw).slice();
	let removed = 0;
	for (let i = 0; i < triggers.length; i++) {
		try {
			deleteProjectTriggerFromInventory_(inventoryRaw, triggers[i]);
			removed++;
		} catch (err) {
			Logger.log("Unable to delete donation-refresh trigger: %s", errorMessage_(err));
		}
	}
	PropertiesService.getScriptProperties().deleteProperty(DONATION_REFRESH_TRIGGER_ID_PROPERTY);
	return removed;
}

function ensureSingleDonationRefreshTrigger_(inventoryRaw) {
	const props = PropertiesService.getScriptProperties();
	const configuredId = String(props.getProperty(DONATION_REFRESH_TRIGGER_ID_PROPERTY) || "").trim();
	const triggers = listDonationRefreshTriggers_(inventoryRaw).slice();
	let keep = null;
	if (configuredId) {
		for (let i = 0; i < triggers.length; i++) {
			if (getTriggerUniqueId_(triggers[i]) === configuredId) {
				keep = triggers[i];
				break;
			}
		}
	}
	if (!keep && triggers.length) keep = triggers[0];
	const keepId = getTriggerUniqueId_(keep);
	for (let i = 0; i < triggers.length; i++) {
		const trigger = triggers[i];
		const triggerId = getTriggerUniqueId_(trigger);
		const isKeptTrigger = !!keep && ((keepId && triggerId === keepId) || (!keepId && trigger === keep));
		if (isKeptTrigger) continue;
		try {
			deleteProjectTriggerFromInventory_(inventoryRaw, trigger);
		} catch (err) {
			Logger.log("Unable to delete duplicate donation-refresh trigger: %s", errorMessage_(err));
		}
	}
	if (!keep) {
		const timeBuilder = ScriptApp.newTrigger(DONATION_REFRESH_HANDLER_NAME).timeBased();
		const cadenceBuilder = typeof timeBuilder.everyMinutes === "function"
			? timeBuilder.everyMinutes(DONATION_REFRESH_INTERVAL_MINUTES)
			: timeBuilder.everyHours(1);
		keep = noteProjectTriggerCreated_(inventoryRaw, cadenceBuilder.create());
	}
	return keep;
}

function reconcileDonationRefreshTriggerState_(inventoryRaw) {
	const props = PropertiesService.getScriptProperties();
	if (typeof ensurePermanentSchedulerWatchdogTrigger_ === "function") ensurePermanentSchedulerWatchdogTrigger_(inventoryRaw);
	if (!isDonationRefreshEnabled_()) {
		removeDonationRefreshTriggers_(inventoryRaw);
		props.deleteProperty(DONATION_REFRESH_TRIGGER_ID_PROPERTY);
		return { enabled: false, triggerId: "", hasTrigger: false };
	}
	const trigger = ensureSingleDonationRefreshTrigger_(inventoryRaw);
	const triggerId = getTriggerUniqueId_(trigger);
	if (triggerId) props.setProperty(DONATION_REFRESH_TRIGGER_ID_PROPERTY, triggerId);
	else props.deleteProperty(DONATION_REFRESH_TRIGGER_ID_PROPERTY);
	return { enabled: true, triggerId: triggerId, hasTrigger: !!triggerId };
}

function readDonationRefreshSettingsFromProperties_(propertiesRaw, optionsRaw) {
	const properties = propertiesRaw && typeof propertiesRaw === "object" ? propertiesRaw : {};
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const get = function (key) {
		return Object.prototype.hasOwnProperty.call(properties, key) ? properties[key] : "";
	};
	const enabledRaw = String(get(DONATION_REFRESH_ENABLED_PROPERTY) || "").trim().toLowerCase();
	const triggerId = String(get(DONATION_REFRESH_TRIGGER_ID_PROPERTY) || "").trim();
	return {
		enabled: enabledRaw === "1" || enabledRaw === "true" || enabledRaw === "yes" || enabledRaw === "on",
		intervalMinutes: DONATION_REFRESH_INTERVAL_MINUTES,
		triggerId: triggerId,
		hasTrigger: !!triggerId,
		lastRunStartedAt: String(get(DONATION_REFRESH_LAST_RUN_STARTED_AT_PROPERTY) || "").trim(),
		lastRunFinishedAt: String(get(DONATION_REFRESH_LAST_RUN_FINISHED_AT_PROPERTY) || "").trim(),
		lastRunStatus: String(get(DONATION_REFRESH_LAST_RUN_STATUS_PROPERTY) || "").trim(),
		lastRunSummary: String(get(DONATION_REFRESH_LAST_RUN_SUMMARY_PROPERTY) || "").trim(),
		lastRunError: String(get(DONATION_REFRESH_LAST_RUN_ERROR_PROPERTY) || "").trim(),
		lastSeasonId: String(get(DONATION_REFRESH_LAST_SEASON_ID_PROPERTY) || "").trim(),
		lastWriteAt: String(get(DONATION_REFRESH_LAST_WRITE_AT_PROPERTY) || "").trim(),
		runtimeVerified: options.runtimeVerified === true,
	};
}

function readDonationRefreshSettings_() {
	const props = PropertiesService.getScriptProperties();
	const properties = typeof props.getProperties === "function" ? props.getProperties() : {};
	if (typeof props.getProperties !== "function") {
		const keys = [
			DONATION_REFRESH_ENABLED_PROPERTY,
			DONATION_REFRESH_TRIGGER_ID_PROPERTY,
			DONATION_REFRESH_LAST_RUN_STARTED_AT_PROPERTY,
			DONATION_REFRESH_LAST_RUN_FINISHED_AT_PROPERTY,
			DONATION_REFRESH_LAST_RUN_STATUS_PROPERTY,
			DONATION_REFRESH_LAST_RUN_SUMMARY_PROPERTY,
			DONATION_REFRESH_LAST_RUN_ERROR_PROPERTY,
			DONATION_REFRESH_LAST_SEASON_ID_PROPERTY,
			DONATION_REFRESH_LAST_WRITE_AT_PROPERTY,
		];
		for (let i = 0; i < keys.length; i++) properties[keys[i]] = props.getProperty(keys[i]);
	}
	return readDonationRefreshSettingsFromProperties_(properties, { runtimeVerified: true });
}

function donationRefreshTickInternal_() {
	const startedAt = new Date().toISOString();
	if (typeof isRuntimeUrlFetchQuotaCooldownActive_ === "function" && isRuntimeUrlFetchQuotaCooldownActive_()) {
		const cooldownUntilMs = getRuntimeUrlFetchQuotaCooldownUntilMs_();
		setDonationRefreshRunResult_("skipped", "Donation refresh skipped during the UrlFetch quota cooldown.", "", startedAt, new Date().toISOString(), {});
		return { ok: true, status: "skipped", skipped: true, reason: "urlFetchQuotaCooldown", cooldownUntil: new Date(cooldownUntilMs).toISOString() };
	}
	if (typeof clearExpiredRuntimeUrlFetchQuotaCooldown_ === "function") clearExpiredRuntimeUrlFetchQuotaCooldown_();
	if (!isDonationRefreshEnabled_()) {
		removeDonationRefreshTriggers_();
		setDonationRefreshRunResult_("skipped", "Donation refresh skipped because it is disabled.", "", startedAt, new Date().toISOString(), {});
		return { ok: true, status: "skipped", skipped: true, reason: "disabled" };
	}
	try {
		const result = runDonationRefreshCore_({ startedAt: startedAt, lockOwner: "donation-refresh-trigger", lockWaitMs: 0 });
		const summary = result && result.skipped
			? "Donation refresh skipped: " + String(result.reason || "no work") + "."
			: "Donation refresh updated " + toNonNegativeInt_(result && result.playerCount) + " player(s) across " + toNonNegativeInt_(result && result.capturedClanCount) + " clan(s).";
		setDonationRefreshRunResult_(result.status || "ok", summary, "", startedAt, new Date().toISOString(), {
			seasonId: result.seasonId,
			writtenAt: result.writtenAt,
		});
		return result;
	} catch (err) {
		const status = isDonationRefreshLockBusyError_(err) ? "skipped" : "error";
		const summary = status === "skipped" ? "Donation refresh skipped due to overlap with another donation refresh." : "Donation refresh failed.";
		setDonationRefreshRunResult_(status, summary, status === "error" ? errorMessage_(err) : "", startedAt, new Date().toISOString(), {});
		if (status === "skipped") return { ok: true, status: "skipped", skipped: true, reason: "overlap" };
		Logger.log("donationRefreshTick failed: %s", errorMessage_(err));
		return { ok: false, status: "error", error: errorMessage_(err) };
	}
}

function donationRefreshTick() {
	return runWithExecutionDeadline_("donation-refresh-trigger", DONATION_REFRESH_EXECUTION_BUDGET_MS, function () {
		return donationRefreshTickInternal_();
	}, {
		cleanupReserveMs: DONATION_REFRESH_CLEANUP_RESERVE_MS,
		recoveryScope: "donationRefresh",
	});
}

function runDonationRefreshNow(password) {
	return runWithExecutionDeadline_("donation-refresh-manual", DONATION_REFRESH_EXECUTION_BUDGET_MS, function () {
		assertAdminPassword_(password);
		const startedAt = new Date().toISOString();
		const result = runDonationRefreshCore_({ startedAt: startedAt, lockOwner: "donation-refresh-manual", lockWaitMs: ACTIVE_ROSTER_JOB_LOCK_WAIT_MS, executionDeadlineActive: true });
		const summary = result && result.skipped
			? "Donation refresh skipped: " + String(result.reason || "no work") + "."
			: "Donation refresh updated " + toNonNegativeInt_(result && result.playerCount) + " player(s) across " + toNonNegativeInt_(result && result.capturedClanCount) + " clan(s).";
		setDonationRefreshRunResult_(result.status || "ok", summary, "", startedAt, new Date().toISOString(), {
			seasonId: result.seasonId,
			writtenAt: result.writtenAt,
		});
		return result;
	}, {
		cleanupReserveMs: DONATION_REFRESH_CLEANUP_RESERVE_MS,
		recoveryScope: "donationRefresh",
	});
}
