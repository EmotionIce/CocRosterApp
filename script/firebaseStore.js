// Firebase transport, storage, and active snapshot helpers.

// Get required Script property.
function getRequiredScriptProperty_(keyRaw) {
	const key = String(keyRaw == null ? "" : keyRaw).trim();
	if (!key) throw new Error("Missing Script Property key.");
	const value = String(PropertiesService.getScriptProperties().getProperty(key) || "");
	if (!value.trim()) throw new Error("Missing Script Property " + key + ".");
	return value;
}

// Normalize Firebase db URL.
function normalizeFirebaseDbUrl_(urlRaw) {
	const raw = String(urlRaw == null ? "" : urlRaw).trim();
	if (!raw) return "";
	return raw.replace(/\/+$/, "");
}

// Preserve the original production Firebase private-key handling for signing.
function legacyNormalizeFirebasePrivateKey_(valueRaw) {
	return String(valueRaw == null ? "" : valueRaw).replace(/\\n/g, "\n");
}

// Normalize Firebase service-account private keys into canonical PEM text.
function normalizeFirebasePrivateKey_(valueRaw) {
	let value = String(valueRaw == null ? "" : valueRaw).trim();

	// Support values copied as JSON-stringified PEM text.
	if (value.length >= 2 && value.charAt(0) === '"' && value.charAt(value.length - 1) === '"') {
		try {
			const parsedString = JSON.parse(value);
			if (typeof parsedString === "string") {
				value = parsedString;
			}
		} catch (err) {
			// Fall through to the wrapping-quote cleanup below for non-JSON quoted text.
		}
	}

	// Support pasting the full service-account JSON document into the Script Property.
	const objectCandidate = String(value == null ? "" : value).trim();
	if (objectCandidate.charAt(0) === "{" && objectCandidate.charAt(objectCandidate.length - 1) === "}") {
		try {
			const parsedObject = JSON.parse(objectCandidate);
			if (parsedObject && typeof parsedObject === "object" && !Array.isArray(parsedObject) && parsedObject.private_key != null) {
				value = String(parsedObject.private_key);
			}
		} catch (err) {
			// Validation below emits the safe, actionable error for unsupported formats.
		}
	}

	value = String(value == null ? "" : value);
	value = value
		.replace(/\\\\r\\\\n/g, "\n")
		.replace(/\\\\n/g, "\n")
		.replace(/\\r\\n/g, "\n")
		.replace(/\\n/g, "\n")
		.replace(/\r\n?/g, "\n")
		.trim();

	if (
		value.length >= 2 &&
		((value.charAt(0) === '"' && value.charAt(value.length - 1) === '"') ||
			(value.charAt(0) === "'" && value.charAt(value.length - 1) === "'"))
	) {
		value = value.slice(1, -1).trim();
	}

	if (value.indexOf("-----BEGIN PRIVATE KEY-----") < 0 || value.indexOf("-----END PRIVATE KEY-----") < 0) {
		throw new Error("Invalid FIREBASE_PRIVATE_KEY format. Expected full PEM private key including BEGIN/END lines.");
	}
	return value;
}

// Return safe, non-secret diagnostics about a Firebase private key string.
function getSafePrivateKeyDiagnostics_(label, keyText) {
	const text = String(keyText == null ? "" : keyText);
	const beginMarker = "-----BEGIN PRIVATE KEY-----";
	const endMarker = "-----END PRIVATE KEY-----";
	const lines = text.split(/\r\n?|\n/);
	const firstLineRaw = lines.length ? lines[0] : "";
	const lastLineRaw = lines.length ? lines[lines.length - 1] : "";
	const firstLine = firstLineRaw === beginMarker || firstLineRaw === endMarker ? firstLineRaw : "";
	const lastLine = lastLineRaw === beginMarker || lastLineRaw === endMarker ? lastLineRaw : "";

	return {
		label: String(label == null ? "" : label),
		hasBegin: text.indexOf(beginMarker) >= 0,
		hasEnd: text.indexOf(endMarker) >= 0,
		newlineCount: (text.match(/\n/g) || []).length,
		length: text.length,
		startsWithBegin: text.indexOf(beginMarker) === 0,
		endsWithEnd: text.slice(-endMarker.length) === endMarker,
		hasLiteralBackslashN: text.indexOf("\\n") >= 0,
		firstLine: firstLine,
		lastLine: lastLine,
	};
}

// Attempt a safe diagnostic RSA signature without exposing signature bytes.
function trySignWithPrivateKeyForDiagnostics_(keyText) {
	try {
		Utilities.computeRsaSha256Signature("firebase-key-diagnostic", keyText);
		return { ok: true };
	} catch (err) {
		return { ok: false, error: errorMessage_(err) };
	}
}

// Normalize Firebase path.
function normalizeFirebasePath_(pathRaw) {
	return String(pathRaw == null ? "" : pathRaw)
		.trim()
		.replace(/\\/g, "/")
		.replace(/^[\/]+|[\/]+$/g, "")
		.replace(/\.\./g, "");
}

// Build Firebase JSON URL.
function buildFirebaseJsonUrl_(dbUrlRaw, pathRaw) {
	const dbUrl = normalizeFirebaseDbUrl_(dbUrlRaw);
	if (!dbUrl) throw new Error("Missing Firebase Realtime Database URL.");
	const safePath = normalizeFirebasePath_(pathRaw);
	if (/\.json(?:\?|$)/i.test(dbUrl)) {
		if (!safePath) return dbUrl;
		const base = dbUrl.replace(/\/+\.json/i, "");
		const encodedSegments = safePath
			.split("/")
			.filter((segment) => segment)
			.map((segment) => encodeURIComponent(segment));
		return base + "/" + encodedSegments.join("/") + ".json";
	}
	if (!safePath) return dbUrl + "/.json";
	const encodedSegments = safePath
		.split("/")
		.filter((segment) => segment)
		.map((segment) => encodeURIComponent(segment));
	return dbUrl + "/" + encodedSegments.join("/") + ".json";
}

// Build Firebase root JSON URL.
function buildFirebaseRootJsonUrl_(dbUrlRaw) {
	return buildFirebaseJsonUrl_(dbUrlRaw, "");
}

// Append a query parameter to a Firebase JSON URL.
function appendFirebaseJsonUrlQueryParam_(urlRaw, keyRaw, valueRaw) {
	const url = String(urlRaw == null ? "" : urlRaw);
	const key = encodeURIComponent(String(keyRaw == null ? "" : keyRaw));
	const value = encodeURIComponent(String(valueRaw == null ? "" : valueRaw));
	if (!url || !key) return url;
	const hashIndex = url.indexOf("#");
	const base = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
	const hash = hashIndex >= 0 ? url.slice(hashIndex) : "";
	return base + (base.indexOf("?") >= 0 ? "&" : "?") + key + "=" + value + hash;
}

// Append multiple query parameters to a Firebase JSON URL.
function appendFirebaseJsonUrlQueryParams_(urlRaw, paramsRaw) {
	let url = String(urlRaw == null ? "" : urlRaw);
	const params = paramsRaw && typeof paramsRaw === "object" ? paramsRaw : {};
	const keys = Object.keys(params);
	for (let i = 0; i < keys.length; i++) {
		const key = String(keys[i] == null ? "" : keys[i]).trim();
		if (!key) continue;
		const value = params[key];
		if (value === undefined || value === null) continue;
		url = appendFirebaseJsonUrlQueryParam_(url, key, value);
	}
	return url;
}

// Get Firebase config.
function getFirebaseConfig_() {
	if (firebaseConfigCache_) return firebaseConfigCache_;
	const config = {
		dbUrl: normalizeFirebaseDbUrl_(getRequiredScriptProperty_("FIREBASE_DB_URL")),
		clientEmail: String(getRequiredScriptProperty_("FIREBASE_CLIENT_EMAIL")).trim(),
		privateKey: legacyNormalizeFirebasePrivateKey_(getRequiredScriptProperty_("FIREBASE_PRIVATE_KEY")),
		tokenUri: String(getRequiredScriptProperty_("FIREBASE_TOKEN_URI")).trim(),
	};
	if (!config.dbUrl) throw new Error("Invalid FIREBASE_DB_URL Script Property.");
	if (!config.clientEmail) throw new Error("Invalid FIREBASE_CLIENT_EMAIL Script Property.");
	if (!config.privateKey) throw new Error("Invalid FIREBASE_PRIVATE_KEY Script Property.");
	if (!config.tokenUri) throw new Error("Invalid FIREBASE_TOKEN_URI Script Property.");
	firebaseConfigCache_ = config;
	return config;
}

// Handle utf8 string to bytes.
function utf8StringToBytes_(valueRaw) {
	return Utilities.newBlob(String(valueRaw == null ? "" : valueRaw)).getBytes();
}

// Handle utf8 bytes to string.
function utf8BytesToString_(bytesRaw) {
	return Utilities.newBlob(bytesRaw || []).getDataAsString("UTF-8");
}

// Handle base64 URL encode bytes.
function base64UrlEncodeBytes_(bytesRaw) {
	return Utilities.base64EncodeWebSafe(bytesRaw || []).replace(/=+$/g, "");
}

// Handle base64 URL encode utf8.
function base64UrlEncodeUtf8_(valueRaw) {
	return base64UrlEncodeBytes_(utf8StringToBytes_(valueRaw));
}

// Handle base64 URL decode to utf8.
function base64UrlDecodeToUtf8_(valueRaw) {
	let value = String(valueRaw == null ? "" : valueRaw).trim();
	if (!value) return "";
	const mod = value.length % 4;
	if (mod === 1) throw new Error("Invalid base64url payload length.");
	if (mod > 0) value += "====".slice(mod);
	const decoded = Utilities.base64DecodeWebSafe(value);
	return utf8BytesToString_(decoded);
}

// Handle needs Firebase key encoding.
function needsFirebaseKeyEncoding_(keyRaw) {
	const key = String(keyRaw == null ? "" : keyRaw);
	if (!key) return true;
	if (key.indexOf(FIREBASE_KEY_ENCODING_PREFIX) === 0) return true;
	if (/[.$#[\]\/]/.test(key)) return true;
	if (/[\u0000-\u001F\u007F]/.test(key)) return true;
	return false;
}

// Encode Firebase object key.
function encodeFirebaseObjectKey_(keyRaw) {
	const key = String(keyRaw == null ? "" : keyRaw);
	if (!needsFirebaseKeyEncoding_(key)) return key;
	return FIREBASE_KEY_ENCODING_PREFIX + base64UrlEncodeUtf8_(key);
}

// Decode Firebase object key.
function decodeFirebaseObjectKey_(keyRaw) {
	const key = String(keyRaw == null ? "" : keyRaw);
	if (key.indexOf(FIREBASE_KEY_ENCODING_PREFIX) !== 0) return key;
	const encodedPart = key.slice(FIREBASE_KEY_ENCODING_PREFIX.length);
	if (!encodedPart) throw new Error("Invalid Firebase encoded key with empty payload.");
	try {
		return base64UrlDecodeToUtf8_(encodedPart);
	} catch (err) {
		throw new Error("Invalid Firebase encoded key '" + key + "': " + errorMessage_(err));
	}
}

// Encode Firebase object keys recursive.
function encodeFirebaseObjectKeysRecursive_(valueRaw) {
	return transformFirebaseObjectKeysRecursive_(valueRaw, encodeFirebaseObjectKey_, "encoding", new Map());
}

// Decode Firebase object keys recursive.
function decodeFirebaseObjectKeysRecursive_(valueRaw) {
	return transformFirebaseObjectKeysRecursive_(valueRaw, decodeFirebaseObjectKey_, "decoding", new Map());
}

// One conversion per distinct key within this traversal. Player tags recur in
// war history and metrics; Apps Script Utilities calls for every occurrence can
// otherwise exhaust an execution. The memo is local and never survives a call.
function transformFirebaseObjectKeysRecursive_(valueRaw, transformKey, operation, keyMemo) {
	if (Array.isArray(valueRaw)) {
		const outArray = [];
		for (let i = 0; i < valueRaw.length; i++) outArray.push(transformFirebaseObjectKeysRecursive_(valueRaw[i], transformKey, operation, keyMemo));
		return outArray;
	}
	if (!valueRaw || typeof valueRaw !== "object") return valueRaw;
	const out = {};
	const keys = Object.keys(valueRaw);
	for (let i = 0; i < keys.length; i++) {
		const key = keys[i];
		if (!keyMemo.has(key)) keyMemo.set(key, transformKey(key));
		const transformedKey = keyMemo.get(key);
		if (Object.prototype.hasOwnProperty.call(out, transformedKey) && transformedKey !== key) {
			throw new Error("Firebase key " + operation + " collision for object key '" + key + "'.");
		}
		out[transformedKey] = transformFirebaseObjectKeysRecursive_(valueRaw[key], transformKey, operation, keyMemo);
	}
	return out;
}

// Clear Firebase access token cache.
function clearFirebaseAccessTokenCache_() {
	const cache = getScriptCacheSafe_();
	removeStringFromCache_(cache, FIREBASE_ACCESS_TOKEN_CACHE_KEY);
}

// Handle request Firebase access token.
function requestFirebaseAccessToken_() {
	const config = getFirebaseConfig_();
	const nowSeconds = Math.floor(Date.now() / 1000);
	const header = { alg: "RS256", typ: "JWT" };
	const claims = {
		iss: config.clientEmail,
		scope: FIREBASE_ACCESS_TOKEN_SCOPE,
		aud: config.tokenUri,
		iat: nowSeconds,
		exp: nowSeconds + 3600,
	};
	const encodedHeader = base64UrlEncodeUtf8_(JSON.stringify(header));
	const encodedClaims = base64UrlEncodeUtf8_(JSON.stringify(claims));
	const unsignedToken = encodedHeader + "." + encodedClaims;
	let signatureBytes = null;
	try {
		signatureBytes = Utilities.computeRsaSha256Signature(unsignedToken, config.privateKey);
	} catch (err) {
		throw new Error("Firebase private key could not be used for RSA signing: " + errorMessage_(err));
	}
	const assertion = unsignedToken + "." + base64UrlEncodeBytes_(signatureBytes);

	const response = UrlFetchApp.fetch(config.tokenUri, {
		method: "post",
		muteHttpExceptions: true,
		timeoutSeconds: getExternalRequestTimeoutSeconds_("FIREBASE_OAUTH_REQUEST_TIMEOUT_SECONDS", FIREBASE_OAUTH_REQUEST_TIMEOUT_SECONDS, 5, 25),
		payload: {
			grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
			assertion: assertion,
		},
	});
	const code = response && typeof response.getResponseCode === "function" ? Number(response.getResponseCode()) : 0;
	const text = response && typeof response.getContentText === "function" ? String(response.getContentText() || "") : "";
	if (!code || code < 200 || code >= 300) {
		throw new Error("Firebase token request failed (" + code + "): " + text);
	}
	let payload = null;
	try {
		payload = text ? JSON.parse(text) : null;
	} catch (err) {
		throw new Error("Firebase token endpoint returned invalid JSON.");
	}
	const accessToken = String(payload && payload.access_token ? payload.access_token : "").trim();
	const expiresIn = Math.max(60, Number(payload && payload.expires_in) || 3600);
	if (!accessToken) throw new Error("Firebase token endpoint response did not include access_token.");
	return { accessToken: accessToken, expiresIn: expiresIn };
}

// Get Firebase access token.
function getFirebaseAccessToken_(forceRefreshRaw) {
	const forceRefresh = !!forceRefreshRaw;
	const cache = getScriptCacheSafe_();
	if (!forceRefresh) {
		const cached = readStringFromCache_(cache, FIREBASE_ACCESS_TOKEN_CACHE_KEY);
		if (cached) return cached;
	}
	const tokenPayload = requestFirebaseAccessToken_();
	const ttl = Math.max(60, Math.floor(tokenPayload.expiresIn - FIREBASE_ACCESS_TOKEN_TTL_SAFETY_SECONDS));
	writeStringToCache_(cache, FIREBASE_ACCESS_TOKEN_CACHE_KEY, tokenPayload.accessToken, ttl);
	return tokenPayload.accessToken;
}

// Format Firebase request context for transport errors.
function formatFirebaseRequestContext_(contextRaw) {
	const context = contextRaw && typeof contextRaw === "object" ? contextRaw : {};
	const method = String(context.method == null ? "" : context.method).trim().toUpperCase();
	const path = normalizeFirebasePath_(context.path);
	if (method && path) return " for " + method + " /" + path;
	if (method) return " for " + method + " /";
	if (path) return " for /" + path;
	return "";
}

// Parse one Firebase JSON response.
function parseFirebaseJsonResponse_(responseRaw, contextRaw) {
	const response = responseRaw && typeof responseRaw === "object" ? responseRaw : null;
	const code = response && typeof response.getResponseCode === "function" ? Number(response.getResponseCode()) : 0;
	const text = response && typeof response.getContentText === "function" ? String(response.getContentText() || "") : "";
	const contextLabel = formatFirebaseRequestContext_(contextRaw);
	if (!code || code < 200 || code >= 300) {
		const failure = new Error("Firebase Realtime Database request failed" + contextLabel + " (" + code + "): " + text);
		failure.code = "FIREBASE_HTTP";
		failure.firebaseStatusCode = code;
		throw failure;
	}
	const trimmed = text.trim();
	if (!trimmed) return null;
	try {
		return JSON.parse(trimmed);
	} catch (err) {
		throw new Error("Firebase Realtime Database response is not valid JSON" + contextLabel + ": " + errorMessage_(err));
	}
}

// Identify the Apps Script daily UrlFetch quota failure without treating
// ordinary transient Firebase HTTP failures as quota exhaustion.
function isFirebaseDailyUrlFetchQuotaError_(errRaw) {
	const text = String(
		errRaw && typeof errRaw === "object"
			? [errRaw.message, errRaw.error, errRaw.stack].filter((value) => value != null).join(" ")
			: (errRaw == null ? "" : errRaw),
	).toLowerCase();
	return text.indexOf("urlfetch") >= 0 && (
		text.indexOf("too many times for one day") >= 0 ||
		text.indexOf("service invoked too many times") >= 0 ||
		text.indexOf("waiting for quota") >= 0 ||
		text.indexOf("an einem tag") >= 0 ||
		text.indexOf("zu häufig") >= 0
	);
}

// Realtime Database bandwidth limits are independent of Apps Script's UrlFetch quota.
function isFirebaseBandwidthQuotaError_(errRaw) {
	const message = errorMessage_(errRaw).toLowerCase();
	return message.indexOf("bandwidth quota exceeded") >= 0 || message.indexOf("download quota exceeded") >= 0;
}

// Preserve a resumable queue pause marker on a daily UrlFetch quota error.
function markFirebaseDailyUrlFetchQuotaError_(errRaw) {
	if (!isFirebaseDailyUrlFetchQuotaError_(errRaw)) return errRaw;
	try {
		const props = PropertiesService.getScriptProperties();
		const existingUntilMs = Math.max(0, Number(props.getProperty(RUNTIME_URLFETCH_QUOTA_COOLDOWN_UNTIL_PROPERTY) || 0));
		const cooldownUntilMs = Math.max(existingUntilMs, Date.now() + RUNTIME_URLFETCH_QUOTA_COOLDOWN_MS);
		props.setProperty(RUNTIME_URLFETCH_QUOTA_COOLDOWN_UNTIL_PROPERTY, String(cooldownUntilMs));
		if (typeof markRuntimeRecoveryNeeded_ === "function") {
			markRuntimeRecoveryNeeded_("urlFetchQuota", "daily-urlfetch-quota", {
				cooldownUntilMs: cooldownUntilMs,
			});
		}
	} catch (markerErr) {}
	if (errRaw && typeof errRaw === "object") {
		errRaw.firebaseDailyUrlFetchQuota = true;
		errRaw.autoRefreshDefer = true;
		errRaw.reason = "firebaseUrlFetchQuota";
	}
	return errRaw;
}

// Handle Firebase request JSON.
function firebaseRequestJson_(pathRaw, methodRaw, payloadRaw, queryParamsRaw) {
	const path = normalizeFirebasePath_(pathRaw);
	const method = String(methodRaw == null ? "GET" : methodRaw).trim().toUpperCase();
	if (!method) throw new Error("Firebase request method is required.");
	let url = appendFirebaseJsonUrlQueryParams_(buildFirebaseJsonUrl_(getFirebaseConfig_().dbUrl, path), queryParamsRaw);
	if (method !== "GET") {
		// Firebase echoes write payloads by default. Large active roster writes can
		// exceed transport response limits, so suppress write response bodies.
		url = appendFirebaseJsonUrlQueryParam_(url, "print", "silent");
	}

	// Handle do request.
	const doRequest = (forceTokenRefresh) => {
		if (typeof assertCloudflarePublishQueueDeadline_ === "function") assertCloudflarePublishQueueDeadline_(15000, "Firebase request");
		const accessToken = getFirebaseAccessToken_(forceTokenRefresh);
		const options = {
			method: method,
			muteHttpExceptions: true,
			timeoutSeconds: getExternalRequestTimeoutSeconds_("FIREBASE_REQUEST_TIMEOUT_SECONDS", FIREBASE_REQUEST_TIMEOUT_SECONDS, 5, 25),
			headers: {
				Authorization: "Bearer " + accessToken,
				Accept: "application/json",
			},
		};
		if (payloadRaw !== undefined) {
			if (typeof assertExecutionBudget_ === "function") assertExecutionBudget_(5000, "Firebase request serialization");
			if (typeof assertCloudflarePublishQueueDeadline_ === "function") assertCloudflarePublishQueueDeadline_(15000, "Firebase request serialization");
			options.contentType = "application/json";
			options.payload = JSON.stringify(payloadRaw);
		}
		return UrlFetchApp.fetch(url, options);
	};

	let response = null;
	let code = 0;
	try {
		response = doRequest(false);
		code = response && typeof response.getResponseCode === "function" ? Number(response.getResponseCode()) : 0;
		if (code === 401 || code === 403) {
			clearFirebaseAccessTokenCache_();
			response = doRequest(true);
			code = response && typeof response.getResponseCode === "function" ? Number(response.getResponseCode()) : 0;
		}
	} catch (err) {
		if (!isFirebaseDailyUrlFetchQuotaError_(err) && err && typeof err === "object" && !err.code) err.code = "FIREBASE_TRANSPORT";
		throw markFirebaseDailyUrlFetchQuotaError_(err);
	}

	try {
		return parseFirebaseJsonResponse_(response, { method: method, path: path });
	} catch (err) {
		throw markFirebaseDailyUrlFetchQuotaError_(err);
	}
}

// Read one Firebase response header case-insensitively. Apps Script returns
// either a plain object or a one-element array for repeated headers.
function getFirebaseResponseHeader_(responseRaw, nameRaw) {
	const response = responseRaw && typeof responseRaw === "object" ? responseRaw : null;
	const wanted = String(nameRaw || "").trim().toLowerCase();
	if (!response || !wanted || typeof response.getAllHeaders !== "function") return "";
	const headers = response.getAllHeaders() || {};
	const keys = Object.keys(headers);
	for (let i = 0; i < keys.length; i++) {
		if (String(keys[i]).toLowerCase() !== wanted) continue;
		const value = headers[keys[i]];
		return Array.isArray(value) ? String(value[0] || "") : String(value == null ? "" : value);
	}
	return "";
}

// Execute a Firebase request while retaining its ETag. Queue state mutations
// use this primitive for compare-and-swap rather than a network-held lock.
function firebaseRequestJsonWithEtag_(pathRaw, methodRaw, payloadRaw, queryParamsRaw) {
	const path = normalizeFirebasePath_(pathRaw);
	const method = String(methodRaw == null ? "GET" : methodRaw).trim().toUpperCase();
	if (!method) throw new Error("Firebase request method is required.");
	const queryParams = queryParamsRaw && typeof queryParamsRaw === "object" ? Object.assign({}, queryParamsRaw) : {};
	delete queryParams.ifMatch;
	let url = appendFirebaseJsonUrlQueryParams_(buildFirebaseJsonUrl_(getFirebaseConfig_().dbUrl, path), queryParams);
	// Firebase rejects conditional ETag writes when If-Match is combined with
	// print=silent. Queue CAS writes are small, so retain their response body;
	// non-conditional writes may still suppress the echoed payload.
	const hasIfMatch = !!(queryParamsRaw && queryParamsRaw.ifMatch);
	if (method !== "GET" && !hasIfMatch) url = appendFirebaseJsonUrlQueryParam_(url, "print", "silent");
	const config = getFirebaseConfig_();
	const doRequest = (forceTokenRefresh) => {
		if (typeof assertCloudflarePublishQueueDeadline_ === "function") assertCloudflarePublishQueueDeadline_(15000, "Firebase ETag request");
		const accessToken = getFirebaseAccessToken_(forceTokenRefresh);
		const headers = {
			Authorization: "Bearer " + accessToken,
			Accept: "application/json",
		};
		if (method === "GET") headers["X-Firebase-ETag"] = "true";
		if (hasIfMatch) headers["If-Match"] = String(queryParamsRaw.ifMatch);
		const options = {
			method: method,
			muteHttpExceptions: true,
			timeoutSeconds: getExternalRequestTimeoutSeconds_("FIREBASE_REQUEST_TIMEOUT_SECONDS", FIREBASE_REQUEST_TIMEOUT_SECONDS, 5, 25),
			headers: headers,
		};
		if (payloadRaw !== undefined) {
			if (typeof assertExecutionBudget_ === "function") assertExecutionBudget_(5000, "Firebase ETag serialization");
			if (typeof assertCloudflarePublishQueueDeadline_ === "function") assertCloudflarePublishQueueDeadline_(15000, "Firebase ETag serialization");
			options.contentType = "application/json";
			options.payload = JSON.stringify(payloadRaw);
		}
		return UrlFetchApp.fetch(url, options);
	};

	let response = null;
	try {
		response = doRequest(false);
		const code = response && typeof response.getResponseCode === "function" ? Number(response.getResponseCode()) : 0;
		if (code === 401 || code === 403) {
			clearFirebaseAccessTokenCache_();
			response = doRequest(true);
		}
	} catch (err) {
		throw markFirebaseDailyUrlFetchQuotaError_(err);
	}
	const code = response && typeof response.getResponseCode === "function" ? Number(response.getResponseCode()) : 0;
	if (code === 412) {
		const conflict = new Error("Firebase ETag compare-and-swap conflict" + formatFirebaseRequestContext_({ method, path }) + ".");
		conflict.code = "FIREBASE_ETAG_CONFLICT";
		throw conflict;
	}
	let value;
	try {
		value = parseFirebaseJsonResponse_(response, { method, path });
	} catch (err) {
		throw markFirebaseDailyUrlFetchQuotaError_(err);
	}
	const etag = getFirebaseResponseHeader_(response, "ETag") || getFirebaseResponseHeader_(response, "Etag");
	if (method === "GET" && !etag) {
		const missing = new Error("Firebase response did not include an ETag" + formatFirebaseRequestContext_({ method, path }) + ".");
		missing.code = "FIREBASE_ETAG_MISSING";
		throw missing;
	}
	return { value: value, etag: etag, responseCode: code };
}

// Build an error for queue phases that must retry instead of expanding failed
// batches into many serial Firebase calls.
function buildFirebaseBatchFallbackDisabledError_(operationRaw, detailRaw) {
	const operation = String(operationRaw == null ? "Firebase batch" : operationRaw).trim() || "Firebase batch";
	const detail = String(detailRaw == null ? "" : detailRaw).trim();
	const err = new Error(operation + " failed with queue fallback disabled" + (detail ? ": " + detail : "") + ".");
	err.name = "FirebaseBatchFallbackDisabledError";
	err.code = "FIREBASE_BATCH_DEFERRED";
	err.autoRefreshDefer = true;
	err.reason = "firebaseBatch";
	return markFirebaseDailyUrlFetchQuotaError_(err);
}

// Batch Firebase GET requests with per-entry fallback to the single-request path.
function firebaseBatchGetJson_(pathsRaw, optionsRaw) {
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const disableFallback = options.disableFallback === true || (typeof isExecutionDeadlineActive_ === "function" && isExecutionDeadlineActive_());
	const input = Array.isArray(pathsRaw) ? pathsRaw : [];
	const paths = [];
	const seen = {};
	for (let i = 0; i < input.length; i++) {
		const path = normalizeFirebasePath_(input[i]);
		if (!path || seen[path]) continue;
		seen[path] = true;
		paths.push(path);
	}
	const results = {};
	if (!paths.length) return results;

	const config = getFirebaseConfig_();
	const buildRequests = (forceTokenRefresh) => {
		const accessToken = getFirebaseAccessToken_(forceTokenRefresh);
		const requests = [];
		for (let i = 0; i < paths.length; i++) {
			requests.push({
				url: buildFirebaseJsonUrl_(config.dbUrl, paths[i]),
				method: "get",
				muteHttpExceptions: true,
				timeoutSeconds: getExternalRequestTimeoutSeconds_("FIREBASE_BATCH_REQUEST_TIMEOUT_SECONDS", FIREBASE_BATCH_REQUEST_TIMEOUT_SECONDS, 5, 25),
				headers: {
					Authorization: "Bearer " + accessToken,
					Accept: "application/json",
				},
			});
		}
		return requests;
	};
	const fallbackOne = (pathRaw) => firebaseRequestJson_(pathRaw, "GET");
	const fallbackAll = () => {
		if (disableFallback && typeof UrlFetchApp !== "undefined" && UrlFetchApp && typeof UrlFetchApp.fetchAll === "function") {
			throw buildFirebaseBatchFallbackDisabledError_("Firebase batch GET", "fetchAll failed");
		}
		for (let i = 0; i < paths.length; i++) {
			results[paths[i]] = fallbackOne(paths[i]);
		}
		return results;
	};

	let responses = null;
	try {
		if (typeof assertCloudflarePublishQueueDeadline_ === "function") assertCloudflarePublishQueueDeadline_(15000, "Firebase batch GET");
		responses = UrlFetchApp.fetchAll(buildRequests(false));
	} catch (err) {
		if (isFirebaseDailyUrlFetchQuotaError_(err)) throw markFirebaseDailyUrlFetchQuotaError_(err);
		if (disableFallback) throw buildFirebaseBatchFallbackDisabledError_("Firebase batch GET", errorMessage_(err));
		Logger.log("Firebase batch GET fetchAll failed; falling back to single GETs: %s", errorMessage_(err));
		return fallbackAll();
	}

	let hasAuthFailure = false;
	for (let i = 0; i < responses.length; i++) {
		const code = responses[i] && typeof responses[i].getResponseCode === "function" ? Number(responses[i].getResponseCode()) : 0;
		if (code === 401 || code === 403) {
			hasAuthFailure = true;
			break;
		}
	}
	if (hasAuthFailure) {
		clearFirebaseAccessTokenCache_();
		try {
			if (typeof assertCloudflarePublishQueueDeadline_ === "function") assertCloudflarePublishQueueDeadline_(15000, "Firebase batch GET auth retry");
			responses = UrlFetchApp.fetchAll(buildRequests(true));
		} catch (err) {
			if (isFirebaseDailyUrlFetchQuotaError_(err)) throw markFirebaseDailyUrlFetchQuotaError_(err);
			if (disableFallback) throw buildFirebaseBatchFallbackDisabledError_("Firebase batch GET auth retry", errorMessage_(err));
			Logger.log("Firebase batch GET auth retry failed; falling back to single GETs: %s", errorMessage_(err));
			return fallbackAll();
		}
	}

	for (let i = 0; i < paths.length; i++) {
		const path = paths[i];
		try {
			results[path] = parseFirebaseJsonResponse_(responses[i], { method: "GET", path: path });
		} catch (err) {
			if (disableFallback) throw buildFirebaseBatchFallbackDisabledError_("Firebase batch GET entry " + path, errorMessage_(err));
			Logger.log("Firebase batch GET entry failed path=%s; falling back to single GET: %s", path, errorMessage_(err));
			results[path] = fallbackOne(path);
		}
	}
	return results;
}

// Batch Firebase write requests with per-entry fallback to the single-request path.
function firebaseBatchWriteJson_(entriesRaw, optionsRaw) {
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const disableFallback = options.disableFallback === true || (typeof isExecutionDeadlineActive_ === "function" && isExecutionDeadlineActive_());
	const input = Array.isArray(entriesRaw) ? entriesRaw : [];
	const entries = [];
	for (let i = 0; i < input.length; i++) {
		const entry = input[i] && typeof input[i] === "object" ? input[i] : {};
		const path = normalizeFirebasePath_(entry.path);
		const method = String(entry.method == null ? "PUT" : entry.method).trim().toUpperCase() || "PUT";
		if (!path || method === "GET") continue;
		entries.push({
			path: path,
			method: method,
			payload: entry.payload,
		});
	}
	if (!entries.length) return [];

	const fallbackAll = () => {
		if (disableFallback && typeof UrlFetchApp !== "undefined" && UrlFetchApp && typeof UrlFetchApp.fetchAll === "function") {
			throw buildFirebaseBatchFallbackDisabledError_("Firebase batch write", "fetchAll failed");
		}
		const results = [];
		for (let i = 0; i < entries.length; i++) {
			results.push(firebaseRequestJson_(entries[i].path, entries[i].method, entries[i].payload));
		}
		return results;
	};
	if (typeof UrlFetchApp === "undefined" || !UrlFetchApp || typeof UrlFetchApp.fetchAll !== "function") {
		return fallbackAll();
	}

	const config = getFirebaseConfig_();
	const buildRequests = (forceTokenRefresh) => {
		const accessToken = getFirebaseAccessToken_(forceTokenRefresh);
		const requests = [];
		for (let i = 0; i < entries.length; i++) {
			const entry = entries[i];
			const request = {
				url: appendFirebaseJsonUrlQueryParam_(buildFirebaseJsonUrl_(config.dbUrl, entry.path), "print", "silent"),
				method: entry.method.toLowerCase(),
				muteHttpExceptions: true,
				timeoutSeconds: getExternalRequestTimeoutSeconds_("FIREBASE_BATCH_REQUEST_TIMEOUT_SECONDS", FIREBASE_BATCH_REQUEST_TIMEOUT_SECONDS, 5, 25),
				headers: {
					Authorization: "Bearer " + accessToken,
					Accept: "application/json",
				},
			};
			if (entry.payload !== undefined) {
				request.contentType = "application/json";
				request.payload = JSON.stringify(entry.payload);
			}
			requests.push(request);
		}
		return requests;
	};

	let responses = null;
	try {
		if (typeof assertCloudflarePublishQueueDeadline_ === "function") assertCloudflarePublishQueueDeadline_(15000, "Firebase batch write");
		responses = UrlFetchApp.fetchAll(buildRequests(false));
	} catch (err) {
		if (isFirebaseDailyUrlFetchQuotaError_(err)) throw markFirebaseDailyUrlFetchQuotaError_(err);
		if (disableFallback) throw buildFirebaseBatchFallbackDisabledError_("Firebase batch write", errorMessage_(err));
		Logger.log("Firebase batch write fetchAll failed; falling back to single writes: %s", errorMessage_(err));
		return fallbackAll();
	}

	let hasAuthFailure = false;
	for (let i = 0; i < responses.length; i++) {
		const code = responses[i] && typeof responses[i].getResponseCode === "function" ? Number(responses[i].getResponseCode()) : 0;
		if (code === 401 || code === 403) {
			hasAuthFailure = true;
			break;
		}
	}
	if (hasAuthFailure) {
		clearFirebaseAccessTokenCache_();
		try {
			if (typeof assertCloudflarePublishQueueDeadline_ === "function") assertCloudflarePublishQueueDeadline_(15000, "Firebase batch write auth retry");
			responses = UrlFetchApp.fetchAll(buildRequests(true));
		} catch (err) {
			if (isFirebaseDailyUrlFetchQuotaError_(err)) throw markFirebaseDailyUrlFetchQuotaError_(err);
			if (disableFallback) throw buildFirebaseBatchFallbackDisabledError_("Firebase batch write auth retry", errorMessage_(err));
			Logger.log("Firebase batch write auth retry failed; falling back to single writes: %s", errorMessage_(err));
			return fallbackAll();
		}
	}

	const results = [];
	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i];
		try {
			results.push(parseFirebaseJsonResponse_(responses[i], { method: entry.method, path: entry.path }));
		} catch (err) {
			if (disableFallback) throw buildFirebaseBatchFallbackDisabledError_("Firebase batch write entry " + entry.path, errorMessage_(err));
			Logger.log("Firebase batch write entry failed path=%s method=%s; falling back to single write: %s", entry.path, entry.method, errorMessage_(err));
			results.push(firebaseRequestJson_(entry.path, entry.method, entry.payload));
		}
	}
	return results;
}

// Write multiple exact child paths with one Firebase multi-location PATCH.
function firebaseBatchPutJson_(entriesRaw, optionsRaw) {
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const disableFallback = options.disableFallback === true || (typeof isExecutionDeadlineActive_ === "function" && isExecutionDeadlineActive_());
	const input = Array.isArray(entriesRaw) ? entriesRaw : [];
	const entries = [];
	for (let i = 0; i < input.length; i++) {
		const entry = input[i] && typeof input[i] === "object" ? input[i] : {};
		const path = normalizeFirebasePath_(entry.path);
		if (!path || entry.payload === undefined) continue;
		entries.push({
			path: path,
			payload: entry.payload,
		});
	}
	if (!entries.length) return null;

	const fallbackAll = () => {
		if (disableFallback && typeof UrlFetchApp !== "undefined" && UrlFetchApp && typeof UrlFetchApp.fetch === "function") {
			throw buildFirebaseBatchFallbackDisabledError_("Firebase multi-location PUT", "root PATCH failed");
		}
		const results = [];
		for (let i = 0; i < entries.length; i++) {
			results.push(firebaseRequestJson_(entries[i].path, "PUT", entries[i].payload));
		}
		return results;
	};
	if (typeof UrlFetchApp === "undefined" || !UrlFetchApp || typeof UrlFetchApp.fetch !== "function") {
		return fallbackAll();
	}

	const patch = {};
	if (typeof assertExecutionBudget_ === "function") assertExecutionBudget_(10000, "Firebase multi-location write serialization");
	for (let i = 0; i < entries.length; i++) {
		patch[entries[i].path] = entries[i].payload;
	}
	try {
		return firebaseRequestJson_("", "PATCH", patch);
	} catch (err) {
		if (isFirebaseDailyUrlFetchQuotaError_(err)) throw markFirebaseDailyUrlFetchQuotaError_(err);
		if (disableFallback) throw buildFirebaseBatchFallbackDisabledError_("Firebase multi-location PUT", errorMessage_(err));
		Logger.log("Firebase multi-location PUT failed; falling back to single writes: %s", errorMessage_(err));
		return fallbackAll();
	}
}

// Handle Firebase root request JSON.
function firebaseRootRequestJson_(methodRaw, payloadRaw) {
	return firebaseRequestJson_("", methodRaw, payloadRaw);
}

// Parse roster data text.
function parseRosterDataText_(text, sourceLabel) {
	const label = String(sourceLabel == null ? ACTIVE_ROSTER_FILENAME : sourceLabel).trim() || ACTIVE_ROSTER_FILENAME;
	const raw = String(text == null ? "" : text);
	if (!raw) {
		if (label === ACTIVE_ROSTER_FILENAME) {
			throw new Error("Missing " + label + " in Firebase Realtime Database /active.");
		}
		throw new Error("Missing " + label + ".");
	}
	try {
		return JSON.parse(raw);
	} catch (err) {
		throw new Error(label + " is not valid JSON:\n\n" + errorMessage_(err));
	}
}

// Decode and validate active roster payload.
function decodeAndValidateActiveRosterPayload_(encodedPayload, sourceLabelRaw) {
	if (!encodedPayload || typeof encodedPayload !== "object" || Array.isArray(encodedPayload)) {
		throw new Error("Missing or invalid active roster payload at " + String(sourceLabelRaw || "unknown") + ".");
	}
	const decodedPayload = decodeFirebaseObjectKeysRecursive_(encodedPayload);
	const rosterData = validateRosterData_(decodedPayload);
	const text = JSON.stringify(rosterData);
	return {
		text: text,
		rosterData: rosterData,
		source: String(sourceLabelRaw || "firebase"),
	};
}

// Normalize an active version id for Firebase path usage.
function normalizeActiveVersionId_(versionIdRaw) {
	return String(versionIdRaw == null ? "" : versionIdRaw)
		.trim()
		.replace(/[^A-Za-z0-9_.-]/g, "_")
		.slice(0, 160);
}

// Active version ids are shared by Firebase paths, Cloudflare object keys, and
// public/bot route segments. New ids therefore use one deliberately smaller
// alphabet that requires no Firebase or URL escaping. normalizeActiveVersionId_
// remains legacy-tolerant so already-written snapshots can still be read and
// migrated instead of being orphaned.
function isSafeActiveVersionId_(versionIdRaw) {
	const value = String(versionIdRaw == null ? "" : versionIdRaw).trim();
	return /^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/.test(value);
}

function sanitizeActiveVersionIdPrefix_(prefixRaw) {
	return String(prefixRaw == null ? "version" : prefixRaw)
		.trim()
		.replace(/[^A-Za-z0-9_-]/g, "_")
		.replace(/^_+/, "")
		.slice(0, 40) || "version";
}

// Create a new active version id.
function createActiveVersionId_(prefixRaw) {
	const prefix = sanitizeActiveVersionIdPrefix_(prefixRaw);
	const date = new Date();
	const timestamp = Utilities.formatDate(date, "Etc/UTC", "yyyyMMdd'T'HHmmss_SSS'Z'");
	const versionId = prefix + "-" + timestamp + "-" + Utilities.getUuid().slice(0, 8).replace(/[^A-Za-z0-9_-]/g, "_");
	if (!isSafeActiveVersionId_(versionId)) throw new Error("Unable to create a safe active version id.");
	return versionId;
}

// Produce one deterministic safe id for an unsafe legacy id. Determinism makes
// migration idempotent across retries and hard execution cutoffs.
function createMigratedActiveVersionId_(legacyVersionIdRaw, prefixRaw) {
	const legacyVersionId = String(legacyVersionIdRaw == null ? "" : legacyVersionIdRaw).trim();
	if (!legacyVersionId) throw new Error("Legacy active version id is required.");
	const prefix = sanitizeActiveVersionIdPrefix_(prefixRaw || "legacy-migration").slice(0, 32);
	const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, legacyVersionId);
	const suffix = Utilities.base64EncodeWebSafe(digest).replace(/=+$/g, "").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 32);
	const versionId = (prefix + "-" + suffix).slice(0, 160);
	if (!isSafeActiveVersionId_(versionId)) throw new Error("Unable to create a safe migrated active version id.");
	return versionId;
}

// Build a Firebase path below /activeVersions/{versionId}.
function buildActiveVersionPath_(versionIdRaw, childPathRaw) {
	const versionId = normalizeActiveVersionId_(versionIdRaw);
	if (!versionId) throw new Error("Active version id is required.");
	const basePath = buildFirebaseChildPath_(FIREBASE_ACTIVE_VERSIONS_PATH, encodeFirebaseObjectKey_(versionId));
	const childPath = normalizeFirebasePath_(childPathRaw);
	return childPath ? buildFirebaseChildPath_(basePath, childPath) : basePath;
}

// Read the currently published active version id.
function readPublishedActiveVersionId_() {
	const value = firebaseRequestJson_(FIREBASE_ACTIVE_PUBLISHED_CURRENT_VERSION_PATH, "GET");
	return normalizeActiveVersionId_(value);
}

// Address an unsafe legacy id exactly as it was stored. Encoding happens before
// any normalization so '.', '#', '/', brackets, and literal __FB64__ prefixes
// resolve to their original single Firebase child key.
function buildRawLegacyActiveVersionPath_(versionIdRaw, childPathRaw) {
	const versionId = String(versionIdRaw == null ? "" : versionIdRaw).trim();
	if (!versionId) throw new Error("Legacy active version id is required.");
	const basePath = buildFirebaseChildPath_(FIREBASE_ACTIVE_VERSIONS_PATH, encodeFirebaseObjectKey_(versionId));
	const childPath = normalizeFirebasePath_(childPathRaw);
	return childPath ? buildFirebaseChildPath_(basePath, childPath) : basePath;
}

function readPublishedActiveVersionIdRaw_() {
	return String(firebaseRequestJson_(FIREBASE_ACTIVE_PUBLISHED_CURRENT_VERSION_PATH, "GET") || "").trim().slice(0, 160);
}

// Build a small active-version manifest from a validated payload.
function buildActiveVersionManifestFromValidatedData_(versionIdRaw, validatedRosterData, optionsRaw) {
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const versionId = normalizeActiveVersionId_(versionIdRaw);
	const rosterData = validatedRosterData && typeof validatedRosterData === "object" ? validatedRosterData : {};
	const rosters = Array.isArray(rosterData.rosters) ? rosterData.rosters : [];
	const rosterIds = [];
	const connectedClanTags = [];
	const connectedClanSeen = {};
	for (let i = 0; i < rosters.length; i++) {
		const rosterId = String(rosters[i] && rosters[i].id ? rosters[i].id : "").trim();
		if (rosterId) rosterIds.push(rosterId);
		const clanTag = normalizeTag_(rosters[i] && rosters[i].connectedClanTag);
		if (clanTag && !connectedClanSeen[clanTag]) {
			connectedClanSeen[clanTag] = true;
			connectedClanTags.push(clanTag);
		}
	}
	const manifest = {
		versionId: versionId,
		status: String(options.status == null ? "published" : options.status).trim() || "published",
		source: String(options.source == null ? "" : options.source).trim(),
		runId: String(options.runId == null ? "" : options.runId).trim(),
		publishedAt: String(options.publishedAt == null ? "" : options.publishedAt).trim() || new Date().toISOString(),
		schemaVersion: typeof rosterData.schemaVersion === "number" && isFinite(rosterData.schemaVersion) ? rosterData.schemaVersion : 1,
		pageTitle: typeof rosterData.pageTitle === "string" ? rosterData.pageTitle : "",
		rosterOrder: Array.isArray(rosterData.rosterOrder) ? rosterData.rosterOrder.slice() : rosterIds.slice(),
		rosterIds: rosterIds,
		connectedClanTags: connectedClanTags,
		rosterPlayerTags: collectActiveVersionRosterPlayerTags_(rosters),
		rostersValidated: true,
		lastUpdatedAt: String(rosterData.lastUpdatedAt || ""),
		playerMetricsSchemaVersion: PLAYER_METRICS_SCHEMA_VERSION,
		playerMetricEntryCount: countPlayerMetricsEntries_(rosterData.playerMetrics),
		layoutVersion: FIREBASE_LAYOUT_VERSION,
	};
	if (rosterData.playerWarPerformance && typeof rosterData.playerWarPerformance === "object") {
		const performance = sanitizePlayerWarPerformanceStore_(rosterData.playerWarPerformance);
		manifest.playerWarPerformanceSchemaVersion = PLAYER_WAR_TRACKING_SCHEMA_VERSION;
		manifest.playerWarPerformanceEntryCount = Object.keys(performance.byTag || {}).length;
		manifest.playerWarPerformanceHash = String(performance.contentHash || hashPlayerWarValue_(performance));
		manifest.playerWarTrackingStage = normalizePlayerWarTrackingStage_(performance.stage);
		manifest.requiredShards = ["manifest", "rosters", "playerMetrics", "playerWarPerformance"];
	} else {
		manifest.requiredShards = ["manifest", "rosters", "playerMetrics"];
	}
	if (rosterData.publicConfig && typeof rosterData.publicConfig === "object") {
		manifest.publicConfig = rosterData.publicConfig;
	}
	if (options.sourceFingerprint) manifest.sourceFingerprint = String(options.sourceFingerprint || "");
	return manifest;
}

// Publish the current active version pointer atomically from readers' perspective.
function publishActiveRosterVersionPointer_(versionIdRaw, manifestRaw) {
	const versionId = normalizeActiveVersionId_(versionIdRaw);
	if (!versionId) throw new Error("Active version id is required.");
	if (!isSafeActiveVersionId_(versionId)) throw new Error("New active version ids must use only letters, digits, underscore, and hyphen.");
	const manifest = manifestRaw && typeof manifestRaw === "object" ? manifestRaw : { versionId: versionId };
	validateActiveVersionRequiredShards_(versionId, manifest);
	const pointer = {
		currentVersionId: versionId,
		updatedAt: String(manifest.publishedAt || new Date().toISOString()),
	};
	firebaseRequestJson_(FIREBASE_ACTIVE_PUBLISHED_CURRENT_MANIFEST_PATH, "PUT", encodeFirebaseObjectKeysRecursive_(manifest));
	firebaseRequestJson_(FIREBASE_ACTIVE_PUBLISHED_CURRENT_VERSION_PATH, "PUT", versionId);
	firebaseRequestJson_(FIREBASE_ACTIVE_PUBLISHED_PATH, "PATCH", pointer);
	return { versionId: versionId, manifest: manifest };
}

// Validate every schema-declared immutable shard before pointer commit.
function validateActiveVersionRequiredShards_(versionIdRaw, manifestRaw) {
	const versionId = normalizeActiveVersionId_(versionIdRaw);
	const manifest = manifestRaw && typeof manifestRaw === "object" ? manifestRaw : {};
	const required = Array.isArray(manifest.requiredShards) && manifest.requiredShards.length
		? manifest.requiredShards.map(String)
		: ["manifest", "rosters", "playerMetrics"];
	const objectChildren = required.filter(function (child) { return child !== "rosters"; });
	const paths = objectChildren.map(function (child) { return buildActiveVersionPath_(versionId, child); });
	const encodedByPath = firebaseBatchGetJson_(paths, { disableFallback: true });
	for (let i = 0; i < paths.length; i++) {
		const value = encodedByPath[paths[i]];
		if (!value || typeof value !== "object" || Array.isArray(value)) {
			throw new Error("Active version '" + versionId + "' is incomplete; missing required shard '" + objectChildren[i] + "'.");
		}
	}
	if (required.indexOf("rosters") >= 0 && manifest.rostersValidated !== true) {
		readActiveVersionRosterShards_(versionId, manifest);
	}
	if (required.indexOf("playerWarPerformance") >= 0) {
		const path = buildActiveVersionPath_(versionId, "playerWarPerformance");
		const performance = sanitizePlayerWarPerformanceStore_(decodeFirebaseObjectKeysRecursive_(encodedByPath[path]));
		if (toNonNegativeInt_(manifest.playerWarPerformanceSchemaVersion) !== PLAYER_WAR_TRACKING_SCHEMA_VERSION) {
			throw new Error("Active version player-war manifest schema is invalid.");
		}
		if (Object.keys(performance.byTag || {}).length !== toNonNegativeInt_(manifest.playerWarPerformanceEntryCount)) {
			throw new Error("Active version player-war entry count does not match its manifest.");
		}
		if (manifest.playerWarPerformanceHash && String(performance.contentHash || "") !== String(manifest.playerWarPerformanceHash)) {
			throw new Error("Active version player-war content hash does not match its manifest.");
		}
	}
	return { ok: true, versionId: versionId, requiredShards: required };
}

// Write a validated active payload into /activeVersions/{versionId} shards.
function writeActiveRosterVersionShards_(versionIdRaw, validatedRosterData, optionsRaw) {
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const versionId = normalizeActiveVersionId_(versionIdRaw);
	if (!versionId) throw new Error("Active version id is required.");
	if (!isSafeActiveVersionId_(versionId)) throw new Error("New active version ids must use only letters, digits, underscore, and hyphen.");
	const validated = validateRosterData_(validatedRosterData);
	const basePath = buildActiveVersionPath_(versionId, "");
	firebaseRequestJson_(basePath, "DELETE");
	const rosters = Array.isArray(validated.rosters) ? validated.rosters : [];
	for (let i = 0; i < rosters.length; i++) {
		const roster = rosters[i] && typeof rosters[i] === "object" ? rosters[i] : {};
		const rosterId = String(roster.id || "").trim();
		if (!rosterId) continue;
		firebaseRequestJson_(buildActiveVersionPath_(versionId, "rosters/" + encodeFirebaseObjectKey_(rosterId)), "PUT", encodeFirebaseObjectKeysRecursive_(roster));
	}
	const playerMetrics = sanitizePlayerMetricsStore_(validated.playerMetrics, validated.lastUpdatedAt || new Date().toISOString());
	firebaseRequestJson_(buildActiveVersionPath_(versionId, "playerMetrics"), "PUT", encodeFirebaseObjectKeysRecursive_(playerMetrics));
	if (validated.playerWarPerformance && typeof validated.playerWarPerformance === "object") {
		const performance = sanitizePlayerWarPerformanceStore_(validated.playerWarPerformance);
		firebaseRequestJson_(buildActiveVersionPath_(versionId, "playerWarPerformance"), "PUT", encodeFirebaseObjectKeysRecursive_(performance));
	}
	writeActiveVersionLinkedAccountTagIndex_(versionId, playerMetrics, {
		builtAt: validated.lastUpdatedAt || new Date().toISOString(),
	});
	const manifest = buildActiveVersionManifestFromValidatedData_(versionId, validated, options);
	firebaseRequestJson_(buildActiveVersionPath_(versionId, "manifest"), "PUT", encodeFirebaseObjectKeysRecursive_(manifest));
	if (options.publish === true) publishActiveRosterVersionPointer_(versionId, manifest);
	return { versionId: versionId, manifest: manifest, rosterData: validated };
}

// Read active-version roster shards. Prefer the roster ids in the small
// manifest so callers do not have to download the whole /rosters node in one
// request.
function readActiveVersionRosterShards_(versionIdRaw, manifestRaw) {
	const versionId = normalizeActiveVersionId_(versionIdRaw);
	if (!versionId) throw new Error("Active version id is required.");
	const manifest = manifestRaw && typeof manifestRaw === "object" ? manifestRaw : {};
	const rosterIdsRaw = Array.isArray(manifest.rosterIds) ? manifest.rosterIds : [];
	const rosterIds = [];
	const seen = {};
	for (let i = 0; i < rosterIdsRaw.length; i++) {
		const rosterId = String(rosterIdsRaw[i] == null ? "" : rosterIdsRaw[i]).trim();
		if (!rosterId || seen[rosterId]) continue;
		seen[rosterId] = true;
		rosterIds.push(rosterId);
	}
	if (rosterIds.length) {
		const paths = [];
		const rosterIdByPath = {};
		for (let i = 0; i < rosterIds.length; i++) {
			const path = buildActiveVersionPath_(versionId, "rosters/" + encodeFirebaseObjectKey_(rosterIds[i]));
			paths.push(path);
			rosterIdByPath[path] = rosterIds[i];
		}
		const encodedByPath = firebaseBatchGetJson_(paths);
		const rosters = [];
		const rosterMap = {};
		for (let i = 0; i < paths.length; i++) {
			const path = paths[i];
			const rosterId = rosterIdByPath[path];
			const encodedRoster = encodedByPath[path];
			if (!encodedRoster || typeof encodedRoster !== "object" || Array.isArray(encodedRoster)) {
				throw new Error("Missing active version roster shard '" + rosterId + "' for " + versionId + ".");
			}
			const roster = decodeFirebaseObjectKeysRecursive_(encodedRoster);
			if (!roster || typeof roster !== "object" || Array.isArray(roster)) {
				throw new Error("Invalid active version roster shard '" + rosterId + "' for " + versionId + ".");
			}
			rosters.push(roster);
			rosterMap[rosterId] = roster;
		}
		return { rosterIds: rosterIds, rosters: rosters, rosterMap: rosterMap };
	}
	const encodedRosters = firebaseRequestJson_(buildActiveVersionPath_(versionId, "rosters"), "GET");
	if (!encodedRosters || typeof encodedRosters !== "object" || Array.isArray(encodedRosters)) {
		throw new Error("Missing active version rosters for " + versionId + ".");
	}
	const rosterMap = decodeFirebaseObjectKeysRecursive_(encodedRosters);
	const fallbackRosterIds = Object.keys(rosterMap);
	const rosters = [];
	for (let i = 0; i < fallbackRosterIds.length; i++) {
		const rosterId = String(fallbackRosterIds[i] == null ? "" : fallbackRosterIds[i]).trim();
		if (!rosterId) continue;
		const roster = rosterMap[rosterId] && typeof rosterMap[rosterId] === "object" ? rosterMap[rosterId] : null;
		if (!roster) throw new Error("Missing active version roster shard '" + rosterId + "' for " + versionId + ".");
		rosters.push(roster);
	}
	return { rosterIds: fallbackRosterIds, rosters: rosters, rosterMap: rosterMap };
}

// Reconstruct a validated active payload from /activeVersions/{versionId} shards.
function readActiveRosterSnapshotFromVersion_(versionIdRaw) {
	const versionId = normalizeActiveVersionId_(versionIdRaw);
	if (!versionId) throw new Error("Active version id is required.");
	const encodedManifest = firebaseRequestJson_(buildActiveVersionPath_(versionId, "manifest"), "GET");
	if (!encodedManifest || typeof encodedManifest !== "object" || Array.isArray(encodedManifest)) {
		throw new Error("Missing active version manifest for " + versionId + ".");
	}
	const manifest = decodeFirebaseObjectKeysRecursive_(encodedManifest);
	const rosterShardResult = readActiveVersionRosterShards_(versionId, manifest);
	const rosterIds = rosterShardResult.rosterIds;
	const rosters = rosterShardResult.rosters;
	const encodedPlayerMetrics = firebaseRequestJson_(buildActiveVersionPath_(versionId, "playerMetrics"), "GET");
	if (!encodedPlayerMetrics || typeof encodedPlayerMetrics !== "object" || Array.isArray(encodedPlayerMetrics)) {
		throw new Error("Missing active version player metrics for " + versionId + ".");
	}
	const playerMetrics = decodeFirebaseObjectKeysRecursive_(encodedPlayerMetrics);
	const payload = {
		schemaVersion: typeof manifest.schemaVersion === "number" && isFinite(manifest.schemaVersion) ? manifest.schemaVersion : 1,
		pageTitle: typeof manifest.pageTitle === "string" ? manifest.pageTitle : "",
		rosterOrder: Array.isArray(manifest.rosterOrder) ? manifest.rosterOrder : rosterIds,
		rosters: rosters,
		playerMetrics: playerMetrics,
	};
	const requiresPlayerWarPerformance =
		(Array.isArray(manifest.requiredShards) && manifest.requiredShards.indexOf("playerWarPerformance") >= 0) ||
		toNonNegativeInt_(manifest.playerWarPerformanceSchemaVersion) >= PLAYER_WAR_TRACKING_SCHEMA_VERSION;
	if (requiresPlayerWarPerformance) {
		const encodedPerformance = firebaseRequestJson_(buildActiveVersionPath_(versionId, "playerWarPerformance"), "GET");
		if (!encodedPerformance || typeof encodedPerformance !== "object" || Array.isArray(encodedPerformance)) {
			throw new Error("Missing active version player-war performance for " + versionId + ".");
		}
		payload.playerWarPerformance = decodeFirebaseObjectKeysRecursive_(encodedPerformance);
	}
	if (manifest.lastUpdatedAt) payload.lastUpdatedAt = String(manifest.lastUpdatedAt || "");
	if (manifest.publicConfig && typeof manifest.publicConfig === "object") payload.publicConfig = manifest.publicConfig;
	const rosterData = validateRosterData_(payload);
	return {
		text: JSON.stringify(rosterData),
		rosterData: rosterData,
		source: "firebase:/activeVersions/" + versionId,
		versionId: versionId,
		manifest: manifest,
	};
}

// Reconstruct only roster layout from immutable shards. Several control-plane
// callers need clan/roster membership but never inspect player history. Keeping
// playerMetrics empty avoids downloading the dominant active-version object.
function readActiveRosterLayoutSnapshotFromVersion_(versionIdRaw) {
	const versionId = normalizeActiveVersionId_(versionIdRaw);
	if (!versionId) throw new Error("Active version id is required.");
	const encodedManifest = firebaseRequestJson_(buildActiveVersionPath_(versionId, "manifest"), "GET");
	if (!encodedManifest || typeof encodedManifest !== "object" || Array.isArray(encodedManifest)) {
		throw new Error("Missing active version manifest for " + versionId + ".");
	}
	const manifest = decodeFirebaseObjectKeysRecursive_(encodedManifest);
	const rosterShardResult = readActiveVersionRosterShards_(versionId, manifest);
	const payload = {
		schemaVersion: typeof manifest.schemaVersion === "number" && isFinite(manifest.schemaVersion) ? manifest.schemaVersion : 1,
		pageTitle: typeof manifest.pageTitle === "string" ? manifest.pageTitle : "",
		rosterOrder: Array.isArray(manifest.rosterOrder) ? manifest.rosterOrder : rosterShardResult.rosterIds,
		rosters: rosterShardResult.rosters,
		playerMetrics: createEmptyPlayerMetricsStore_(),
	};
	if (manifest.lastUpdatedAt) payload.lastUpdatedAt = String(manifest.lastUpdatedAt || "");
	if (manifest.publicConfig && typeof manifest.publicConfig === "object") payload.publicConfig = manifest.publicConfig;
	const rosterData = validateRosterData_(payload);
	return {
		text: JSON.stringify(rosterData),
		rosterData: rosterData,
		source: "firebase:/activeVersions/" + versionId + " (roster-layout)",
		versionId: versionId,
		manifest: manifest,
		layoutOnly: true,
	};
}

// Require an exact, newly-generated active-version id. Admin V2 uses this
// stricter boundary so a malformed caller value can never normalize into a
// different valid generation.
function requireExactSafeActiveVersionId_(versionIdRaw, labelRaw) {
	const label = String(labelRaw == null ? "Active version id" : labelRaw).trim() || "Active version id";
	const versionId = String(versionIdRaw == null ? "" : versionIdRaw).trim();
	if (!versionId || !isSafeActiveVersionId_(versionId) || normalizeActiveVersionId_(versionId) !== versionId) {
		const err = new Error(label + " is missing or invalid.");
		err.code = "ADMIN_ACTIVE_VERSION_INVALID";
		throw err;
	}
	return versionId;
}

// Reconstruct one exact immutable generation with a preloaded manifest and one
// parallel Firebase batch for every remaining required data shard.
function readActiveRosterSnapshotFromVersionBatchedExact_(versionIdRaw, encodedManifestRaw) {
	const versionId = requireExactSafeActiveVersionId_(versionIdRaw, "Active version id");
	const encodedManifest = encodedManifestRaw === undefined
		? firebaseRequestJson_(buildActiveVersionPath_(versionId, "manifest"), "GET")
		: encodedManifestRaw;
	if (!encodedManifest || typeof encodedManifest !== "object" || Array.isArray(encodedManifest)) {
		throw new Error("Missing active version manifest for " + versionId + ".");
	}
	const manifest = decodeFirebaseObjectKeysRecursive_(encodedManifest);
	if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) || String(manifest.versionId || "").trim() !== versionId) {
		throw new Error("Active version manifest does not match requested version " + versionId + ".");
	}
	const supportedEditingRosterSchemaVersion = ADMIN_EDITING_ROSTER_SCHEMA_VERSION;
	const manifestRosterSchemaVersion = Number(manifest.schemaVersion);
	if (
		!isFinite(manifestRosterSchemaVersion) ||
		manifestRosterSchemaVersion !== supportedEditingRosterSchemaVersion
	) {
		throw new Error("Active version roster schema is unsupported for admin editing.");
	}

	const requiredShardsRaw = Array.isArray(manifest.requiredShards) ? manifest.requiredShards : null;
	if (!requiredShardsRaw || !requiredShardsRaw.length) {
		throw new Error("Active version manifest is missing requiredShards for " + versionId + ".");
	}
	const knownRequiredShards = ["manifest", "rosters", "playerMetrics", "playerWarPerformance"];
	const requiredShardSeen = {};
	for (let i = 0; i < requiredShardsRaw.length; i++) {
		const shardName = String(requiredShardsRaw[i] == null ? "" : requiredShardsRaw[i]).trim();
		if (!shardName || knownRequiredShards.indexOf(shardName) < 0) {
			throw new Error("Active version manifest declares unsupported required shard '" + shardName + "'.");
		}
		if (requiredShardSeen[shardName]) {
			throw new Error("Active version manifest declares duplicate required shard '" + shardName + "'.");
		}
		requiredShardSeen[shardName] = true;
	}
	const mandatoryShards = ["manifest", "rosters", "playerMetrics"];
	for (let i = 0; i < mandatoryShards.length; i++) {
		if (!requiredShardSeen[mandatoryShards[i]]) {
			throw new Error("Active version manifest is missing required shard '" + mandatoryShards[i] + "'.");
		}
	}
	const performanceMetadataKeys = [
		"playerWarPerformanceSchemaVersion",
		"playerWarPerformanceEntryCount",
		"playerWarPerformanceHash",
	];
	const hasPerformanceMetadata = performanceMetadataKeys.some(function (key) {
		return Object.prototype.hasOwnProperty.call(manifest, key);
	});
	const requiresPlayerWarPerformance = requiredShardSeen.playerWarPerformance === true;
	if (requiresPlayerWarPerformance !== hasPerformanceMetadata) {
		throw new Error("Active version manifest has inconsistent playerWarPerformance metadata.");
	}

	if (!Array.isArray(manifest.rosterIds)) {
		throw new Error("Active version manifest is missing rosterIds for " + versionId + ".");
	}
	const rosterIdsRaw = manifest.rosterIds;
	const rosterIds = [];
	const rosterIdSeen = {};
	for (let i = 0; i < rosterIdsRaw.length; i++) {
		const rosterId = String(rosterIdsRaw[i] == null ? "" : rosterIdsRaw[i]).trim();
		if (!rosterId || rosterIdSeen[rosterId]) {
			throw new Error("Active version manifest contains an invalid or duplicate roster id.");
		}
		rosterIdSeen[rosterId] = true;
		rosterIds.push(rosterId);
	}
	if (!Array.isArray(manifest.rosterOrder) || manifest.rosterOrder.length !== rosterIds.length) {
		throw new Error("Active version rosterOrder does not cover every manifest roster.");
	}
	const rosterOrder = [];
	const rosterOrderSeen = {};
	for (let i = 0; i < manifest.rosterOrder.length; i++) {
		const rosterId = String(manifest.rosterOrder[i] == null ? "" : manifest.rosterOrder[i]).trim();
		if (!rosterId || !rosterIdSeen[rosterId] || rosterOrderSeen[rosterId]) {
			throw new Error("Active version rosterOrder is not a unique manifest roster permutation.");
		}
		rosterOrderSeen[rosterId] = true;
		rosterOrder.push(rosterId);
	}

	const rostersPath = buildActiveVersionPath_(versionId, "rosters");
	const metricsPath = buildActiveVersionPath_(versionId, "playerMetrics");
	const performancePath = requiresPlayerWarPerformance
		? buildActiveVersionPath_(versionId, "playerWarPerformance")
		: "";
	const paths = [rostersPath, metricsPath];
	if (performancePath) paths.push(performancePath);
	const encodedByPath = firebaseBatchGetJson_(paths);

	const encodedRosters = encodedByPath[rostersPath];
	if (!encodedRosters || typeof encodedRosters !== "object" || Array.isArray(encodedRosters)) {
		throw new Error("Missing active version rosters for " + versionId + ".");
	}
	const rosterMap = decodeFirebaseObjectKeysRecursive_(encodedRosters);
	if (!isPlainObject_(rosterMap)) {
		throw new Error("Active version roster shard is invalid for " + versionId + ".");
	}
	const rosterMapKeys = Object.keys(rosterMap);
	if (rosterMapKeys.length !== rosterIds.length) {
		throw new Error("Active version roster map does not match manifest rosterIds.");
	}
	for (let i = 0; i < rosterMapKeys.length; i++) {
		if (!rosterIdSeen[rosterMapKeys[i]]) {
			throw new Error("Active version roster map contains an undeclared roster id '" + rosterMapKeys[i] + "'.");
		}
	}
	const rosters = [];
	for (let i = 0; i < rosterIds.length; i++) {
		const rosterId = rosterIds[i];
		const roster = rosterMap[rosterId];
		if (!isPlainObject_(roster) || String(roster.id || "").trim() !== rosterId) {
			throw new Error("Active version roster '" + rosterId + "' does not match its manifest identity.");
		}
		rosters.push(roster);
	}

	const encodedPlayerMetrics = encodedByPath[metricsPath];
	if (!encodedPlayerMetrics || typeof encodedPlayerMetrics !== "object" || Array.isArray(encodedPlayerMetrics)) {
		throw new Error("Missing active version player metrics for " + versionId + ".");
	}
	const playerMetrics = decodeFirebaseObjectKeysRecursive_(encodedPlayerMetrics);
	if (!isPlainObject_(playerMetrics) || !isPlainObject_(playerMetrics.byTag)) {
		throw new Error("Active version playerMetrics shard is invalid for " + versionId + ".");
	}
	assertCanonicalPlayerMetricsStore_(playerMetrics, "active version playerMetrics");
	const metricsSchemaVersion = Number(playerMetrics.schemaVersion);
	const manifestMetricsSchemaVersion = Number(manifest.playerMetricsSchemaVersion);
	if (
		!isFinite(metricsSchemaVersion) ||
		!isFinite(manifestMetricsSchemaVersion) ||
		metricsSchemaVersion !== manifestMetricsSchemaVersion ||
		manifestMetricsSchemaVersion !== PLAYER_METRICS_SCHEMA_VERSION
	) {
		throw new Error("Active version playerMetrics schema does not match its manifest.");
	}
	const manifestMetricEntryCount = Number(manifest.playerMetricEntryCount);
	if (
		!isFinite(manifestMetricEntryCount) ||
		manifestMetricEntryCount < 0 ||
		Math.floor(manifestMetricEntryCount) !== manifestMetricEntryCount ||
		Object.keys(playerMetrics.byTag).length !== manifestMetricEntryCount
	) {
		throw new Error("Active version playerMetrics entry count does not match its manifest.");
	}

	const payload = {
		schemaVersion: manifestRosterSchemaVersion,
		pageTitle: typeof manifest.pageTitle === "string" ? manifest.pageTitle : "",
		rosterOrder: rosterOrder,
		rosters: rosters,
		playerMetrics: playerMetrics,
	};
	if (performancePath) {
		const encodedPerformance = encodedByPath[performancePath];
		if (!encodedPerformance || typeof encodedPerformance !== "object" || Array.isArray(encodedPerformance)) {
			throw new Error("Missing active version player-war performance for " + versionId + ".");
		}
		const decodedPerformance = decodeFirebaseObjectKeysRecursive_(encodedPerformance);
		if (!isPlainObject_(decodedPerformance) || !isPlainObject_(decodedPerformance.byTag)) {
			throw new Error("Active version playerWarPerformance shard is invalid for " + versionId + ".");
		}
		const performanceSchemaVersion = Number(decodedPerformance.schemaVersion);
		const manifestPerformanceSchemaVersion = Number(manifest.playerWarPerformanceSchemaVersion);
		if (
			!isFinite(performanceSchemaVersion) ||
			!isFinite(manifestPerformanceSchemaVersion) ||
			performanceSchemaVersion !== manifestPerformanceSchemaVersion ||
			manifestPerformanceSchemaVersion !== PLAYER_WAR_TRACKING_SCHEMA_VERSION
		) {
			throw new Error("Active version playerWarPerformance schema does not match its manifest.");
		}
		const manifestPerformanceEntryCount = Number(manifest.playerWarPerformanceEntryCount);
		if (
			!isFinite(manifestPerformanceEntryCount) ||
			manifestPerformanceEntryCount < 0 ||
			Math.floor(manifestPerformanceEntryCount) !== manifestPerformanceEntryCount ||
			Object.keys(decodedPerformance.byTag).length !== manifestPerformanceEntryCount
		) {
			throw new Error("Active version playerWarPerformance entry count does not match its manifest.");
		}
		const manifestPerformanceHash = String(manifest.playerWarPerformanceHash || "").trim();
		const decodedPerformanceHash = String(decodedPerformance.contentHash || "").trim();
		if (!manifestPerformanceHash || !decodedPerformanceHash || decodedPerformanceHash !== manifestPerformanceHash) {
			throw new Error("Active version playerWarPerformance hash does not match its manifest.");
		}
		const performance = sanitizePlayerWarPerformanceStore_(decodedPerformance);
		if (
			Object.keys(performance.byTag || {}).length !== manifestPerformanceEntryCount ||
			String(performance.contentHash || "") !== manifestPerformanceHash
		) {
			throw new Error("Active version playerWarPerformance canonical content does not match its manifest.");
		}
		payload.playerWarPerformance = performance;
	}
	if (manifest.lastUpdatedAt) payload.lastUpdatedAt = String(manifest.lastUpdatedAt || "");
	if (manifest.publicConfig && typeof manifest.publicConfig === "object") payload.publicConfig = manifest.publicConfig;
	// The manifest counts stored entries. Auto-refresh can copy them across an
	// age cutoff, and the next roster write applies retention to the new version.
	const rosterData = validateRosterData_(payload, { preserveAgedPlayerMetrics: true });
	if (Number(rosterData.schemaVersion) !== supportedEditingRosterSchemaVersion) {
		throw new Error("Active version canonical roster schema is unsupported for admin editing.");
	}
	if (
		Number(rosterData.playerMetrics && rosterData.playerMetrics.schemaVersion) !== manifestMetricsSchemaVersion ||
		countPlayerMetricsEntries_(rosterData.playerMetrics) !== manifestMetricEntryCount
	) {
		throw new Error("Active version canonical playerMetrics content does not match its manifest.");
	}
	if (
		requiresPlayerWarPerformance &&
		(
			!rosterData.playerWarPerformance ||
			Number(rosterData.playerWarPerformance.schemaVersion) !== Number(manifest.playerWarPerformanceSchemaVersion) ||
			Object.keys(rosterData.playerWarPerformance.byTag || {}).length !== Number(manifest.playerWarPerformanceEntryCount) ||
			String(rosterData.playerWarPerformance.contentHash || "") !== String(manifest.playerWarPerformanceHash || "").trim()
		)
	) {
		throw new Error("Active version canonical playerWarPerformance content does not match its manifest.");
	}
	return {
		text: JSON.stringify(rosterData),
		rosterData: rosterData,
		source: "firebase:/activeVersions/" + versionId + " (exact-batched)",
		versionId: versionId,
		manifest: manifest,
	};
}

// Read the exact currently-published generation. The pointer and immutable
// manifest share the first request round; all large shards share the second.
function readExactPublishedActiveRosterSnapshot_(expectedVersionIdRaw) {
	const expectedVersionId = requireExactSafeActiveVersionId_(expectedVersionIdRaw, "Expected source version id");
	const manifestPath = buildActiveVersionPath_(expectedVersionId, "manifest");
	const encodedByPath = firebaseBatchGetJson_([
		FIREBASE_ACTIVE_PUBLISHED_CURRENT_VERSION_PATH,
		manifestPath,
	]);
	const currentVersionId = String(encodedByPath[FIREBASE_ACTIVE_PUBLISHED_CURRENT_VERSION_PATH] || "").trim();
	if (currentVersionId !== expectedVersionId) {
		const err = new Error("The active roster version changed while this admin workspace was loading. Reload before publishing.");
		err.code = "ADMIN_ACTIVE_VERSION_CONFLICT";
		throw err;
	}
	return readActiveRosterSnapshotFromVersionBatchedExact_(expectedVersionId, encodedByPath[manifestPath]);
}

// Read the published roster layout with the complete active snapshot retained
// as a compatibility fallback for legacy or partially-published generations.
function readActiveRosterLayoutSnapshot_() {
	const versionId = readPublishedActiveVersionId_();
	if (versionId) {
		try {
			return readActiveRosterLayoutSnapshotFromVersion_(versionId);
		} catch (err) {
			Logger.log("Unable to read published roster layout '%s'; falling back to the validated active snapshot: %s", versionId, errorMessage_(err));
		}
	}
	const snapshot = readActiveRosterSnapshot_();
	return Object.assign({}, snapshot, { layoutFallback: true });
}

// Handle read legacy root active roster snapshot or null.
function readLegacyRootActiveRosterSnapshotOrNull_() {
	const encodedRoot = firebaseRootRequestJson_("GET");
	if (!encodedRoot || typeof encodedRoot !== "object" || Array.isArray(encodedRoot)) return null;
	try {
		return decodeAndValidateActiveRosterPayload_(encodedRoot, "firebase:/ (legacy-root)");
	} catch (err) {
		return null;
	}
}

// Handle read active roster snapshot from Firebase.
function readActiveRosterSnapshotFromFirebase_() {
	const versionId = readPublishedActiveVersionId_();
	if (versionId) {
		try {
			return readActiveRosterSnapshotFromVersion_(versionId);
		} catch (err) {
			Logger.log("Unable to read published active version '%s'; falling back to /active: %s", versionId, errorMessage_(err));
		}
	}
	const encodedPayload = firebaseRequestJson_(FIREBASE_ACTIVE_PATH, "GET");
	if (encodedPayload != null) {
		return decodeAndValidateActiveRosterPayload_(encodedPayload, "firebase:/active");
	}
	throw new Error("Missing active roster payload at /active. Run migrateLegacyFirebaseRootToNamespacedLayout_() if this database still uses the old root layout.");
}

// Collect the exact public roster membership represented by immutable roster
// shards. Keeping this compact list in the manifest lets request-time
// authorization avoid reconstructing the much larger playerMetrics shard.
function collectActiveVersionRosterPlayerTags_(rostersRaw) {
	const rosters = Array.isArray(rostersRaw) ? rostersRaw : [];
	const seen = {};
	const tags = [];
	for (let i = 0; i < rosters.length; i++) {
		const roster = rosters[i] && typeof rosters[i] === "object" ? rosters[i] : {};
		const players = []
			.concat(Array.isArray(roster.main) ? roster.main : [])
			.concat(Array.isArray(roster.subs) ? roster.subs : [])
			.concat(Array.isArray(roster.missing) ? roster.missing : []);
		for (let j = 0; j < players.length; j++) {
			const tag = normalizeTag_(players[j] && players[j].tag);
			if (!tag || seen[tag]) continue;
			seen[tag] = true;
			tags.push(tag);
		}
	}
	tags.sort();
	return tags;
}

// Normalize and deduplicate the small set of player tags a request actually
// needs. Event leaderboards typically contain only a handful of accounts.
function normalizeActivePlayerMetricsSubsetTags_(tagsRaw) {
	const input = Array.isArray(tagsRaw) ? tagsRaw : [];
	const seen = {};
	const tags = [];
	for (let i = 0; i < input.length; i++) {
		const tag = normalizeTag_(input[i]);
		if (!tag || seen[tag]) continue;
		seen[tag] = true;
		tags.push(tag);
	}
	tags.sort();
	return tags;
}

// Build a compact, derived identity index for an immutable active version. The
// index stores only candidate player tags; request-time callers still verify
// every candidate against the canonical metric entry before granting access.
function buildActiveVersionLinkedAccountTagIndexManifest_(versionIdRaw, optionsRaw) {
	const versionId = normalizeActiveVersionId_(versionIdRaw);
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	if (!versionId) throw new Error("Active version id is required.");
	const manifest = {
		schemaVersion: FIREBASE_ACTIVE_LINKED_ACCOUNT_TAG_INDEX_SCHEMA_VERSION,
		versionId: versionId,
		complete: true,
		builtAt: String(options.builtAt || new Date().toISOString()),
	};
	if (options.metricEntryCount != null) manifest.metricEntryCount = toNonNegativeInt_(options.metricEntryCount);
	if (options.linkedTagCount != null) manifest.linkedTagCount = toNonNegativeInt_(options.linkedTagCount);
	return manifest;
}

function buildActiveVersionLinkedAccountTagIndexEntryWrites_(versionIdRaw, tagRaw, metricEntryRaw) {
	const versionId = normalizeActiveVersionId_(versionIdRaw);
	const tag = normalizeTag_(tagRaw);
	const entry = metricEntryRaw && typeof metricEntryRaw === "object" && !Array.isArray(metricEntryRaw) ? metricEntryRaw : {};
	if (!versionId || !tag) return [];
	const identity = sanitizePlayerMetricsIdentity_(entry.identity, tag, entry.identity && entry.identity.name);
	if (!identity || !hasCanonicalDiscordIdentity_(identity)) return [];
	const discordId = sanitizeDiscordIdValue_(identity.discordId);
	const discordUsername = sanitizeDiscordUsernameValue_(identity.discordUsername);
	let lookupPath = "";
	if (discordId) {
		lookupPath = "byDiscordId/" + encodeFirebaseObjectKey_(discordId);
	} else if (discordUsername) {
		lookupPath = "byLegacyUsername/" + encodeFirebaseObjectKey_(discordUsername);
	}
	if (!lookupPath) return [];
	return [{
		path: buildActiveVersionPath_(
			versionId,
			FIREBASE_ACTIVE_LINKED_ACCOUNT_TAG_INDEX_CHILD_PATH + "/" + lookupPath + "/" + encodeFirebaseObjectKey_(tag),
		),
		method: "PUT",
		payload: true,
	}];
}

function buildActiveVersionLinkedAccountTagIndex_(versionIdRaw, playerMetricsRaw, optionsRaw) {
	const versionId = normalizeActiveVersionId_(versionIdRaw);
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	if (!versionId) throw new Error("Active version id is required.");
	const playerMetrics = playerMetricsRaw && typeof playerMetricsRaw === "object" ? playerMetricsRaw : createEmptyPlayerMetricsStore_();
	assertCanonicalPlayerMetricsStore_(playerMetrics, "active linked-account tag index");
	const byTag = playerMetrics.byTag && typeof playerMetrics.byTag === "object" && !Array.isArray(playerMetrics.byTag)
		? playerMetrics.byTag
		: {};
	const byDiscordId = {};
	const byLegacyUsername = {};
	const tags = Object.keys(byTag).sort();
	let linkedTagCount = 0;
	for (let i = 0; i < tags.length; i++) {
		const tag = normalizeTag_(tags[i]);
		const entry = byTag[tags[i]] && typeof byTag[tags[i]] === "object" ? byTag[tags[i]] : {};
		const identity = sanitizePlayerMetricsIdentity_(entry.identity, tag, entry.identity && entry.identity.name);
		if (!tag || !identity || !hasCanonicalDiscordIdentity_(identity)) continue;
		const discordId = sanitizeDiscordIdValue_(identity.discordId);
		const discordUsername = sanitizeDiscordUsernameValue_(identity.discordUsername);
		let target = null;
		let lookup = "";
		if (discordId) {
			target = byDiscordId;
			lookup = discordId;
		} else if (discordUsername) {
			target = byLegacyUsername;
			lookup = discordUsername;
		}
		if (!target || !lookup) continue;
		if (!target[lookup] || typeof target[lookup] !== "object") target[lookup] = {};
		target[lookup][tag] = true;
		linkedTagCount++;
	}
	return {
		manifest: buildActiveVersionLinkedAccountTagIndexManifest_(versionId, {
			metricEntryCount: tags.length,
			linkedTagCount: linkedTagCount,
			builtAt: options.builtAt,
		}),
		byDiscordId: byDiscordId,
		byLegacyUsername: byLegacyUsername,
	};
}

function writeActiveVersionLinkedAccountTagIndex_(versionIdRaw, playerMetricsRaw, optionsRaw) {
	const versionId = normalizeActiveVersionId_(versionIdRaw);
	const index = buildActiveVersionLinkedAccountTagIndex_(versionId, playerMetricsRaw, optionsRaw);
	firebaseRequestJson_(
		buildActiveVersionPath_(versionId, FIREBASE_ACTIVE_LINKED_ACCOUNT_TAG_INDEX_CHILD_PATH),
		"PUT",
		encodeFirebaseObjectKeysRecursive_(index),
	);
	return index.manifest;
}

function writeActiveVersionLinkedAccountTagIndexBestEffort_(versionIdRaw, playerMetricsRaw, optionsRaw) {
	try {
		return Object.assign({ ok: true }, writeActiveVersionLinkedAccountTagIndex_(versionIdRaw, playerMetricsRaw, optionsRaw));
	} catch (err) {
		Logger.log("Unable to write active linked-account tag index for '%s': %s", String(versionIdRaw || ""), errorMessage_(err));
		return { ok: false, error: errorMessage_(err) };
	}
}

function normalizeActiveVersionLinkedAccountIndexTags_(valueRaw) {
	const decoded = decodeFirebaseObjectKeysRecursive_(valueRaw);
	if (!decoded || typeof decoded !== "object") return [];
	const rawTags = Array.isArray(decoded) ? decoded : Object.keys(decoded);
	return normalizeActivePlayerMetricsSubsetTags_(rawTags);
}

// Read a complete versioned index using exact Firebase child paths. A null
// return means the version predates the index or the index failed validation.
function readActiveVersionLinkedAccountCandidateTags_(versionIdRaw, discordUserRaw) {
	const versionId = normalizeActiveVersionId_(versionIdRaw);
	const user = discordUserRaw && typeof discordUserRaw === "object" ? discordUserRaw : {};
	const discordId = sanitizeDiscordIdValue_(user.id || user.discordId);
	const discordUsername = sanitizeDiscordUsernameValue_(user.username || user.discordUsername);
	if (!versionId) return null;
	const basePath = FIREBASE_ACTIVE_LINKED_ACCOUNT_TAG_INDEX_CHILD_PATH;
	const manifestPath = buildActiveVersionPath_(versionId, basePath + "/manifest");
	const paths = [manifestPath];
	let idPath = "";
	let usernamePath = "";
	if (discordId) {
		idPath = buildActiveVersionPath_(versionId, basePath + "/byDiscordId/" + encodeFirebaseObjectKey_(discordId));
		paths.push(idPath);
	}
	if (discordUsername) {
		usernamePath = buildActiveVersionPath_(versionId, basePath + "/byLegacyUsername/" + encodeFirebaseObjectKey_(discordUsername));
		paths.push(usernamePath);
	}
	const values = firebaseBatchGetJson_(paths);
	const manifestEncoded = values[manifestPath];
	const manifest = manifestEncoded && typeof manifestEncoded === "object" && !Array.isArray(manifestEncoded)
		? decodeFirebaseObjectKeysRecursive_(manifestEncoded)
		: null;
	if (
		!manifest || manifest.complete !== true ||
		toNonNegativeInt_(manifest.schemaVersion) !== FIREBASE_ACTIVE_LINKED_ACCOUNT_TAG_INDEX_SCHEMA_VERSION ||
		normalizeActiveVersionId_(manifest.versionId) !== versionId
	) return null;
	const idTags = idPath ? normalizeActiveVersionLinkedAccountIndexTags_(values[idPath]) : [];
	const usernameTags = usernamePath ? normalizeActiveVersionLinkedAccountIndexTags_(values[usernamePath]) : [];
	const tags = normalizeActivePlayerMetricsSubsetTags_(idTags.concat(usernameTags));
	if (tags.length > 100) return null;
	return {
		complete: true,
		versionId: versionId,
		tags: tags,
		matchType: idTags.length ? "discordId" : usernameTags.length ? "discordUsername" : "none",
	};
}

// Project a complete metrics store down to requested entries. This is used only
// by the failure fallback so callers retain exactly the same result shape.
function projectActivePlayerMetricsSubset_(playerMetricsRaw, tagsRaw) {
	const playerMetrics = playerMetricsRaw && typeof playerMetricsRaw === "object" ? playerMetricsRaw : createEmptyPlayerMetricsStore_();
	const sourceByTag = playerMetrics.byTag && typeof playerMetrics.byTag === "object" && !Array.isArray(playerMetrics.byTag)
		? playerMetrics.byTag
		: {};
	const tags = normalizeActivePlayerMetricsSubsetTags_(tagsRaw);
	const projected = createEmptyPlayerMetricsStore_();
	projected.schemaVersion = typeof playerMetrics.schemaVersion === "number" && isFinite(playerMetrics.schemaVersion)
		? playerMetrics.schemaVersion
		: PLAYER_METRICS_SCHEMA_VERSION;
	projected.updatedAt = String(playerMetrics.updatedAt || "");
	for (let i = 0; i < tags.length; i++) {
		if (sourceByTag[tags[i]] && typeof sourceByTag[tags[i]] === "object" && !Array.isArray(sourceByTag[tags[i]])) {
			projected.byTag[tags[i]] = sourceByTag[tags[i]];
		}
	}
	assertCanonicalPlayerMetricsStore_(projected, "active playerMetrics subset");
	return projected;
}

// Read only exact playerMetrics/byTag children for a request. Firebase REST has
// no efficient multi-key IN query, so bounded parallel exact reads provide the
// smallest transfer while preserving the immutable-version consistency model.
function readActivePlayerMetricsSubsetSnapshot_(tagsRaw, versionIdRaw) {
	const tags = normalizeActivePlayerMetricsSubsetTags_(tagsRaw);
	if (!tags.length) {
		return {
			playerMetrics: createEmptyPlayerMetricsStore_(),
			source: "empty-requested-playerMetrics-subset",
			versionId: normalizeActiveVersionId_(versionIdRaw),
			requestedTagCount: 0,
			foundTagCount: 0,
			subset: true,
		};
	}
	const requestedVersionId = normalizeActiveVersionId_(versionIdRaw);
	const versionId = requestedVersionId || readPublishedActiveVersionId_();
	if (versionId) {
		try {
			const playerMetrics = createEmptyPlayerMetricsStore_();
			const batchSize = 100;
			for (let offset = 0; offset < tags.length; offset += batchSize) {
				const batchTags = tags.slice(offset, offset + batchSize);
				const paths = [];
				const tagByPath = {};
				for (let i = 0; i < batchTags.length; i++) {
					const path = buildActiveVersionPath_(versionId, "playerMetrics/byTag/" + encodeFirebaseObjectKey_(batchTags[i]));
					paths.push(path);
					tagByPath[path] = batchTags[i];
				}
				const encodedByPath = firebaseBatchGetJson_(paths);
				for (let i = 0; i < paths.length; i++) {
					const path = paths[i];
					const encodedEntry = encodedByPath[path];
					if (encodedEntry == null) continue;
					if (typeof encodedEntry !== "object" || Array.isArray(encodedEntry)) {
						throw new Error("Invalid active player metric entry for " + tagByPath[path] + ".");
					}
					playerMetrics.byTag[tagByPath[path]] = decodeFirebaseObjectKeysRecursive_(encodedEntry);
				}
			}
			assertCanonicalPlayerMetricsStore_(playerMetrics, "active version playerMetrics subset");
			return {
				playerMetrics: playerMetrics,
				source: "firebase:/activeVersions/" + versionId + "/playerMetrics/byTag (subset)",
				versionId: versionId,
				requestedTagCount: tags.length,
				foundTagCount: Object.keys(playerMetrics.byTag).length,
				subset: true,
			};
		} catch (err) {
			Logger.log("Unable to read targeted active player metrics '%s'; falling back to the complete metrics snapshot: %s", versionId, errorMessage_(err));
		}
	}
	const fullSnapshot = readActivePlayerMetricsSnapshot_(versionId || undefined);
	const playerMetrics = projectActivePlayerMetricsSubset_(fullSnapshot && fullSnapshot.playerMetrics, tags);
	return {
		playerMetrics: playerMetrics,
		source: String(fullSnapshot && fullSnapshot.source || "firebase:/active"),
		versionId: String(fullSnapshot && fullSnapshot.versionId || versionId || ""),
		requestedTagCount: tags.length,
		foundTagCount: Object.keys(playerMetrics.byTag).length,
		subset: true,
		fallback: true,
	};
}

// Read only the canonical player-metrics shard selected by the active-version
// pointer. A caller that already read the immutable version pointer may pass it
// to avoid repeating that Firebase request. Season-event identity checks and
// leaderboards do not need roster layout shards, so reconstructing the complete
// active payload adds unrelated downloads and network round trips.
function readActivePlayerMetricsSnapshot_(versionIdRaw) {
	const requestedVersionId = normalizeActiveVersionId_(versionIdRaw);
	const versionId = requestedVersionId || readPublishedActiveVersionId_();
	if (versionId) {
		try {
			const path = buildActiveVersionPath_(versionId, "playerMetrics");
			const encodedPlayerMetrics = firebaseRequestJson_(path, "GET");
			if (!encodedPlayerMetrics || typeof encodedPlayerMetrics !== "object" || Array.isArray(encodedPlayerMetrics)) {
				throw new Error("Missing active version player metrics for " + versionId + ".");
			}
			const playerMetrics = decodeFirebaseObjectKeysRecursive_(encodedPlayerMetrics);
			if (!playerMetrics || typeof playerMetrics !== "object" || Array.isArray(playerMetrics) || !playerMetrics.byTag || typeof playerMetrics.byTag !== "object" || Array.isArray(playerMetrics.byTag)) {
				throw new Error("Invalid active version player metrics for " + versionId + ".");
			}
			assertCanonicalPlayerMetricsStore_(playerMetrics, "active version playerMetrics");
			return {
				playerMetrics: playerMetrics,
				source: "firebase:/activeVersions/" + versionId + "/playerMetrics",
				versionId: versionId,
			};
		} catch (err) {
			Logger.log("Unable to read published active player metrics '%s'; falling back to the validated active snapshot: %s", versionId, errorMessage_(err));
		}
	}
	const snapshot = readActiveRosterSnapshot_();
	const rosterData = snapshot && snapshot.rosterData ? snapshot.rosterData : {};
	return {
		playerMetrics: rosterData.playerMetrics && typeof rosterData.playerMetrics === "object"
			? rosterData.playerMetrics
			: createEmptyPlayerMetricsStore_(),
		source: String(snapshot && snapshot.source || "firebase:/active"),
		versionId: String(snapshot && snapshot.versionId || versionId || ""),
		fallback: true,
	};
}

// Handle read active roster snapshot.
function readActiveRosterSnapshot_() {
	return readActiveRosterSnapshotFromFirebase_();
}

// Convenience wrapper used by active-write freshness and legacy compatibility shims.
function readActiveRosterData_() {
	return readActiveRosterSnapshot_().rosterData;
}

// Manual Apps Script migration entrypoint for databases that still have the old
// root-level active payload. Current reads and writes use /active.
function migrateLegacyFirebaseRootToNamespacedLayout_() {
	const activeNode = firebaseRequestJson_(FIREBASE_ACTIVE_PATH, "GET");
	if (activeNode != null) {
		const currentActive = decodeAndValidateActiveRosterPayload_(activeNode, "firebase:/active");
		const existingArchive = firebaseRequestJson_("archive", "GET");
		const archiveObj = existingArchive && typeof existingArchive === "object" && !Array.isArray(existingArchive) ? existingArchive : {};
		if (!archiveObj.publish || typeof archiveObj.publish !== "object" || Array.isArray(archiveObj.publish)) {
			firebaseRequestJson_(FIREBASE_ARCHIVE_PUBLISH_PATH, "PUT", {});
		}
		if (!archiveObj.autorefreshDaily || typeof archiveObj.autorefreshDaily !== "object" || Array.isArray(archiveObj.autorefreshDaily)) {
			firebaseRequestJson_(FIREBASE_ARCHIVE_AUTOREFRESH_DAILY_PATH, "PUT", {});
		}
		firebaseRequestJson_(FIREBASE_META_PATH, "PATCH", {
			layoutVersion: FIREBASE_LAYOUT_VERSION,
			lastMigrationCheckAt: new Date().toISOString(),
		});
		return {
			ok: true,
			migrated: false,
			reason: "already-namespaced",
			activeLastUpdatedAt: String((currentActive.rosterData && currentActive.rosterData.lastUpdatedAt) || "").trim(),
		};
	}

	const legacySnapshot = readLegacyRootActiveRosterSnapshotOrNull_();
	if (!legacySnapshot) {
		throw new Error("Legacy Firebase root payload was not found or is invalid; migration was not applied.");
	}

	const migratedAt = new Date().toISOString();
	const rootPayload = {
		active: encodeFirebaseObjectKeysRecursive_(legacySnapshot.rosterData),
		archive: {
			publish: {},
			autorefreshDaily: {},
		},
		meta: {
			layoutVersion: FIREBASE_LAYOUT_VERSION,
			migratedAt: migratedAt,
			migrationSource: "legacy-root",
		},
	};
	firebaseRootRequestJson_("PUT", rootPayload);
	updateActiveRosterDataCaches_(legacySnapshot.text);

	return {
		ok: true,
		migrated: true,
		migratedAt: migratedAt,
		activeLastUpdatedAt: String((legacySnapshot.rosterData && legacySnapshot.rosterData.lastUpdatedAt) || "").trim(),
	};
}

// Public Apps Script run-menu wrapper for the one-time legacy root -> /active
// migration. Keep the private helper for internal callers; Apps Script hides
// trailing-underscore names from the run dropdown.
function runFirebaseLayoutMigrationOnce() {
	return migrateLegacyFirebaseRootToNamespacedLayout_();
}

// Public Apps Script run-menu wrapper for a one-time canonical /active rewrite.
// Use after taking a Firebase backup. This validates and rewrites the current
// active payload through the same boundary used by production writes.
function cleanupActiveFirebaseSchemaOnce() {
	const snapshot = readActiveRosterSnapshotFromFirebase_();
	const cleanupAt = new Date().toISOString();
	const result = replaceActiveRosterData_(snapshot.rosterData, { sourceSnapshot: snapshot });
	const rosterData = result && result.validatedRosterData ? result.validatedRosterData : {};
	const counts = countRosterPayload_(rosterData);
	const metricEntryCount = countPlayerMetricsEntries_(rosterData && rosterData.playerMetrics);
	firebaseRequestJson_(FIREBASE_META_PATH, "PATCH", {
		layoutVersion: FIREBASE_LAYOUT_VERSION,
		manualSchemaCleanupAt: cleanupAt,
		manualSchemaCleanupMetricEntryCount: metricEntryCount,
	});
	const storageCleanup = result && result.storageCleanup
		? result.storageCleanup
		: cleanupFirebaseStorageRetentionBestEffort_("manual active schema cleanup storage retention", {
			reason: "manual-active-schema-cleanup",
		});
	return {
		ok: true,
		cleanedAt: cleanupAt,
		activeLastUpdatedAt: String((rosterData && rosterData.lastUpdatedAt) || "").trim(),
		rosterCount: Array.isArray(rosterData.rosters) ? rosterData.rosters.length : 0,
		playerCount: counts.playerCount,
		noteCount: counts.noteCount,
		metricEntryCount: metricEntryCount,
		storageCleanup: storageCleanup,
	};
}

// One-time admin API wrapper for copying legacy roster-row Discord names into
// canonical /active/playerMetrics/byTag identities.
function backfillDiscordIdentitiesFromRosterCacheOnce(password) {
	assertAdminPassword_(password);
	return backfillDiscordIdentitiesFromRosterCacheOnce_();
}

// Public Apps Script run-menu wrapper for the same one-time backfill. Use this
// from the Apps Script editor when calling the HTTP admin API is inconvenient.
function runDiscordIdentityRosterBackfillOnce() {
	return backfillDiscordIdentitiesFromRosterCacheOnce_();
}

// Backfill canonical Discord identity from roster player.discord cache values.
function backfillDiscordIdentitiesFromRosterCacheOnce_() {
	const snapshot = readActiveRosterSnapshot_();
	const sourceRosterData = snapshot && snapshot.rosterData ? snapshot.rosterData : null;
	if (!sourceRosterData || !Array.isArray(sourceRosterData.rosters)) {
		throw new Error("Active roster data is unavailable.");
	}

	const backfilledAt = new Date().toISOString();
	const rosterCacheByTag = collectRosterDiscordCacheByTag_(sourceRosterData);
	const rosterCacheTags = Object.keys(rosterCacheByTag).sort();
	const beforeMetricEntryCount = countPlayerMetricsEntries_(sourceRosterData && sourceRosterData.playerMetrics);
	const workingRosterData = validateRosterData_(sourceRosterData);
	const canonicalized = canonicalizeDiscordIdentityForRosterData_(workingRosterData, {
		updatedAt: backfilledAt,
		source: "roster-cache-backfill",
		allowRosterCacheUsernameUpdates: false,
	});
	const canonicalizedRosterData = canonicalized && canonicalized.rosterData ? canonicalized.rosterData : workingRosterData;
	const changed = !!(canonicalized && (canonicalized.updatedCanonical || canonicalized.updatedRosterCache));
	let finalRosterData = validateRosterData_(canonicalizedRosterData);

	if (changed) {
		const stamped = withRosterLastUpdatedAt_(finalRosterData, backfilledAt);
		const writeResult = replaceActiveRosterData_(stamped, {
			sourceSnapshot: snapshot,
			discordSource: "roster-cache-backfill",
		});
		finalRosterData = writeResult && writeResult.validatedRosterData ? writeResult.validatedRosterData : stamped;
		firebaseRequestJson_(FIREBASE_META_PATH, "PATCH", {
			discordIdentityRosterBackfillAt: backfilledAt,
			discordIdentityRosterBackfillRosterCacheTagCount: rosterCacheTags.length,
			discordIdentityRosterBackfillMigratedCount: toNonNegativeInt_(canonicalized.migratedFromRosterCache),
			discordIdentityRosterBackfillHydratedRosterCacheCount: toNonNegativeInt_(canonicalized.hydratedRosterCache),
		});
	}

	return {
		ok: true,
		changed: changed,
		backfilledAt: backfilledAt,
		rosterCacheTagCount: rosterCacheTags.length,
		metricEntryCountBefore: beforeMetricEntryCount,
		metricEntryCountAfter: countPlayerMetricsEntries_(finalRosterData && finalRosterData.playerMetrics),
		migratedFromRosterCache: toNonNegativeInt_(canonicalized && canonicalized.migratedFromRosterCache),
		hydratedRosterCache: toNonNegativeInt_(canonicalized && canonicalized.hydratedRosterCache),
		tags: canonicalized && Array.isArray(canonicalized.tags) ? canonicalized.tags.slice().sort() : [],
		sampleRosterCacheTags: rosterCacheTags.slice(0, 20),
	};
}

// Build one canonical roster player from older active payload shapes.
function buildManualCleanupRosterPlayer_(playerRaw, statsRaw) {
	const player = playerRaw && typeof playerRaw === "object" && !Array.isArray(playerRaw) ? playerRaw : {};
	const stats = statsRaw && typeof statsRaw === "object" ? statsRaw : {};
	const allowed = buildExactKeySet_(ACTIVE_ROSTER_PLAYER_FIELD_NAMES);
	const keys = Object.keys(player);
	for (let i = 0; i < keys.length; i++) {
		const key = keys[i];
		if (allowed[key]) continue;
		if (key === "note" && !Object.prototype.hasOwnProperty.call(player, "notes")) {
			stats.convertedNoteFields = toNonNegativeInt_(stats.convertedNoteFields) + 1;
			continue;
		}
		stats.droppedPlayerFields = toNonNegativeInt_(stats.droppedPlayerFields) + 1;
	}
	const thNumber = Number(player.th);
	return {
		slot: player.slot == null ? null : Number(player.slot),
		name: typeof player.name === "string" ? player.name : "",
		discord: typeof player.discord === "string" ? player.discord : "",
		th: isFinite(thNumber) ? thNumber : 0,
		tag: normalizeTag_(player.tag),
		notes: sanitizeNotes_(Object.prototype.hasOwnProperty.call(player, "notes") ? player.notes : player.note),
		excludeAsSwapTarget: toBooleanFlag_(player.excludeAsSwapTarget),
		excludeAsSwapSource: toBooleanFlag_(player.excludeAsSwapSource),
	};
}

// Build canonical roster player arrays from older active payload shapes.
function buildManualCleanupRosterPlayers_(playersRaw, statsRaw) {
	const players = Array.isArray(playersRaw) ? playersRaw : [];
	const out = [];
	for (let i = 0; i < players.length; i++) {
		out.push(buildManualCleanupRosterPlayer_(players[i], statsRaw));
	}
	return out;
}

// Collect canonical Discord identity candidates from playerMetrics and roster cache rows.
function collectDiscordIdentityCandidatesByTag_(rosterDataRaw) {
	const rosterData = rosterDataRaw && typeof rosterDataRaw === "object" ? rosterDataRaw : {};
	const out = {};
	const store = rosterData.playerMetrics && typeof rosterData.playerMetrics === "object" ? rosterData.playerMetrics : {};
	const byTag = store.byTag && typeof store.byTag === "object" ? store.byTag : {};
	const metricTags = Object.keys(byTag);
	for (let i = 0; i < metricTags.length; i++) {
		const rawKey = metricTags[i];
		const tag = normalizeTag_(rawKey);
		if (!tag) continue;
		const entry = byTag[rawKey] && typeof byTag[rawKey] === "object" ? byTag[rawKey] : {};
		const identity = sanitizePlayerMetricsIdentity_(entry.identity, tag, entry.identity && entry.identity.name);
		if (identity && hasCanonicalDiscordIdentity_(identity)) out[tag] = identity;
	}

	const roles = ["main", "subs", "missing"];
	const rosters = Array.isArray(rosterData.rosters) ? rosterData.rosters : [];
	for (let i = 0; i < rosters.length; i++) {
		const roster = rosters[i] && typeof rosters[i] === "object" ? rosters[i] : {};
		for (let roleIndex = 0; roleIndex < roles.length; roleIndex++) {
			const role = roles[roleIndex];
			const players = Array.isArray(roster[role]) ? roster[role] : [];
			for (let playerIndex = 0; playerIndex < players.length; playerIndex++) {
				const player = players[playerIndex] && typeof players[playerIndex] === "object" ? players[playerIndex] : {};
				const tag = normalizeTag_(player.tag);
				const discordUsername = sanitizeDiscordUsernameValue_(player.discord);
				if (!tag || !discordUsername) continue;
				const existing = out[tag] && typeof out[tag] === "object" ? out[tag] : { tag: tag, name: "" };
				if (!existing.name && typeof player.name === "string" && player.name.trim()) existing.name = player.name.trim();
				if (!sanitizeDiscordUsernameValue_(existing.discordUsername)) existing.discordUsername = discordUsername;
				out[tag] = sanitizePlayerMetricsIdentity_(existing, tag, existing.name) || existing;
			}
		}
	}
	return out;
}

// Collect roster-row Discord cache values by player tag.
function collectRosterDiscordCacheByTag_(rosterDataRaw) {
	const rosterData = rosterDataRaw && typeof rosterDataRaw === "object" ? rosterDataRaw : {};
	const out = {};
	const roles = ["main", "subs", "missing"];
	const rosters = Array.isArray(rosterData.rosters) ? rosterData.rosters : [];
	for (let i = 0; i < rosters.length; i++) {
		const roster = rosters[i] && typeof rosters[i] === "object" ? rosters[i] : {};
		for (let roleIndex = 0; roleIndex < roles.length; roleIndex++) {
			const players = Array.isArray(roster[roles[roleIndex]]) ? roster[roles[roleIndex]] : [];
			for (let playerIndex = 0; playerIndex < players.length; playerIndex++) {
				const player = players[playerIndex] && typeof players[playerIndex] === "object" ? players[playerIndex] : {};
				const tag = normalizeTag_(player.tag);
				const discordUsername = sanitizeDiscordUsernameValue_(player.discord);
				if (!tag || !discordUsername || Object.prototype.hasOwnProperty.call(out, tag)) continue;
				out[tag] = discordUsername;
			}
		}
	}
	return out;
}

// Collect roster player locations for a player tag.
function collectRosterPlayerLocationsByTag_(rosterDataRaw, playerTagRaw) {
	const rosterData = rosterDataRaw && typeof rosterDataRaw === "object" ? rosterDataRaw : {};
	const wantedTag = normalizeTag_(playerTagRaw);
	const locations = [];
	const roles = ["main", "subs", "missing"];
	const rosters = Array.isArray(rosterData.rosters) ? rosterData.rosters : [];
	for (let i = 0; i < rosters.length; i++) {
		const roster = rosters[i] && typeof rosters[i] === "object" ? rosters[i] : {};
		for (let roleIndex = 0; roleIndex < roles.length; roleIndex++) {
			const role = roles[roleIndex];
			const players = Array.isArray(roster[role]) ? roster[role] : [];
			for (let playerIndex = 0; playerIndex < players.length; playerIndex++) {
				const player = players[playerIndex] && typeof players[playerIndex] === "object" ? players[playerIndex] : {};
				const tag = normalizeTag_(player.tag);
				if (!tag || (wantedTag && tag !== wantedTag)) continue;
				locations.push({
					roster: roster,
					player: player,
					rosterId: typeof roster.id === "string" ? roster.id : "",
					rosterTitle: typeof roster.title === "string" ? roster.title : "",
					role: role,
					index: playerIndex,
					tag: tag,
					previousDiscord: typeof player.discord === "string" ? player.discord : "",
				});
			}
		}
	}
	return locations;
}

// Normalize explicit Discord identity upserts passed to canonicalization helpers.
function normalizeDiscordIdentityUpsertsByTag_(optionsRaw) {
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const out = {};
	const addIdentity = (tagRaw, identityRaw) => {
		const identity = identityRaw && typeof identityRaw === "object" ? identityRaw : {};
		const tag = normalizeTag_(tagRaw || identity.tag || identity.playerTag);
		if (!tag) return;
		const normalized = sanitizePlayerMetricsIdentity_(
			{
				tag: tag,
				name: identity.name,
				discordId: identity.discordId,
				discordUsername: identity.discordUsername != null ? identity.discordUsername : identity.username,
				discordLinkedAt: identity.discordLinkedAt,
				discordUpdatedAt: identity.discordUpdatedAt,
				discordSource: identity.discordSource || options.source,
			},
			tag,
			identity.name,
		);
		if (normalized && hasCanonicalDiscordIdentity_(normalized)) out[tag] = normalized;
	};

	if (options.identity && typeof options.identity === "object") {
		addIdentity(options.identity.tag || options.identity.playerTag || options.playerTag, options.identity);
	}
	const identityByTag = options.identityByTag && typeof options.identityByTag === "object" ? options.identityByTag : {};
	const identityTags = Object.keys(identityByTag);
	for (let i = 0; i < identityTags.length; i++) {
		addIdentity(identityTags[i], identityByTag[identityTags[i]]);
	}
	const identities = Array.isArray(options.identities) ? options.identities : [];
	for (let i = 0; i < identities.length; i++) {
		addIdentity(identities[i] && (identities[i].tag || identities[i].playerTag), identities[i]);
	}
	return out;
}

// Canonicalize Discord identity into playerMetrics and hydrate roster-row cache values.
function canonicalizeDiscordIdentityForRosterData_(rosterDataRaw, optionsRaw) {
	const rosterData = rosterDataRaw && typeof rosterDataRaw === "object" ? rosterDataRaw : null;
	if (!rosterData) {
		return {
			rosterData: rosterDataRaw,
			updatedCanonical: false,
			updatedRosterCache: false,
			migratedFromRosterCache: 0,
			preservedFromSource: 0,
			explicitUpserts: 0,
			hydratedRosterCache: 0,
			tags: [],
		};
	}

	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const nowIso = String(options.updatedAt == null ? "" : options.updatedAt).trim() || new Date().toISOString();
	const source = sanitizeDiscordIdentitySource_(options.source || "canonicalize");
	const sourceRosterData = options.sourceRosterData && typeof options.sourceRosterData === "object"
		? options.sourceRosterData
		: options.currentActiveRosterData && typeof options.currentActiveRosterData === "object"
			? options.currentActiveRosterData
			: null;
	const allowRosterCacheUsernameUpdates = options.allowRosterCacheUsernameUpdates === true;
	const changedTags = {};
	let preservedFromSource = 0;
	let migratedFromRosterCache = 0;
	let explicitUpserts = 0;
	let hydratedRosterCache = 0;

	const sourceCandidates = collectDiscordIdentityCandidatesByTag_(sourceRosterData);
	const sourceTags = Object.keys(sourceCandidates);
	for (let i = 0; i < sourceTags.length; i++) {
		const tag = sourceTags[i];
		const result = upsertDiscordIdentityForPlayerTag_(rosterData, tag, sourceCandidates[tag], {
			updatedAt: nowIso,
			source: sourceCandidates[tag].discordSource || source || "active-preserve",
			onlyFillMissing: true,
		});
		if (result && result.changed) {
			preservedFromSource++;
			changedTags[tag] = true;
		}
	}

	const sourceRosterCacheByTag = collectRosterDiscordCacheByTag_(sourceRosterData);
	const targetRosterCacheByTag = collectRosterDiscordCacheByTag_(rosterData);
	const targetCacheTags = Object.keys(targetRosterCacheByTag);
	for (let i = 0; i < targetCacheTags.length; i++) {
		const tag = targetCacheTags[i];
		const discordUsername = sanitizeDiscordUsernameValue_(targetRosterCacheByTag[tag]);
		if (!discordUsername) continue;
		const existingIdentity = readDiscordIdentityForPlayerTag_(rosterData, tag);
		const existingUsername = sanitizeDiscordUsernameValue_(existingIdentity && existingIdentity.discordUsername);
		const sourceRosterUsername = sanitizeDiscordUsernameValue_(sourceRosterCacheByTag[tag]);
		const shouldUpdateFromRosterCache =
			!existingUsername ||
			(allowRosterCacheUsernameUpdates && (!sourceRosterData || discordUsername !== sourceRosterUsername));
		if (!shouldUpdateFromRosterCache) continue;
		const result = upsertDiscordIdentityForPlayerTag_(
			rosterData,
			tag,
			{
				tag: tag,
				discordUsername: discordUsername,
				discordSource: source || "roster-cache",
			},
			{
				updatedAt: nowIso,
				source: source || "roster-cache",
			},
		);
		if (result && result.changed) {
			migratedFromRosterCache++;
			changedTags[tag] = true;
		}
	}

	const explicitByTag = normalizeDiscordIdentityUpsertsByTag_(options);
	const explicitTags = Object.keys(explicitByTag);
	for (let i = 0; i < explicitTags.length; i++) {
		const tag = explicitTags[i];
		const result = upsertDiscordIdentityForPlayerTag_(rosterData, tag, explicitByTag[tag], {
			updatedAt: nowIso,
			source: explicitByTag[tag].discordSource || source || "discord-sync",
			touchUpdatedAt: options.touchUpdatedAt === true,
		});
		if (result && result.changed) {
			explicitUpserts++;
			changedTags[tag] = true;
		}
	}

	const allLocations = collectRosterPlayerLocationsByTag_(rosterData, "");
	for (let i = 0; i < allLocations.length; i++) {
		const location = allLocations[i];
		const tag = normalizeTag_(location && location.tag);
		if (!tag || !location.player) continue;
		const identity = readDiscordIdentityForPlayerTag_(rosterData, tag);
		if (!identity || !hasCanonicalDiscordIdentity_(identity)) continue;
		const canonicalUsername = sanitizeDiscordUsernameValue_(identity.discordUsername);
		const previousDiscord = typeof location.player.discord === "string" ? location.player.discord : "";
		if (previousDiscord === canonicalUsername) continue;
		location.player.discord = canonicalUsername;
		hydratedRosterCache++;
		changedTags[tag] = true;
	}

	rosterData.playerMetrics = sanitizePlayerMetricsStore_(rosterData.playerMetrics, nowIso);
	return {
		rosterData: rosterData,
		updatedCanonical: preservedFromSource > 0 || migratedFromRosterCache > 0 || explicitUpserts > 0,
		updatedRosterCache: hydratedRosterCache > 0,
		migratedFromRosterCache: migratedFromRosterCache,
		preservedFromSource: preservedFromSource,
		explicitUpserts: explicitUpserts,
		hydratedRosterCache: hydratedRosterCache,
		tags: Object.keys(changedTags),
	};
}

// Apply one Discord identity update to an already-loaded active roster payload.
function applyDiscordIdentityToRosterData_(rosterDataRaw, sourceRosterDataRaw, payloadRaw, optionsRaw) {
	const payload = payloadRaw && typeof payloadRaw === "object" ? payloadRaw : {};
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const normalizedTag = normalizeTag_(payload.playerTag || payload.tag);
	if (!normalizedTag || !isValidPlayerTag_(normalizedTag)) {
		throw createRosterBackendError_("INVALID_PLAYER_TAG", "Invalid player tag.");
	}
	const discordId = sanitizeDiscordIdValue_(payload.discordId);
	const discordUsername = sanitizeDiscordUsernameValue_(payload.discordUsername != null ? payload.discordUsername : payload.username);
	if (!discordId && !discordUsername) {
		throw new Error("Discord username or Discord ID is required.");
	}

	const rosterData = rosterDataRaw && typeof rosterDataRaw === "object" ? rosterDataRaw : null;
	if (!rosterData || !Array.isArray(rosterData.rosters)) {
		throw new Error("Active roster data is unavailable.");
	}

	const beforeLocations = collectRosterPlayerLocationsByTag_(rosterData, normalizedTag);
	let created = false;
	let insertedIndex = -1;
	if (!beforeLocations.length && options.createMissing !== false) {
		const firstRoster = rosterData.rosters[0];
		if (!firstRoster || typeof firstRoster !== "object") {
			throw new Error("Cannot add missing player because the first roster is unavailable.");
		}
		const createdName = String(payload.name == null ? "" : payload.name).trim();
		const createdThRaw = Number(payload.th != null ? payload.th : payload.townHallLevel);
		const createdTh = isFinite(createdThRaw) && createdThRaw > 0 ? Math.floor(createdThRaw) : 0;
		if (!Array.isArray(firstRoster.missing)) firstRoster.missing = [];
		firstRoster.missing.push({
			slot: null,
			name: createdName,
			discord: "",
			th: createdTh,
			tag: normalizedTag,
			notes: [],
			excludeAsSwapTarget: false,
			excludeAsSwapSource: false,
		});
		created = true;
		insertedIndex = firstRoster.missing.length - 1;
	}

	const updatedAt = String(options.updatedAt == null ? "" : options.updatedAt).trim() || new Date().toISOString();
	const canonicalizeResult = canonicalizeDiscordIdentityForRosterData_(rosterData, {
		sourceRosterData: sourceRosterDataRaw,
		updatedAt: updatedAt,
		source: options.source || payload.discordSource || ACTIVE_DATA_WRITE_SOURCE_DISCORD_SYNC,
		identity: {
			tag: normalizedTag,
			name: payload.name,
			discordId: discordId,
			discordUsername: discordUsername,
			discordSource: options.source || payload.discordSource || ACTIVE_DATA_WRITE_SOURCE_DISCORD_SYNC,
		},
	});
	const afterLocations = collectRosterPlayerLocationsByTag_(rosterData, normalizedTag);
	const locations = [];
	let updatedLocationCount = 0;
	let skippedExistingCount = 0;
	for (let i = 0; i < afterLocations.length; i++) {
		const after = afterLocations[i];
		let previousDiscord = "";
		for (let j = 0; j < beforeLocations.length; j++) {
			const before = beforeLocations[j];
			if (before.rosterId === after.rosterId && before.role === after.role && before.index === after.index) {
				previousDiscord = before.previousDiscord;
				break;
			}
		}
		const currentDiscord = typeof after.player.discord === "string" ? after.player.discord : "";
		const updatedRosterCacheForLocation = previousDiscord !== currentDiscord;
		if (updatedRosterCacheForLocation) updatedLocationCount++;
		else if (!(created && after.role === "missing" && after.index === insertedIndex)) skippedExistingCount++;
		locations.push({
			rosterId: after.rosterId,
			rosterTitle: after.rosterTitle,
			role: after.role,
			index: after.index,
			previousDiscord: previousDiscord,
			discord: currentDiscord,
			updatedRosterCache: updatedRosterCacheForLocation,
			updated: updatedRosterCacheForLocation,
			created: created && after.role === "missing" && after.index === insertedIndex,
		});
	}

	const finalIdentity = readDiscordIdentityForPlayerTag_(rosterData, normalizedTag) || {};
	const updatedCanonical = !!(canonicalizeResult && canonicalizeResult.updatedCanonical);
	const updatedRosterCache = !!(canonicalizeResult && canonicalizeResult.updatedRosterCache);
	const updated = created || updatedCanonical || updatedRosterCache;

	return {
		ok: true,
		found: beforeLocations.length > 0,
		created: created,
		updated: updated,
		tag: normalizedTag,
		discordId: sanitizeDiscordIdValue_(finalIdentity.discordId),
		discordUsername: sanitizeDiscordUsernameValue_(finalIdentity.discordUsername),
		updatedCanonical: updatedCanonical,
		updatedRosterCache: updatedRosterCache,
		reason: created ? "player-created-in-missing" : "",
		updatedCount: updatedLocationCount,
		skippedExistingCount: skippedExistingCount,
		addedCount: created ? 1 : 0,
		locations: locations,
	};
}

// Write one Discord identity update through the active Firebase write boundary.
function syncDiscordIdentityIntoActiveRoster_(payloadRaw, optionsRaw) {
	const payload = payloadRaw && typeof payloadRaw === "object" ? payloadRaw : {};
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const normalizedTag = normalizeTag_(payload.playerTag || payload.tag);
	if (!normalizedTag || !isValidPlayerTag_(normalizedTag)) {
		throw createRosterBackendError_("INVALID_PLAYER_TAG", "Invalid player tag.");
	}
	const discordId = sanitizeDiscordIdValue_(payload.discordId);
	const discordUsername = sanitizeDiscordUsernameValue_(payload.discordUsername != null ? payload.discordUsername : payload.username);
	if (!discordId && !discordUsername) {
		throw new Error("Discord username or Discord ID is required.");
	}

	const sourceSnapshot = options.sourceSnapshot && typeof options.sourceSnapshot === "object" ? options.sourceSnapshot : readActiveRosterSnapshot_();
	const rosterData = sourceSnapshot && sourceSnapshot.rosterData ? sourceSnapshot.rosterData : null;
	if (!rosterData || !Array.isArray(rosterData.rosters)) {
		throw new Error("Active roster data is unavailable.");
	}

	const updatedAt = String(options.updatedAt == null ? "" : options.updatedAt).trim() || new Date().toISOString();
	const result = applyDiscordIdentityToRosterData_(
		rosterData,
		sourceSnapshot.rosterData,
		Object.assign({}, payload, {
			playerTag: normalizedTag,
			discordId: discordId,
			discordUsername: discordUsername,
		}),
		Object.assign({}, options, { updatedAt: updatedAt }),
	);
	const updated = !!(result && result.updated);
	if (updated) {
		const validated = withRosterLastUpdatedAt_(rosterData, updatedAt);
		replaceActiveRosterData_(validated, { sourceSnapshot: sourceSnapshot });
	}
	return Object.assign({}, result, {
		updated: updated,
		conflictsResolvedCount: 0,
		conflictsResolved: [],
		updatedCount: toNonNegativeInt_(result && result.updatedCount),
	});
}

// Clear one Discord identity through the active Firebase write boundary.
function deleteDiscordIdentityFromActiveRoster_(payloadRaw, optionsRaw) {
	const payload = payloadRaw && typeof payloadRaw === "object" ? payloadRaw : {};
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const normalizedTag = normalizeTag_(payload.playerTag || payload.tag);
	if (!normalizedTag || !isValidPlayerTag_(normalizedTag)) {
		throw createRosterBackendError_("INVALID_PLAYER_TAG", "Invalid player tag.");
	}

	const sourceSnapshot = options.sourceSnapshot && typeof options.sourceSnapshot === "object" ? options.sourceSnapshot : readActiveRosterSnapshot_();
	const rosterData = sourceSnapshot && sourceSnapshot.rosterData ? sourceSnapshot.rosterData : null;
	if (!rosterData || !Array.isArray(rosterData.rosters)) {
		throw new Error("Active roster data is unavailable.");
	}

	const beforeLocations = collectRosterPlayerLocationsByTag_(rosterData, normalizedTag);
	const updatedAt = String(options.updatedAt == null ? "" : options.updatedAt).trim() || new Date().toISOString();
	const clearResult = clearDiscordIdentityForPlayerTag_(rosterData, normalizedTag, {
		updatedAt: updatedAt,
	});
	const afterLocations = collectRosterPlayerLocationsByTag_(rosterData, normalizedTag);
	const locations = [];
	let updatedLocationCount = 0;
	for (let i = 0; i < afterLocations.length; i++) {
		const after = afterLocations[i];
		let previousDiscord = "";
		for (let j = 0; j < beforeLocations.length; j++) {
			const before = beforeLocations[j];
			if (before.rosterId === after.rosterId && before.role === after.role && before.index === after.index) {
				previousDiscord = before.previousDiscord;
				break;
			}
		}
		const currentDiscord = typeof after.player.discord === "string" ? after.player.discord : "";
		const updatedRosterCacheForLocation = previousDiscord !== currentDiscord;
		if (updatedRosterCacheForLocation) updatedLocationCount++;
		locations.push({
			rosterId: after.rosterId,
			rosterTitle: after.rosterTitle,
			role: after.role,
			index: after.index,
			previousDiscord: previousDiscord,
			discord: currentDiscord,
			updatedRosterCache: updatedRosterCacheForLocation,
			updated: updatedRosterCacheForLocation,
		});
	}

	const updatedCanonical = !!(clearResult && clearResult.updatedCanonical);
	const updatedRosterCache = updatedLocationCount > 0;
	const updated = updatedCanonical || updatedRosterCache;
	if (updated) {
		const validated = withRosterLastUpdatedAt_(rosterData, updatedAt);
		replaceActiveRosterData_(validated, { sourceSnapshot: sourceSnapshot });
	}

	return {
		ok: true,
		found: !!(clearResult && clearResult.found),
		updated: updated,
		tag: normalizedTag,
		discordId: "",
		discordUsername: "",
		removedDiscordId: clearResult && clearResult.removedDiscordId ? clearResult.removedDiscordId : "",
		removedDiscordUsername: clearResult && clearResult.removedDiscordUsername ? clearResult.removedDiscordUsername : "",
		updatedCanonical: updatedCanonical,
		updatedRosterCache: updatedRosterCache,
		updatedCount: updatedLocationCount,
		locations: locations,
	};
}

// Return whether a stored identity belongs to a Discord user lookup.
function doesDiscordIdentityMatchUser_(identityRaw, discordIdRaw, discordUsernameRaw) {
	const identity = identityRaw && typeof identityRaw === "object" ? identityRaw : {};
	const discordId = sanitizeDiscordIdValue_(discordIdRaw);
	const discordUsername = sanitizeDiscordUsernameValue_(discordUsernameRaw);
	const identityDiscordId = sanitizeDiscordIdValue_(identity.discordId);
	const identityDiscordUsername = sanitizeDiscordUsernameValue_(identity.discordUsername);
	if (discordId && identityDiscordId) return identityDiscordId === discordId;
	if (discordId) return false;
	if (!discordId && !identityDiscordId && discordUsername && identityDiscordUsername && identityDiscordUsername === discordUsername) return true;
	return false;
}

// Return whether an existing identity already stores the same Discord link.
function isDiscordIdentityExactLinkMatch_(identityRaw, discordIdRaw, discordUsernameRaw) {
	const identity = identityRaw && typeof identityRaw === "object" ? identityRaw : {};
	const discordId = sanitizeDiscordIdValue_(discordIdRaw);
	const discordUsername = sanitizeDiscordUsernameValue_(discordUsernameRaw);
	const identityDiscordId = sanitizeDiscordIdValue_(identity.discordId);
	const identityDiscordUsername = sanitizeDiscordUsernameValue_(identity.discordUsername);
	if (discordId && identityDiscordId) {
		if (identityDiscordId !== discordId) return false;
		return !discordUsername || identityDiscordUsername === discordUsername;
	}
	if (!discordId && !identityDiscordId && discordUsername && identityDiscordUsername) {
		return identityDiscordUsername === discordUsername;
	}
	return false;
}

// Return whether all roster cache rows already mirror the canonical Discord username.
function areDiscordRosterCacheRowsCurrent_(locationsRaw, discordUsernameRaw) {
	const locations = Array.isArray(locationsRaw) ? locationsRaw : [];
	const discordUsername = sanitizeDiscordUsernameValue_(discordUsernameRaw);
	for (let i = 0; i < locations.length; i++) {
		const player = locations[i] && locations[i].player && typeof locations[i].player === "object" ? locations[i].player : null;
		const currentDiscord = sanitizeDiscordUsernameValue_(player && player.discord);
		if (currentDiscord !== discordUsername) return false;
	}
	return true;
}

// Build no-op response for an already existing Discord link.
function buildAlreadyLinkedDiscordIdentityResult_(rosterDataRaw, playerTagRaw, identityRaw, forceRaw) {
	const tag = normalizeTag_(playerTagRaw || (identityRaw && identityRaw.tag));
	const identity = identityRaw && typeof identityRaw === "object" ? identityRaw : {};
	const locationsRaw = collectRosterPlayerLocationsByTag_(rosterDataRaw, tag);
	const locations = [];
	for (let i = 0; i < locationsRaw.length; i++) {
		const location = locationsRaw[i];
		const currentDiscord = typeof location.player.discord === "string" ? location.player.discord : "";
		locations.push({
			rosterId: location.rosterId,
			rosterTitle: location.rosterTitle,
			role: location.role,
			index: location.index,
			previousDiscord: currentDiscord,
			discord: currentDiscord,
			updatedRosterCache: false,
			updated: false,
			created: false,
		});
	}
	return {
		ok: true,
		found: locationsRaw.length > 0,
		created: false,
		updated: false,
		alreadyLinked: true,
		tag: tag,
		discordId: sanitizeDiscordIdValue_(identity.discordId),
		discordUsername: sanitizeDiscordUsernameValue_(identity.discordUsername),
		updatedCanonical: false,
		updatedRosterCache: false,
		reason: "already-linked",
		updatedCount: 0,
		skippedExistingCount: locationsRaw.length,
		addedCount: 0,
		locations: locations,
		force: forceRaw === true,
		conflictsResolvedCount: 0,
		conflictsResolved: [],
	};
}

// Find Discord-user identity matches, preferring canonical Discord ID matches
// before falling back to legacy username-only identities.
function collectDiscordIdentityUserMatchTags_(candidatesRaw, discordIdRaw, discordUsernameRaw) {
	const candidates = candidatesRaw && typeof candidatesRaw === "object" ? candidatesRaw : {};
	const discordId = sanitizeDiscordIdValue_(discordIdRaw);
	const discordUsername = sanitizeDiscordUsernameValue_(discordUsernameRaw);
	const tags = Object.keys(candidates).sort();
	const idMatches = [];
	const legacyUsernameMatches = [];

	for (let i = 0; i < tags.length; i++) {
		const tag = tags[i];
		const identity = candidates[tag] && typeof candidates[tag] === "object" ? candidates[tag] : {};
		const identityDiscordId = sanitizeDiscordIdValue_(identity.discordId);
		const identityDiscordUsername = sanitizeDiscordUsernameValue_(identity.discordUsername);
		if (discordId && identityDiscordId && identityDiscordId === discordId) {
			idMatches.push(tag);
			continue;
		}
		if (!identityDiscordId && discordUsername && identityDiscordUsername && identityDiscordUsername === discordUsername) {
			legacyUsernameMatches.push(tag);
		}
	}

	return idMatches.length > 0 ? idMatches : legacyUsernameMatches;
}

// Return whether an existing player identity points to another Discord user.
function isDiscordIdentityDifferentUser_(identityRaw, discordIdRaw, discordUsernameRaw) {
	const identity = identityRaw && typeof identityRaw === "object" ? identityRaw : {};
	const discordId = sanitizeDiscordIdValue_(discordIdRaw);
	const discordUsername = sanitizeDiscordUsernameValue_(discordUsernameRaw);
	const identityDiscordId = sanitizeDiscordIdValue_(identity.discordId);
	const identityDiscordUsername = sanitizeDiscordUsernameValue_(identity.discordUsername);
	if (!identityDiscordId && !identityDiscordUsername) return false;
	if (discordId && identityDiscordId) return identityDiscordId !== discordId;
	if (discordId && !identityDiscordId) {
		if (discordUsername && identityDiscordUsername) return identityDiscordUsername !== discordUsername;
		return true;
	}
	if (!discordId && identityDiscordId) return true;
	if (discordUsername && identityDiscordUsername) return identityDiscordUsername !== discordUsername;
	return true;
}

// Build a small, serializable identity summary for responses and conflicts.
function buildDiscordIdentityLinkSummary_(tagRaw, identityRaw) {
	const identity = identityRaw && typeof identityRaw === "object" ? identityRaw : {};
	const tag = normalizeTag_(tagRaw || identity.tag || identity.playerTag);
	return {
		tag: tag,
		playerTag: tag,
		name: String(identity.name == null ? "" : identity.name).trim(),
		discordId: sanitizeDiscordIdValue_(identity.discordId),
		discordUsername: sanitizeDiscordUsernameValue_(identity.discordUsername),
	};
}

// Format one identity summary for a short conflict message.
function formatDiscordIdentityLinkSummary_(summaryRaw) {
	const summary = summaryRaw && typeof summaryRaw === "object" ? summaryRaw : {};
	const tag = normalizeTag_(summary.tag || summary.playerTag) || "unknown player";
	const parts = [];
	const discordId = sanitizeDiscordIdValue_(summary.discordId);
	const discordUsername = sanitizeDiscordUsernameValue_(summary.discordUsername);
	if (discordId) parts.push("Discord ID " + discordId);
	if (discordUsername) parts.push("username " + discordUsername);
	return parts.length ? tag + " (" + parts.join(", ") + ")" : tag;
}

// Format only the Discord side of one identity summary.
function formatDiscordIdentityUserLabel_(summaryRaw) {
	const summary = summaryRaw && typeof summaryRaw === "object" ? summaryRaw : {};
	const parts = [];
	const discordId = sanitizeDiscordIdValue_(summary.discordId);
	const discordUsername = sanitizeDiscordUsernameValue_(summary.discordUsername);
	if (discordId) parts.push("Discord ID " + discordId);
	if (discordUsername) parts.push("username " + discordUsername);
	return parts.join(", ") || "another Discord user";
}

// Find manual-link conflicts without mutating the active roster payload.
function collectDiscordIdentityLinkConflicts_(rosterDataRaw, playerTagRaw, discordIdRaw, discordUsernameRaw) {
	const rosterData = rosterDataRaw && typeof rosterDataRaw === "object" ? rosterDataRaw : {};
	const playerTag = normalizeTag_(playerTagRaw);
	const discordId = sanitizeDiscordIdValue_(discordIdRaw);
	const discordUsername = sanitizeDiscordUsernameValue_(discordUsernameRaw);
	const candidates = collectDiscordIdentityCandidatesByTag_(rosterData);
	const out = {
		playerConflicts: [],
		discordUserConflicts: [],
	};

	const targetIdentity = candidates[playerTag];
	if (targetIdentity && isDiscordIdentityDifferentUser_(targetIdentity, discordId, discordUsername)) {
		out.playerConflicts.push(buildDiscordIdentityLinkSummary_(playerTag, targetIdentity));
	}

	return out;
}

// Return whether a conflict collection contains any conflicts.
function hasDiscordIdentityLinkConflicts_(conflictsRaw) {
	const conflicts = conflictsRaw && typeof conflictsRaw === "object" ? conflictsRaw : {};
	return (Array.isArray(conflicts.playerConflicts) && conflicts.playerConflicts.length > 0) ||
		(Array.isArray(conflicts.discordUserConflicts) && conflicts.discordUserConflicts.length > 0);
}

// Build a readable conflict message for Discord staff commands.
function formatDiscordIdentityLinkConflictMessage_(playerTagRaw, discordIdRaw, discordUsernameRaw, conflictsRaw) {
	const playerTag = normalizeTag_(playerTagRaw) || "that player";
	const discordId = sanitizeDiscordIdValue_(discordIdRaw);
	const discordUsername = sanitizeDiscordUsernameValue_(discordUsernameRaw);
	const discordLabel = discordId ? "Discord ID " + discordId : "Discord user " + (discordUsername || "unknown");
	const conflicts = conflictsRaw && typeof conflictsRaw === "object" ? conflictsRaw : {};
	const parts = [];
	const playerConflicts = Array.isArray(conflicts.playerConflicts) ? conflicts.playerConflicts : [];
	const userConflicts = Array.isArray(conflicts.discordUserConflicts) ? conflicts.discordUserConflicts : [];
	if (playerConflicts.length) {
		parts.push("Player " + playerTag + " is already linked to " + formatDiscordIdentityUserLabel_(playerConflicts[0]) + ".");
	}
	if (userConflicts.length) {
		parts.push(discordLabel + " is already linked to " + userConflicts.map(formatDiscordIdentityLinkSummary_).join(", ") + ".");
	}
	return parts.join(" ") || "Discord link conflict.";
}

// Link a Discord identity through the active Firebase write boundary with optional conflict resolution.
function linkDiscordIdentityIntoActiveRoster_(payloadRaw, optionsRaw) {
	const payload = payloadRaw && typeof payloadRaw === "object" ? payloadRaw : {};
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const normalizedTag = normalizeTag_(payload.playerTag || payload.tag);
	if (!normalizedTag || !isValidPlayerTag_(normalizedTag)) {
		throw createRosterBackendError_("INVALID_PLAYER_TAG", "Invalid player tag.");
	}
	const discordId = sanitizeDiscordIdValue_(payload.discordId);
	const discordUsername = sanitizeDiscordUsernameValue_(payload.discordUsername != null ? payload.discordUsername : payload.username);
	if (!discordId && !discordUsername) {
		throw new Error("Discord username or Discord ID is required.");
	}
	const force = payload.force === true || options.force === true;

	const sourceSnapshot = options.sourceSnapshot && typeof options.sourceSnapshot === "object" ? options.sourceSnapshot : readActiveRosterSnapshot_();
	const rosterData = sourceSnapshot && sourceSnapshot.rosterData ? sourceSnapshot.rosterData : null;
	if (!rosterData || !Array.isArray(rosterData.rosters)) {
		throw new Error("Active roster data is unavailable.");
	}

	const updatedAt = String(options.updatedAt == null ? "" : options.updatedAt).trim() || new Date().toISOString();
	const conflicts = collectDiscordIdentityLinkConflicts_(rosterData, normalizedTag, discordId, discordUsername);
	if (hasDiscordIdentityLinkConflicts_(conflicts) && !force) {
		throw createRosterBackendError_(
			"DISCORD_LINK_CONFLICT",
			formatDiscordIdentityLinkConflictMessage_(normalizedTag, discordId, discordUsername, conflicts),
		);
	}

	const existingTargetIdentity = collectDiscordIdentityCandidatesByTag_(rosterData)[normalizedTag];
	const beforeLocations = collectRosterPlayerLocationsByTag_(rosterData, normalizedTag);
	if (
		existingTargetIdentity &&
		isDiscordIdentityExactLinkMatch_(existingTargetIdentity, discordId, discordUsername) &&
		areDiscordRosterCacheRowsCurrent_(beforeLocations, existingTargetIdentity.discordUsername)
	) {
		return buildAlreadyLinkedDiscordIdentityResult_(rosterData, normalizedTag, existingTargetIdentity, force);
	}

	const tagsToClear = {};
	if (force) {
		const playerConflicts = Array.isArray(conflicts.playerConflicts) ? conflicts.playerConflicts : [];
		for (let i = 0; i < playerConflicts.length; i++) {
			const tag = normalizeTag_(playerConflicts[i] && playerConflicts[i].tag);
			if (tag) tagsToClear[tag] = true;
		}
	}

	const clearedTags = Object.keys(tagsToClear).sort();
	const clearedLinks = [];
	let clearedUpdated = false;
	let clearedUpdatedCount = 0;
	for (let i = 0; i < clearedTags.length; i++) {
		const tag = clearedTags[i];
		const existing = collectDiscordIdentityCandidatesByTag_(rosterData)[tag] || { tag: tag };
		const clearResult = clearDiscordIdentityForPlayerTag_(rosterData, tag, {
			updatedAt: updatedAt,
		});
		if (clearResult && clearResult.updatedCanonical || clearResult && clearResult.updatedRosterCache) {
			clearedUpdated = true;
		}
		clearedUpdatedCount += toNonNegativeInt_(clearResult && clearResult.updatedCount);
		clearedLinks.push(Object.assign(
			buildDiscordIdentityLinkSummary_(tag, existing),
			{
				removedDiscordId: clearResult && clearResult.removedDiscordId ? clearResult.removedDiscordId : "",
				removedDiscordUsername: clearResult && clearResult.removedDiscordUsername ? clearResult.removedDiscordUsername : "",
				updated: !!(clearResult && clearResult.changed),
			},
		));
	}

	const result = applyDiscordIdentityToRosterData_(
		rosterData,
		sourceSnapshot.rosterData,
		Object.assign({}, payload, {
			playerTag: normalizedTag,
			name: payload.name,
			discordId: discordId,
			discordUsername: discordUsername,
		}),
		Object.assign({}, options, {
			updatedAt: updatedAt,
			source: options.source || payload.discordSource || ACTIVE_DATA_WRITE_SOURCE_DISCORD_SYNC,
			createMissing: options.createMissing,
		}),
	);
	const updated = clearedUpdated || !!(result && result.updated);
	if (updated) {
		const validated = withRosterLastUpdatedAt_(rosterData, updatedAt);
		replaceActiveRosterData_(validated, { sourceSnapshot: sourceSnapshot });
	}

	return Object.assign({}, result, {
		updated: updated,
		force: force,
		conflictsResolvedCount: clearedLinks.length,
		conflictsResolved: clearedLinks,
		updatedCount: toNonNegativeInt_(result && result.updatedCount) + clearedUpdatedCount,
	});
}

// Clear Discord identities found by Discord user through the active Firebase write boundary.
function deleteDiscordIdentityFromActiveRosterByDiscordUser_(payloadRaw, optionsRaw) {
	const payload = payloadRaw && typeof payloadRaw === "object" ? payloadRaw : {};
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const discordId = sanitizeDiscordIdValue_(payload.discordId);
	const discordUsername = sanitizeDiscordUsernameValue_(payload.discordUsername != null ? payload.discordUsername : payload.username);
	if (!discordId && !discordUsername) {
		throw new Error("Discord username or Discord ID is required.");
	}

	const sourceSnapshot = options.sourceSnapshot && typeof options.sourceSnapshot === "object" ? options.sourceSnapshot : readActiveRosterSnapshot_();
	const rosterData = sourceSnapshot && sourceSnapshot.rosterData ? sourceSnapshot.rosterData : null;
	if (!rosterData || !Array.isArray(rosterData.rosters)) {
		throw new Error("Active roster data is unavailable.");
	}

	const candidates = collectDiscordIdentityCandidatesByTag_(rosterData);
	const tags = collectDiscordIdentityUserMatchTags_(candidates, discordId, discordUsername);
	const updatedAt = String(options.updatedAt == null ? "" : options.updatedAt).trim() || new Date().toISOString();
	const removedLinks = [];
	let updated = false;
	let updatedCount = 0;
	for (let i = 0; i < tags.length; i++) {
		const tag = tags[i];
		const existing = candidates[tag] || { tag: tag };
		const clearResult = clearDiscordIdentityForPlayerTag_(rosterData, tag, {
			updatedAt: updatedAt,
		});
		if (clearResult && clearResult.updatedCanonical || clearResult && clearResult.updatedRosterCache) {
			updated = true;
		}
		updatedCount += toNonNegativeInt_(clearResult && clearResult.updatedCount);
		removedLinks.push(Object.assign(
			buildDiscordIdentityLinkSummary_(tag, existing),
			{
				removedDiscordId: clearResult && clearResult.removedDiscordId ? clearResult.removedDiscordId : "",
				removedDiscordUsername: clearResult && clearResult.removedDiscordUsername ? clearResult.removedDiscordUsername : "",
			},
		));
	}

	if (updated) {
		const validated = withRosterLastUpdatedAt_(rosterData, updatedAt);
		replaceActiveRosterData_(validated, { sourceSnapshot: sourceSnapshot });
	}

	return {
		ok: true,
		found: removedLinks.length > 0,
		updated: updated,
		lookupType: "discordUser",
		discordId: discordId,
		discordUsername: discordUsername,
		deletedCount: removedLinks.length,
		removedPlayerTags: removedLinks.map((link) => link.tag).filter((tag) => tag),
		removedLinks: removedLinks,
		updatedCount: updatedCount,
	};
}

// Convert a decoded active payload into the current strict active schema before
// validation. This is intentionally only used by manual one-time cleanup.
function buildManualCleanupActivePayload_(payloadRaw) {
	const data = payloadRaw && typeof payloadRaw === "object" && !Array.isArray(payloadRaw) ? payloadRaw : {};
	const stats = {
		convertedNoteFields: 0,
		droppedPlayerFields: 0,
		droppedRosterMetricStores: 0,
		migratedRootMetrics: false,
	};
	const out = {
		schemaVersion: typeof data.schemaVersion === "number" && isFinite(data.schemaVersion) ? data.schemaVersion : 1,
		pageTitle: typeof data.pageTitle === "string" ? data.pageTitle : "",
		rosterOrder: Array.isArray(data.rosterOrder) ? data.rosterOrder.slice() : [],
		rosters: [],
	};
	if (typeof data.lastUpdatedAt === "string" && data.lastUpdatedAt.trim()) out.lastUpdatedAt = data.lastUpdatedAt.trim();
	if (data.publicConfig && typeof data.publicConfig === "object" && !Array.isArray(data.publicConfig)) out.publicConfig = data.publicConfig;

	const metricsSource =
		data.playerMetrics && typeof data.playerMetrics === "object" && !Array.isArray(data.playerMetrics)
			? data.playerMetrics
			: data.metrics && typeof data.metrics === "object" && !Array.isArray(data.metrics)
				? data.metrics
				: null;
	stats.migratedRootMetrics = !data.playerMetrics && !!metricsSource;
	out.playerMetrics = sanitizePlayerMetricsStore_(metricsSource, out.lastUpdatedAt || new Date().toISOString());

	const rosters = Array.isArray(data.rosters) ? data.rosters : [];
	for (let i = 0; i < rosters.length; i++) {
		const roster = rosters[i] && typeof rosters[i] === "object" && !Array.isArray(rosters[i]) ? rosters[i] : {};
		if (roster.metrics && typeof roster.metrics === "object") stats.droppedRosterMetricStores++;
		if (roster.playerMetrics && typeof roster.playerMetrics === "object") stats.droppedRosterMetricStores++;
		const nextRoster = {
			id: typeof roster.id === "string" ? roster.id.trim() : "",
			title: typeof roster.title === "string" ? roster.title : "",
			connectedClanTag: normalizeTag_(roster.connectedClanTag),
			trackingMode: getRosterTrackingMode_(roster),
			main: buildManualCleanupRosterPlayers_(roster.main, stats),
			subs: buildManualCleanupRosterPlayers_(roster.subs, stats),
			missing: buildManualCleanupRosterPlayers_(roster.missing, stats),
		};
		if (roster.cwlStats && typeof roster.cwlStats === "object") nextRoster.cwlStats = roster.cwlStats;
		if (roster.regularWar && typeof roster.regularWar === "object") nextRoster.regularWar = roster.regularWar;
		if (roster.warPerformance && typeof roster.warPerformance === "object") nextRoster.warPerformance = roster.warPerformance;
		if (roster.publicLineupProjection && typeof roster.publicLineupProjection === "object") nextRoster.publicLineupProjection = roster.publicLineupProjection;
		if (roster.cwlPreparation && typeof roster.cwlPreparation === "object") nextRoster.cwlPreparation = roster.cwlPreparation;
		if (roster.cwlRosterMembership && typeof roster.cwlRosterMembership === "object") nextRoster.cwlRosterMembership = roster.cwlRosterMembership;
		if (roster.benchSuggestions && typeof roster.benchSuggestions === "object") nextRoster.benchSuggestions = roster.benchSuggestions;
		out.rosters.push(nextRoster);
	}

	const canonicalized = canonicalizeDiscordIdentityForRosterData_(out, {
		updatedAt: out.lastUpdatedAt || new Date().toISOString(),
		source: "manual-cleanup",
		allowRosterCacheUsernameUpdates: true,
	});
	stats.migratedDiscordIdentityFromRosterCache = toNonNegativeInt_(canonicalized && canonicalized.migratedFromRosterCache);
	stats.hydratedDiscordRosterCache = toNonNegativeInt_(canonicalized && canonicalized.hydratedRosterCache);

	return {
		rosterData: validateRosterData_(out),
		stats: stats,
	};
}

// Public Apps Script run-menu wrapper for repairing old active data that cannot
// pass the strict validator yet. It reads raw Firebase data, converts only known
// legacy active schema leftovers, validates, then writes the canonical layout.
function repairActiveFirebaseSchemaFromRawOnce() {
	const cleanupAt = new Date().toISOString();
	const activeNode = firebaseRequestJson_(FIREBASE_ACTIVE_PATH, "GET");
	let decodedPayload = null;
	let source = "firebase:/active";
	if (activeNode != null) {
		decodedPayload = decodeFirebaseObjectKeysRecursive_(activeNode);
	} else {
		const rootNode = firebaseRootRequestJson_("GET");
		if (!rootNode || typeof rootNode !== "object" || Array.isArray(rootNode)) {
			throw new Error("No /active payload or legacy root active payload was found.");
		}
		decodedPayload = decodeFirebaseObjectKeysRecursive_(rootNode);
		source = "firebase:/ (legacy-root)";
	}

	const repaired = buildManualCleanupActivePayload_(decodedPayload);
	const rosterData = repaired.rosterData;
	const metricEntryCount = countPlayerMetricsEntries_(rosterData && rosterData.playerMetrics);

	if (source === "firebase:/ (legacy-root)") {
		firebaseRootRequestJson_("PUT", {
			active: encodeFirebaseObjectKeysRecursive_(rosterData),
			archive: {
				publish: {},
				autorefreshDaily: {},
			},
			meta: {
				layoutVersion: FIREBASE_LAYOUT_VERSION,
				manualSchemaCleanupAt: cleanupAt,
				manualSchemaCleanupSource: source,
				manualSchemaCleanupMetricEntryCount: metricEntryCount,
			},
		});
		updateActiveRosterDataCaches_(JSON.stringify(rosterData));
	} else {
		writeValidatedActiveRosterDataToFirebase_(rosterData);
		firebaseRequestJson_(FIREBASE_META_PATH, "PATCH", {
			layoutVersion: FIREBASE_LAYOUT_VERSION,
			manualSchemaCleanupAt: cleanupAt,
			manualSchemaCleanupSource: source,
			manualSchemaCleanupMetricEntryCount: metricEntryCount,
		});
	}

	const counts = countRosterPayload_(rosterData);
	return {
		ok: true,
		cleanedAt: cleanupAt,
		source: source,
		activeLastUpdatedAt: String((rosterData && rosterData.lastUpdatedAt) || "").trim(),
		rosterCount: Array.isArray(rosterData.rosters) ? rosterData.rosters.length : 0,
		playerCount: counts.playerCount,
		noteCount: counts.noteCount,
		metricEntryCount: metricEntryCount,
		convertedNoteFields: toNonNegativeInt_(repaired.stats && repaired.stats.convertedNoteFields),
		droppedPlayerFields: toNonNegativeInt_(repaired.stats && repaired.stats.droppedPlayerFields),
		droppedRosterMetricStores: toNonNegativeInt_(repaired.stats && repaired.stats.droppedRosterMetricStores),
		migratedRootMetrics: !!(repaired.stats && repaired.stats.migratedRootMetrics),
	};
}

// Called from client.js via google.script.run (no CORS, short cache with Firebase backend)

function clearActiveRosterDataCache_() {
	const cache = getScriptCacheSafe_();
	const cacheKey = buildAssetTextCacheKey_(ACTIVE_ROSTER_FILENAME);
	// Ensure successful Firebase writes never leave an older active-roster cache value behind.
	removeStringFromCache_(cache, cacheKey);
}

function updateActiveRosterDataCaches_(text) {
	clearActiveRosterDataCache_();
	const cache = getScriptCacheSafe_();
	const payloadText = String(text == null ? "" : text);
	const cacheKey = buildAssetTextCacheKey_(ACTIVE_ROSTER_FILENAME);
	maybeCacheText_(cache, cacheKey, payloadText, getAssetTextCacheTtlSeconds_(ACTIVE_ROSTER_FILENAME), {
		maxChars: CACHE_SAFE_TEXT_MAX_CHARS,
		logOversize: true,
	});
}

// PUT an active roster payload to Firebase without touching caches.
// This is the final active write boundary, so it re-validates the contract even
// when callers believe they already hold validated data.
function putValidatedActiveRosterDataToFirebase_(validatedRosterData, optionsRaw) {
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const activeVersionIdOverride = String(options.activeVersionIdOverride == null ? "" : options.activeVersionIdOverride).trim();
	if (activeVersionIdOverride && !isSafeActiveVersionId_(activeVersionIdOverride)) {
		throw new Error("Active version override must use only letters, digits, underscore, and hyphen.");
	}
	const validated = validateRosterData_(validatedRosterData);
	const encodedPayload = encodeFirebaseObjectKeysRecursive_(validated);
	const activeFields = ["schemaVersion", "pageTitle", "rosterOrder", "rosters", "playerMetrics", "playerWarPerformance", "lastUpdatedAt", "publicConfig"];
	const writes = [];
	for (let i = 0; i < activeFields.length; i++) {
		const field = activeFields[i];
		writes.push({
			path: buildFirebaseChildPath_(FIREBASE_ACTIVE_PATH, field),
			payload: Object.prototype.hasOwnProperty.call(encodedPayload, field) ? encodedPayload[field] : null,
		});
	}
	firebaseBatchPutJson_(writes);
	const activeVersionId = activeVersionIdOverride || createActiveVersionId_("active-write");
	const versionWrite = writeActiveRosterVersionShards_(activeVersionId, validated, {
		publish: true,
		source: String(options.activeVersionSource || "active-write").trim() || "active-write",
	});
	const storageCleanup = cleanupFirebaseStorageRetentionBestEffort_("active roster write storage retention", {
		reason: "active-write",
		additionalProtectedVersionIds: [versionWrite.versionId],
	});
	const payloadText = JSON.stringify(validated);
	if (typeof enqueueCloudflareActiveTarget_ === "function") {
		const enqueue = function () {
			try {
				return enqueueCloudflareActiveTarget_(versionWrite.versionId, "active-roster-write");
			} catch (err) {
				Logger.log("Active roster Cloudflare enqueue failed after canonical write: %s", errorMessage_(err));
				return { ok: false, error: errorMessage_(err), queued: false };
			}
		};
		if (typeof deferActiveRosterLockAction_ === "function" && deferActiveRosterLockAction_(enqueue)) {
			return {
				rosterData: validated,
				text: payloadText,
				storageCleanup: storageCleanup,
				versionId: versionWrite.versionId,
				manifest: versionWrite.manifest,
			};
		}
		enqueue();
	}
	return {
		rosterData: validated,
		text: payloadText,
		storageCleanup: storageCleanup,
		versionId: versionWrite.versionId,
		manifest: versionWrite.manifest,
	};
}

function readLegacyActiveRosterSnapshotFromRawVersion_(versionIdRaw) {
	const versionId = String(versionIdRaw == null ? "" : versionIdRaw).trim();
	if (!versionId) throw new Error("Legacy active version id is required.");
	const encodedManifest = firebaseRequestJson_(buildRawLegacyActiveVersionPath_(versionId, "manifest"), "GET");
	if (!encodedManifest || typeof encodedManifest !== "object" || Array.isArray(encodedManifest)) throw new Error("Missing legacy active version manifest for " + versionId + ".");
	const manifest = decodeFirebaseObjectKeysRecursive_(encodedManifest);
	const rosterIds = Array.isArray(manifest.rosterIds) ? manifest.rosterIds.map(function (id) { return String(id || "").trim(); }).filter(function (id) { return !!id; }) : [];
	let rosters = [];
	if (rosterIds.length) {
		const paths = rosterIds.map(function (rosterId) { return buildRawLegacyActiveVersionPath_(versionId, "rosters/" + encodeFirebaseObjectKey_(rosterId)); });
		const encodedByPath = firebaseBatchGetJson_(paths);
		for (let i = 0; i < paths.length; i++) {
			const encoded = encodedByPath[paths[i]];
			if (!encoded || typeof encoded !== "object" || Array.isArray(encoded)) throw new Error("Missing legacy active version roster shard '" + rosterIds[i] + "'.");
			rosters.push(decodeFirebaseObjectKeysRecursive_(encoded));
		}
	} else {
		const encodedRosters = firebaseRequestJson_(buildRawLegacyActiveVersionPath_(versionId, "rosters"), "GET");
		const rosterMap = encodedRosters && typeof encodedRosters === "object" && !Array.isArray(encodedRosters) ? decodeFirebaseObjectKeysRecursive_(encodedRosters) : {};
		const ids = Object.keys(rosterMap).sort();
		rosters = ids.map(function (id) { return rosterMap[id]; });
	}
	const encodedMetrics = firebaseRequestJson_(buildRawLegacyActiveVersionPath_(versionId, "playerMetrics"), "GET");
	const playerMetrics = encodedMetrics && typeof encodedMetrics === "object" && !Array.isArray(encodedMetrics) ? decodeFirebaseObjectKeysRecursive_(encodedMetrics) : createEmptyPlayerMetricsStore_();
	const payload = {
		schemaVersion: typeof manifest.schemaVersion === "number" && isFinite(manifest.schemaVersion) ? manifest.schemaVersion : 1,
		pageTitle: typeof manifest.pageTitle === "string" ? manifest.pageTitle : "",
		rosterOrder: Array.isArray(manifest.rosterOrder) ? manifest.rosterOrder : rosterIds,
		rosters: rosters,
		playerMetrics: playerMetrics,
	};
	const requiresPlayerWarPerformance =
		(Array.isArray(manifest.requiredShards) && manifest.requiredShards.indexOf("playerWarPerformance") >= 0) ||
		toNonNegativeInt_(manifest.playerWarPerformanceSchemaVersion) >= PLAYER_WAR_TRACKING_SCHEMA_VERSION;
	if (requiresPlayerWarPerformance) {
		const encodedPerformance = firebaseRequestJson_(buildActiveVersionPath_(versionId, "playerWarPerformance"), "GET");
		if (!encodedPerformance || typeof encodedPerformance !== "object" || Array.isArray(encodedPerformance)) {
			throw new Error("Missing active version player-war performance for " + versionId + ".");
		}
		payload.playerWarPerformance = decodeFirebaseObjectKeysRecursive_(encodedPerformance);
	}
	if (manifest.lastUpdatedAt) payload.lastUpdatedAt = String(manifest.lastUpdatedAt || "");
	if (manifest.publicConfig && typeof manifest.publicConfig === "object") payload.publicConfig = manifest.publicConfig;
	const rosterData = validateRosterData_(payload);
	return { text: JSON.stringify(rosterData), rosterData: rosterData, source: "firebase:/activeVersions/" + encodeFirebaseObjectKey_(versionId), versionId: versionId, manifest: manifest };
}

// Handle write already-validated active roster data to Firebase.
function writeValidatedActiveRosterDataToFirebase_(validatedRosterData, optionsRaw) {
	const writeResult = putValidatedActiveRosterDataToFirebase_(validatedRosterData, optionsRaw);
	updateActiveRosterDataCaches_(writeResult.text);
	return writeResult;
}

// Get server date string.
function getServerDateString_(dateRaw) {
	const date = dateRaw instanceof Date ? dateRaw : new Date();
	const timezone = Session.getScriptTimeZone ? Session.getScriptTimeZone() : "Etc/UTC";
	return Utilities.formatDate(date, timezone, "yyyy-MM-dd");
}

// Parse iso to ms.
function parseIsoToMs_(isoRaw) {
	const text = String(isoRaw == null ? "" : isoRaw).trim();
	if (!text) return 0;
	let normalized = text;
	const clashTimestampMatch = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(?:\.(\d{3}))?Z$/.exec(text);
	if (clashTimestampMatch) {
		normalized =
			clashTimestampMatch[1] +
			"-" +
			clashTimestampMatch[2] +
			"-" +
			clashTimestampMatch[3] +
			"T" +
			clashTimestampMatch[4] +
			":" +
			clashTimestampMatch[5] +
			":" +
			clashTimestampMatch[6] +
			"." +
			(clashTimestampMatch[7] || "000") +
			"Z";
	}
	const ms = new Date(normalized).getTime();
	return isFinite(ms) ? ms : 0;
}

// Build safe publish archive key.
function buildSafePublishArchiveKey_(timestampRaw) {
	const date = timestampRaw ? new Date(timestampRaw) : new Date();
	const safeDate = isFinite(date.getTime()) ? date : new Date();
	const prefix = Utilities.formatDate(safeDate, "Etc/UTC", "yyyyMMdd'T'HHmmss_SSS'Z'");
	return prefix + "_" + Utilities.getUuid().slice(0, 8);
}

// Build a Firebase child path from one or more child segments. Existing
// two-argument callers retain the same behavior; variadic segments prevent
// sharded stores from accidentally collapsing onto their parent node.
function buildFirebaseChildPath_(parentPathRaw) {
	let path = normalizeFirebasePath_(parentPathRaw);
	for (let i = 1; i < arguments.length; i++) {
		const child = normalizeFirebasePath_(arguments[i]);
		if (!child) continue;
		path = path ? path + "/" + child : child;
	}
	return path;
}

// Handle read Firebase map object.
function readFirebaseMapObject_(pathRaw) {
	const payload = firebaseRequestJson_(pathRaw, "GET");
	if (!payload || typeof payload !== "object" || Array.isArray(payload)) return {};
	return payload;
}

// Handle list Firebase child keys.
function listFirebaseChildKeys_(pathRaw) {
	const payload = firebaseRequestJson_(pathRaw, "GET", undefined, { shallow: "true" });
	if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
	return Object.keys(payload);
}

// Normalize a Firebase child key for retention comparisons. Current generated
// version/run ids are Firebase-safe already, but this keeps old encoded keys
// comparable before deciding whether a node can be deleted.
function normalizeFirebaseStorageChildIdForRetention_(keyRaw) {
	const key = String(keyRaw == null ? "" : keyRaw).trim();
	if (!key) return "";
	let decoded = key;
	try {
		decoded = decodeFirebaseObjectKey_(key);
	} catch (err) {
		decoded = key;
	}
	return normalizeActiveVersionId_(decoded) || key;
}

// Mark one normalized id as retained.
function markFirebaseStorageRetentionId_(setRaw, idRaw) {
	const set = setRaw && typeof setRaw === "object" ? setRaw : {};
	const id = normalizeActiveVersionId_(idRaw);
	if (id) set[id] = true;
	return id;
}

// Protect versions referenced by canonical data, live refresh/publication work,
// and durable repairs. Unreferenced historical copies remain eligible for cleanup.
function buildFirebaseStorageRetentionState_(optionsRaw) {
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const retainedActiveVersionIds = {};
	const retainedAutoRefreshRunIds = {};
	const errors = [];

	try {
		markFirebaseStorageRetentionId_(retainedActiveVersionIds, readPublishedActiveVersionId_());
	} catch (err) {
		errors.push("currentVersionId: " + errorMessage_(err));
	}

	const additionalVersionIds = Array.isArray(options.additionalProtectedVersionIds) ? options.additionalProtectedVersionIds : [];
	for (let i = 0; i < additionalVersionIds.length; i++) {
		markFirebaseStorageRetentionId_(retainedActiveVersionIds, additionalVersionIds[i]);
	}
	const additionalRunIds = Array.isArray(options.additionalProtectedRunIds) ? options.additionalProtectedRunIds : [];
	for (let i = 0; i < additionalRunIds.length; i++) {
		markFirebaseStorageRetentionId_(retainedAutoRefreshRunIds, additionalRunIds[i]);
	}

	let currentQueue = null;
	if (typeof readAutoRefreshQueueCurrent_ === "function") {
		try {
			currentQueue = readAutoRefreshQueueCurrent_();
		} catch (err) {
			errors.push("autoRefreshCurrent: " + errorMessage_(err));
		}
	}
	const queueStatus = String((currentQueue && currentQueue.status) || "").trim();
	const isLiveQueue = !!(
		currentQueue &&
		currentQueue.kind === "auto-refresh-queue" &&
		(queueStatus === "running" || queueStatus === "finalizing")
	);
	if (isLiveQueue) {
		const runId = markFirebaseStorageRetentionId_(retainedAutoRefreshRunIds, currentQueue.runId);
		if (runId) markFirebaseStorageRetentionId_(retainedActiveVersionIds, runId);
		markFirebaseStorageRetentionId_(retainedActiveVersionIds, currentQueue.sourceVersionId);
	}
	try {
		const encoded = firebaseRequestJson_(FIREBASE_INTERNAL_CLOUDFLARE_PUBLISH_STATE_PATH, "GET");
		const publicationQueue = encoded == null ? null : decodeFirebaseObjectKeysRecursive_(encoded);
		if (publicationQueue != null) {
			const active = publicationQueue.active;
			if (!active || typeof active !== "object" || Array.isArray(active)) {
				throw new Error("Cloudflare publication references are invalid.");
			}
			markFirebaseStorageRetentionId_(retainedActiveVersionIds, active.committedVersionId);
			markFirebaseStorageRetentionId_(retainedActiveVersionIds, active.targetVersionId);
			if (active.migration) {
				markFirebaseStorageRetentionId_(retainedActiveVersionIds, active.migration.sourceVersionId);
				markFirebaseStorageRetentionId_(retainedActiveVersionIds, active.migration.targetVersionId);
			}
		}
	} catch (err) {
		errors.push("cloudflarePublishState: " + errorMessage_(err));
	}

	// Canonical repair markers are durable references to immutable source and
	// staging versions. Retention must protect all of them until the marker is
	// consumed; otherwise terminal queue cleanup can erase the only known-good
	// source before selector-last repair runs.
	try {
		const repairKeys = listFirebaseChildKeys_(FIREBASE_INTERNAL_AUTO_REFRESH_CANONICAL_REPAIRS_PATH);
		if (repairKeys.length > 100) throw new Error("Canonical repair marker retention bound exceeded.");
		for (let i = 0; i < repairKeys.length; i++) {
			const key = String(repairKeys[i] || "").trim();
			if (!key) continue;
			const encoded = firebaseRequestJson_(buildFirebaseChildPath_(FIREBASE_INTERNAL_AUTO_REFRESH_CANONICAL_REPAIRS_PATH, key), "GET");
			const marker = encoded && typeof encoded === "object" && !Array.isArray(encoded)
				? decodeFirebaseObjectKeysRecursive_(encoded)
				: null;
			if (!marker) continue;
			markFirebaseStorageRetentionId_(retainedActiveVersionIds, marker.runId || normalizeFirebaseStorageChildIdForRetention_(key));
			markFirebaseStorageRetentionId_(retainedActiveVersionIds, marker.sourceVersionId);
			markFirebaseStorageRetentionId_(retainedActiveVersionIds, marker.repairVersionId);
		}
	} catch (err) {
		errors.push("canonicalRepairs: " + errorMessage_(err));
	}

	return {
		retainedActiveVersionIds: retainedActiveVersionIds,
		retainedAutoRefreshRunIds: retainedAutoRefreshRunIds,
		currentQueueRunId: currentQueue && currentQueue.kind === "auto-refresh-queue" ? normalizeActiveVersionId_(currentQueue.runId) : "",
		errors: errors,
	};
}

// Delete child nodes under a Firebase path except explicitly retained ids.
function cleanupFirebaseChildNodesExceptRetained_(parentPathRaw, retainedIdsRaw, optionsRaw) {
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const parentPath = normalizeFirebasePath_(parentPathRaw);
	const retainedIds = retainedIdsRaw && typeof retainedIdsRaw === "object" ? retainedIdsRaw : {};
	const keys = listFirebaseChildKeys_(parentPath)
		.filter((key) => String(key == null ? "" : key).trim())
		.sort();
	const retainedCount = Object.keys(retainedIds).length;
	const keepNewestCount = Math.max(0, toNonNegativeInt_(options.keepNewestCount));
	if (options.requireRetained === true && retainedCount < 1 && keys.length > 0) {
		return {
			attempted: false,
			deletedCount: 0,
			existingCount: keys.length,
			retainedCount: retainedCount,
			extraRetainedCount: 0,
			skippedReason: "no-retained-id",
			deletedKeysSample: [],
		};
	}
	const deletedKeys = [];
	let extraRetainedCount = 0;
	for (let i = keys.length - 1; i >= 0; i--) {
		const key = String(keys[i] == null ? "" : keys[i]).trim();
		if (!key) continue;
		const comparableId = normalizeFirebaseStorageChildIdForRetention_(key);
		if (retainedIds[comparableId] || retainedIds[key]) continue;
		if (extraRetainedCount < keepNewestCount) {
			extraRetainedCount++;
			continue;
		}
		firebaseRequestJson_(buildFirebaseChildPath_(parentPath, key), "DELETE");
		deletedKeys.push(comparableId || key);
	}
	return {
		attempted: true,
		deletedCount: deletedKeys.length,
		existingCount: keys.length,
		retainedCount: retainedCount,
		extraRetainedCount: extraRetainedCount,
		deletedKeysSample: deletedKeys.slice(0, 20),
	};
}

// Delete old active-version shards while preserving the live public version and
// any in-progress queue source/staging version.
function cleanupActiveVersionRetention_(stateRaw) {
	const state = stateRaw && typeof stateRaw === "object" ? stateRaw : buildFirebaseStorageRetentionState_();
	if (state.errors && state.errors.length) {
		return {
			attempted: false,
			deletedCount: 0,
			skippedReason: "retention-state-indeterminate",
			retainedVersionIds: Object.keys(state.retainedActiveVersionIds || {}).sort(),
			retentionStateErrors: state.errors.slice(),
		};
	}
	const result = cleanupFirebaseChildNodesExceptRetained_(FIREBASE_ACTIVE_VERSIONS_PATH, state.retainedActiveVersionIds, {
		requireRetained: true,
		keepNewestCount: FIREBASE_ACTIVE_VERSION_HISTORY_KEEP_COUNT,
	});
	result.retainedVersionIds = Object.keys(state.retainedActiveVersionIds).sort();
	if (state.errors && state.errors.length) result.retentionStateErrors = state.errors.slice();
	return result;
}

// Clear legacy/current auto-refresh state that predates the tiny queue shape.
function cleanupLegacyAutoRefreshCurrentState_() {
	const shallow = firebaseRequestJson_(FIREBASE_INTERNAL_AUTO_REFRESH_JOB_PATH, "GET", undefined, { shallow: "true" });
	if (!shallow || typeof shallow !== "object" || Array.isArray(shallow)) {
		return { deleted: false, reason: "missing" };
	}
	let kind = "";
	try {
		kind = String(firebaseRequestJson_(buildFirebaseChildPath_(FIREBASE_INTERNAL_AUTO_REFRESH_JOB_PATH, "kind"), "GET") || "").trim();
	} catch (err) {
		return { deleted: false, reason: "classification-failed", error: errorMessage_(err) };
	}
	if (kind === "auto-refresh-queue") {
		return { deleted: false, reason: "queue-current" };
	}
	firebaseRequestJson_(FIREBASE_INTERNAL_AUTO_REFRESH_JOB_PATH, "DELETE");
	return { deleted: true, kind: kind };
}

// Delete completed/stale/failed auto-refresh run shards. A live queue run is
// protected so workers can continue safely.
function cleanupAutoRefreshRunRetention_(stateRaw) {
	const state = stateRaw && typeof stateRaw === "object" ? stateRaw : buildFirebaseStorageRetentionState_();
	if (state.errors && state.errors.length) {
		return {
			attempted: false,
			deletedCount: 0,
			skippedReason: "retention-state-indeterminate",
			retainedRunIds: Object.keys(state.retainedAutoRefreshRunIds || {}).sort(),
			retentionStateErrors: state.errors.slice(),
		};
	}
	const result = cleanupFirebaseChildNodesExceptRetained_(FIREBASE_INTERNAL_AUTO_REFRESH_RUNS_PATH, state.retainedAutoRefreshRunIds, {
		requireRetained: FIREBASE_AUTOREFRESH_RUN_HISTORY_KEEP_COUNT > 0,
		keepNewestCount: FIREBASE_AUTOREFRESH_RUN_HISTORY_KEEP_COUNT,
	});
	result.retainedRunIds = Object.keys(state.retainedAutoRefreshRunIds).sort();
	if (state.errors && state.errors.length) result.retentionStateErrors = state.errors.slice();
	return result;
}

// Apply all Firebase storage retention cleanup. This is intentionally separate
// from archive cleanup: archives keep bounded backups, while activeVersions and
// internal run shards are working storage and should not grow indefinitely.
function cleanupFirebaseStorageRetention_(optionsRaw, stateRaw) {
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	// Standalone/admin cleanup must not race a writer creating a new version or
	// run after the protected references have been read. Reuse a held job lock.
	if (!hasActiveRosterJobLockContext_()) {
		return withActiveRosterJobLock_("storage-retention-cleanup", 0, function () {
			return cleanupFirebaseStorageRetention_(options);
		});
	}
	const cleanupAt = new Date().toISOString();
	// A supplied snapshot is internal to the currently held lock. The standalone
	// path above deliberately discards it before acquiring a new lock.
	const state = stateRaw || buildFirebaseStorageRetentionState_(options);
	const activeVersions = cleanupActiveVersionRetention_(state);
	const legacyCurrent = state.errors.length
		? { deleted: false, reason: "retention-state-indeterminate" }
		: cleanupLegacyAutoRefreshCurrentState_();
	const autoRefreshRuns = cleanupAutoRefreshRunRetention_(state);
	firebaseRequestJson_(FIREBASE_META_PATH, "PATCH", {
		layoutVersion: FIREBASE_LAYOUT_VERSION,
		storageRetentionCleanupAt: cleanupAt,
		storageRetentionCleanupReason: String(options.reason || ""),
		storageRetentionActiveVersionDeletedCount: toNonNegativeInt_(activeVersions.deletedCount),
		storageRetentionAutoRefreshRunDeletedCount: toNonNegativeInt_(autoRefreshRuns.deletedCount),
		storageRetentionLegacyAutoRefreshCurrentDeleted: !!legacyCurrent.deleted,
	});
	return {
		ok: state.errors.length === 0 && !legacyCurrent.error,
		cleanedAt: cleanupAt,
		activeVersions: activeVersions,
		autoRefreshRuns: autoRefreshRuns,
		legacyAutoRefreshCurrent: legacyCurrent,
		errors: state.errors,
	};
}

// Best-effort wrapper for hot paths where retention cleanup must never fail an
// otherwise successful publish/refresh.
function cleanupFirebaseStorageRetentionBestEffort_(labelRaw, optionsRaw, stateRaw) {
	const label = String(labelRaw == null ? "Firebase storage retention cleanup" : labelRaw).trim() || "Firebase storage retention cleanup";
	try {
		return cleanupFirebaseStorageRetention_(optionsRaw, stateRaw);
	} catch (err) {
		Logger.log("%s failed: %s", label, errorMessage_(err));
		return { ok: false, error: errorMessage_(err) };
	}
}

// Public Apps Script run-menu wrapper for reclaiming Firebase storage after
// activeVersions/internal growth. Run this once after deployment if the database
// is already over quota.
function runFirebaseStorageRetentionCleanupOnce() {
	return cleanupFirebaseStorageRetention_({ reason: "manual-run-menu" });
}

// Handle write archived roster payload.
function writeArchivedRosterPayload_(pathRaw, rosterDataRaw) {
	const validated = validateRosterData_(rosterDataRaw);
	const encoded = encodeFirebaseObjectKeysRecursive_(validated);
	firebaseRequestJson_(pathRaw, "PUT", encoded);
	return validated;
}

// Create a publish archive backup from snapshot.
function createPublishArchiveBackupFromSnapshot_(sourceSnapshotRaw, timestampRaw) {
	const sourceSnapshot = sourceSnapshotRaw && typeof sourceSnapshotRaw === "object" ? sourceSnapshotRaw : null;
	if (!sourceSnapshot || !sourceSnapshot.rosterData) {
		return { created: false, key: "" };
	}
	const key = buildSafePublishArchiveKey_(timestampRaw);
	const path = buildFirebaseChildPath_(FIREBASE_ARCHIVE_PUBLISH_PATH, key);
	writeArchivedRosterPayload_(path, sourceSnapshot.rosterData);
	return { created: true, key: key };
}

// Clean up publish archive backups.
function cleanupPublishArchiveBackups_() {
	const keys = listFirebaseChildKeys_(FIREBASE_ARCHIVE_PUBLISH_PATH)
		.filter((key) => key)
		.sort()
		.reverse();
	let deletedCount = 0;
	for (let i = FIREBASE_PUBLISH_ARCHIVE_KEEP_COUNT; i < keys.length; i++) {
		firebaseRequestJson_(buildFirebaseChildPath_(FIREBASE_ARCHIVE_PUBLISH_PATH, keys[i]), "DELETE");
		deletedCount++;
	}
	return deletedCount;
}

// Create an auto refresh daily archive if needed.
function createAutoRefreshDailyArchiveIfNeeded_(dateStringRaw, rosterDataRaw) {
	const archiveDate = String(dateStringRaw == null ? "" : dateStringRaw).trim() || getServerDateString_(new Date());
	if (!/^\d{4}-\d{2}-\d{2}$/.test(archiveDate)) {
		return { created: false, existed: false, archiveDate: "", key: "" };
	}
	const path = buildFirebaseChildPath_(FIREBASE_ARCHIVE_AUTOREFRESH_DAILY_PATH, archiveDate);
	const existing = firebaseRequestJson_(path, "GET", undefined, { shallow: "true" });
	if (existing && typeof existing === "object" && !Array.isArray(existing)) {
		return { created: false, existed: true, archiveDate: archiveDate, key: archiveDate };
	}
	writeArchivedRosterPayload_(path, rosterDataRaw);
	return { created: true, existed: false, archiveDate: archiveDate, key: archiveDate };
}

// Clean up old auto refresh daily archives.
function cleanupOldAutoRefreshDailyArchives_() {
	const keys = listFirebaseChildKeys_(FIREBASE_ARCHIVE_AUTOREFRESH_DAILY_PATH)
		.filter((key) => /^\d{4}-\d{2}-\d{2}$/.test(key))
		.sort()
		.reverse();
	let deletedCount = 0;
	for (let i = FIREBASE_AUTOREFRESH_DAILY_KEEP_COUNT; i < keys.length; i++) {
		firebaseRequestJson_(buildFirebaseChildPath_(FIREBASE_ARCHIVE_AUTOREFRESH_DAILY_PATH, keys[i]), "DELETE");
		deletedCount++;
	}
	return deletedCount;
}

// Find latest auto refresh archive date.
function findLatestAutoRefreshArchiveDate_() {
	const keys = listFirebaseChildKeys_(FIREBASE_ARCHIVE_AUTOREFRESH_DAILY_PATH)
		.filter((key) => /^\d{4}-\d{2}-\d{2}$/.test(key))
		.sort();
	return keys.length ? keys[keys.length - 1] : "";
}

// Mark active data write success.
function markActiveDataWriteSuccess_(timestampRaw, sourceRaw) {
	const timestamp = String(timestampRaw == null ? "" : timestampRaw).trim() || new Date().toISOString();
	const sourceText = String(sourceRaw == null ? "" : sourceRaw)
		.trim()
		.toLowerCase();
	const source =
		sourceText === ACTIVE_DATA_WRITE_SOURCE_PUBLISH ||
		sourceText === ACTIVE_DATA_WRITE_SOURCE_AUTO_REFRESH ||
		sourceText === ACTIVE_DATA_WRITE_SOURCE_DISCORD_SYNC
			? sourceText
			: ACTIVE_DATA_WRITE_SOURCE_UNKNOWN;
	const props = PropertiesService.getScriptProperties();
	props.setProperties(
		{
			[ACTIVE_DATA_LAST_SUCCESSFUL_WRITE_AT_PROPERTY]: timestamp,
			[ACTIVE_DATA_LAST_SUCCESSFUL_WRITE_SOURCE_PROPERTY]: source,
		},
		false,
	);
}

// Get last successful active write at.
function getLastSuccessfulActiveWriteAt_() {
	const props = PropertiesService.getScriptProperties();
	const text = String(props.getProperty(ACTIVE_DATA_LAST_SUCCESSFUL_WRITE_AT_PROPERTY) || "").trim();
	if (text) return text;
	try {
		const activeData = readActiveRosterData_();
		const fallback = String((activeData && activeData.lastUpdatedAt) || "").trim();
		if (!fallback) return "";
		props.setProperties(
			{
				[ACTIVE_DATA_LAST_SUCCESSFUL_WRITE_AT_PROPERTY]: fallback,
				[ACTIVE_DATA_LAST_SUCCESSFUL_WRITE_SOURCE_PROPERTY]: ACTIVE_DATA_WRITE_SOURCE_UNKNOWN,
			},
			false,
		);
		return fallback;
	} catch (err) {
		return "";
	}
}

// Get last successful active write source.
function getLastSuccessfulActiveWriteSource_() {
	const props = PropertiesService.getScriptProperties();
	const source = String(props.getProperty(ACTIVE_DATA_LAST_SUCCESSFUL_WRITE_SOURCE_PROPERTY) || "")
		.trim()
		.toLowerCase();
	if (
		source === ACTIVE_DATA_WRITE_SOURCE_PUBLISH ||
		source === ACTIVE_DATA_WRITE_SOURCE_AUTO_REFRESH ||
		source === ACTIVE_DATA_WRITE_SOURCE_DISCORD_SYNC
	)
		return source;
	return ACTIVE_DATA_WRITE_SOURCE_UNKNOWN;
}

// Return whether recent successful active write.
function isRecentSuccessfulActiveWrite_(optionsRaw) {
	const options = optionsRaw && typeof optionsRaw === "object" ? optionsRaw : {};
	const ignoreAutoRefreshWrites = options.ignoreAutoRefreshWrites === true;
	const lastWriteAt = getLastSuccessfulActiveWriteAt_();
	const lastWriteMs = parseIsoToMs_(lastWriteAt);
	if (!lastWriteMs) return false;
	if (ignoreAutoRefreshWrites) {
		const source = getLastSuccessfulActiveWriteSource_();
		if (source === ACTIVE_DATA_WRITE_SOURCE_AUTO_REFRESH) return false;
	}
	return Date.now() - lastWriteMs < AUTO_REFRESH_INTERVAL_MS;
}

// Handle replace active roster data.
function replaceActiveRosterData_(validatedRosterData, options) {
	const opts = options && typeof options === "object" ? options : {};
	let validated = validateRosterData_(validatedRosterData);
	let sourceSnapshot = opts.sourceSnapshot && typeof opts.sourceSnapshot === "object" ? opts.sourceSnapshot : null;
	if (!sourceSnapshot) {
		try {
			sourceSnapshot = readActiveRosterSnapshot_();
		} catch (err) {
			sourceSnapshot = null;
		}
	}
	// Browser/admin payloads are not trusted as historical aggregates. Preserve
	// the server-owned global read model unless a central finalizer/migration
	// explicitly supplied it.
	if (opts.acceptServerOwnedPlayerWarPerformance !== true) {
		delete validated.playerWarPerformance;
		if (sourceSnapshot && sourceSnapshot.rosterData && sourceSnapshot.rosterData.playerWarPerformance) {
			validated.playerWarPerformance = sanitizePlayerWarPerformanceStore_(sourceSnapshot.rosterData.playerWarPerformance);
		}
		validated = validateRosterData_(validated);
	}
	const canonicalized = canonicalizeDiscordIdentityForRosterData_(validated, {
		sourceRosterData: sourceSnapshot && sourceSnapshot.rosterData,
		updatedAt: validated.lastUpdatedAt || new Date().toISOString(),
		source: opts.discordSource || "active-write",
		allowRosterCacheUsernameUpdates: opts.allowRosterCacheUsernameUpdates === true,
	});
	if (canonicalized && (canonicalized.updatedCanonical || canonicalized.updatedRosterCache)) {
		validated = validateRosterData_(canonicalized.rosterData);
	}
	const writeResult = writeValidatedActiveRosterDataToFirebase_(validated, {
		activeVersionIdOverride: opts.activeVersionIdOverride,
		activeVersionSource: opts.activeVersionSource,
	});

	return {
		replacedCount: sourceSnapshot ? 1 : 0,
		validatedRosterData: writeResult.rosterData,
		text: writeResult.text,
		storageCleanup: writeResult.storageCleanup || null,
		versionId: String(writeResult.versionId || ""),
		manifest: writeResult.manifest || null,
	};
}
