const MAX_REQUESTS_PER_TAB = 5000;
const RESPONSE_BODY_PREVIEW_LIMIT = 500000;
const MAX_RESPONSE_BODY_BYTES = 10485760;
const PERSISTED_STATE_KEY = "capture_state_v2";
const PERSIST_DELAY_MS = 250;

const tabData = new Map();
const sessionData = new Map();
const popupCaptures = new Map();
let nextSessionId = 1;
let restoreStatePromise = null;
let persistTimer = null;
let persistQueue = Promise.resolve();

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

// ── Persist / Restore ──────────────────────────────────────────────

function buildPersistedState() {
    return {
        nextSessionId,
        tabs: Array.from(tabData.entries()).map(([tabId, data]) => ({
            tabId,
            sessionId: data.sessionId,
            requests: data.requests,
            pageId: data.pageId,
            pageUrl: data.pageUrl,
            pageHistory: data.pageHistory,
            openerTabId: data.openerTabId
        })),
        sessions: Array.from(sessionData.entries()).map(([sessionId, session]) => ({
            sessionId,
            rootTabId: session.rootTabId,
            tabIds: Array.from(session.tabIds),
            archivedTabs: Array.from(session.archivedTabs.values())
        })),
        popupCaptures: Array.from(popupCaptures.entries())
    };
}

function hydrateTabEntry(rawTab) {
    const tabId = Number(rawTab?.tabId);
    if (!Number.isFinite(tabId)) return;

    const requests = Array.isArray(rawTab?.requests) ? rawTab.requests : [];
    tabData.set(tabId, {
        sessionId: typeof rawTab?.sessionId === "number" ? rawTab.sessionId : null,
        requests,
        byId: new Map(requests.map((req) => [req.id, req])),
        attached: false,
        attachPromise: null,
        pageId: typeof rawTab?.pageId === "number" ? rawTab.pageId : 1,
        pageUrl: typeof rawTab?.pageUrl === "string" ? rawTab.pageUrl : "",
        pageHistory: Array.isArray(rawTab?.pageHistory) ? rawTab.pageHistory : [],
        openerTabId: typeof rawTab?.openerTabId === "number" ? rawTab.openerTabId : null
    });
}

function hydrateSessionEntry(rawSession) {
    const sessionId = Number(rawSession?.sessionId);
    if (!Number.isFinite(sessionId)) return;

    const archivedTabs = new Map();
    const archivedEntries = Array.isArray(rawSession?.archivedTabs) ? rawSession.archivedTabs : [];

    for (const archivedTab of archivedEntries) {
        const archivedTabId = Number(archivedTab?.tabId);
        if (!Number.isFinite(archivedTabId)) continue;

        archivedTabs.set(archivedTabId, {
            ...archivedTab,
            requests: Array.isArray(archivedTab?.requests) ? archivedTab.requests : [],
            pageHistory: Array.isArray(archivedTab?.pageHistory) ? archivedTab.pageHistory : []
        });
    }

    sessionData.set(sessionId, {
        rootTabId: typeof rawSession?.rootTabId === "number" ? rawSession.rootTabId : null,
        tabIds: new Set(Array.isArray(rawSession?.tabIds) ? rawSession.tabIds : []),
        archivedTabs
    });
}

async function restorePersistedState() {
    if (!chrome.storage?.local) return;

    try {
        const stored = await chrome.storage.local.get(PERSISTED_STATE_KEY);
        const snapshot = stored?.[PERSISTED_STATE_KEY];

        tabData.clear();
        sessionData.clear();
        popupCaptures.clear();
        nextSessionId = 1;

        if (!snapshot || typeof snapshot !== "object") return;

        nextSessionId = Number.isFinite(snapshot.nextSessionId) ? Math.max(1, snapshot.nextSessionId) : 1;

        const tabs = Array.isArray(snapshot.tabs) ? snapshot.tabs : [];
        const sessions = Array.isArray(snapshot.sessions) ? snapshot.sessions : [];

        for (const rawTab of tabs) {
            hydrateTabEntry(rawTab);
        }

        for (const rawSession of sessions) {
            hydrateSessionEntry(rawSession);
        }

        if (Array.isArray(snapshot.popupCaptures)) {
            for (const [key, val] of snapshot.popupCaptures) {
                popupCaptures.set(key, val);
            }
        }
    } catch (error) {
        console.error("[Logger] Failed to restore persisted state:", error);
    }
}

function ensureStateReady() {
    return restoreStatePromise || Promise.resolve();
}

function persistStateNow() {
    if (!chrome.storage?.local) return Promise.resolve();

    if (persistTimer) {
        clearTimeout(persistTimer);
        persistTimer = null;
    }

    const snapshot = buildPersistedState();
    persistQueue = persistQueue
        .catch(() => {})
        .then(() => chrome.storage.local.set({ [PERSISTED_STATE_KEY]: snapshot }));

    return persistQueue.catch((error) => {
        console.error("[Logger] Failed to persist state:", error);
    });
}

function schedulePersistState(delay = PERSIST_DELAY_MS) {
    if (persistTimer) return;

    persistTimer = setTimeout(() => {
        persistTimer = null;
        void persistStateNow();
    }, delay);
}

function isInternalUrl(url) {
    return typeof url === "string" && (
        url.startsWith("chrome://") ||
        url.startsWith("chrome-extension://") ||
        url.startsWith("devtools://")
    );
}

restoreStatePromise = restorePersistedState();

// ── Tab / Session helpers ──────────────────────────────────────────

function ensureTabData(tabId) {
    if (!tabData.has(tabId)) {
        tabData.set(tabId, {
            sessionId: null,
            requests: [],
            byId: new Map(),
            attached: false,
            attachPromise: null,
            pageId: 1,
            pageUrl: "",
            pageHistory: [],
            openerTabId: null
        });
    }
    return tabData.get(tabId);
}

function createSession(rootTabId) {
    const sessionId = nextSessionId;
    nextSessionId += 1;

    sessionData.set(sessionId, {
        rootTabId,
        tabIds: new Set(),
        archivedTabs: new Map()
    });

    schedulePersistState();
    return sessionId;
}

function getSession(sessionId) {
    return typeof sessionId === "number" ? sessionData.get(sessionId) || null : null;
}

function getTrackedSessionId(tabId) {
    return tabData.get(tabId)?.sessionId ?? null;
}

function getSessionTabIds(sessionId) {
    const session = getSession(sessionId);
    return session ? Array.from(session.tabIds) : [];
}

function removeTabFromSession(tabId) {
    const data = tabData.get(tabId);
    if (!data?.sessionId) return;

    const sessionId = data.sessionId;
    const session = getSession(sessionId);

    if (session) {
        session.tabIds.delete(tabId);

        if (session.rootTabId === tabId) {
            const [nextRootTabId] = session.tabIds;
            if (typeof nextRootTabId === "number") {
                session.rootTabId = nextRootTabId;
            } else {
                sessionData.delete(sessionId);
            }
        } else if (session.tabIds.size === 0) {
            sessionData.delete(sessionId);
        }
    }

    data.sessionId = null;
    data.openerTabId = null;
    schedulePersistState();
}

function archiveClosedTab(tabId, data) {
    if (!data?.sessionId) return;

    const session = getSession(data.sessionId);
    if (!session) return;

    const isPopup = session.rootTabId !== tabId;
    session.archivedTabs.set(tabId, {
        tabId,
        pageId: data.pageId,
        pageUrl: data.pageUrl,
        isPopup,
        openerTabId: data.openerTabId,
        attached: false,
        closed: true,
        closedAt: Date.now(),
        requests: data.requests.map((req) => ({
            ...req,
            tabClosed: true
        })),
        pageHistory: data.pageHistory.map((entry) => ({
            ...entry
        }))
    });
    schedulePersistState();
}

function moveTabToSession(tabId, sessionId, openerTabId = null) {
    const data = ensureTabData(tabId);
    const session = getSession(sessionId);
    if (!session) return data;

    if (data.sessionId && data.sessionId !== sessionId) {
        removeTabFromSession(tabId);
    }

    data.sessionId = sessionId;
    data.openerTabId = typeof openerTabId === "number" ? openerTabId : null;
    session.tabIds.add(tabId);

    schedulePersistState();
    return data;
}

function ensureSessionForTab(tabId, openerTabId = null) {
    const existingSessionId = getTrackedSessionId(tabId);
    if (existingSessionId) return existingSessionId;

    const openerSessionId = typeof openerTabId === "number"
        ? getTrackedSessionId(openerTabId)
        : null;

    const sessionId = openerSessionId || createSession(tabId);
    moveTabToSession(tabId, sessionId, openerTabId);
    return sessionId;
}

function handleNavigation(tabId, url) {
    const data = tabData.get(tabId);
    if (!data?.sessionId || !url || isInternalUrl(url)) return;

    if (!data.pageUrl) {
        data.pageUrl = url;
        data.pageHistory.push({
            pageId: data.pageId,
            url,
            timestamp: Date.now()
        });
        schedulePersistState();
        return;
    }

    if (url === data.pageUrl) return;

    data.pageId += 1;
    data.pageHistory.push({
        pageId: data.pageId,
        url,
        timestamp: Date.now()
    });
    data.pageUrl = url;

    schedulePersistState();
}

// ── Request helpers ────────────────────────────────────────────────

function trimText(text, limit) {
    if (typeof text !== "string") return text;
    if (text.length <= limit) return text;
    return `${text.slice(0, limit)}\n...[TRUNCATED]...`;
}

function isLikelyBinaryMime(mimeType) {
    const mt = String(mimeType || "").toLowerCase();
    if (!mt) return false;

    return (
        mt.startsWith("image/") ||
        mt.startsWith("video/") ||
        mt.startsWith("audio/") ||
        mt.startsWith("font/") ||
        mt === "application/octet-stream" ||
        mt === "application/pdf" ||
        mt === "application/zip"
    );
}

function shouldCaptureResponseBody(req) {
    if (!req) return false;

    const method = String(req.method || "").toUpperCase();
    if (method === "HEAD" || req.status === 204 || req.status === 304) return false;

    if (typeof req.encodedDataLength === "number" && req.encodedDataLength > MAX_RESPONSE_BODY_BYTES) {
        req.responseBodySkipped = `response-too-large(${req.encodedDataLength})`;
        return false;
    }

    if (isLikelyBinaryMime(req.mimeType)) {
        req.responseBodySkipped = `binary-mime(${req.mimeType})`;
        return false;
    }

    return true;
}

function pushRequest(data, request) {
    data.requests.push(request);
    data.byId.set(request.id, request);

    if (data.requests.length > MAX_REQUESTS_PER_TAB) {
        const dropped = data.requests.shift();
        if (dropped) {
            const current = data.byId.get(dropped.id);
            if (current === dropped) data.byId.delete(dropped.id);
        }
    }

    schedulePersistState();
}

function getRequestTypeCategory(type) {
    const t = String(type || "").toUpperCase();
    if (t === "XHR" || t === "FETCH") return "fetch_xhr";
    if (t === "DOCUMENT" || t === "SUBDOCUMENT") return "document";
    if (t === "SCRIPT") return "script";
    if (t === "STYLESHEET") return "stylesheet";
    if (t === "IMAGE" || t === "MEDIA") return "media";
    if (t === "FONT") return "font";
    if (t === "WEBSOCKET") return "websocket";
    if (t === "EVENTSOURCE") return "eventsource";
    if (t === "MANIFEST") return "manifest";
    if (t === "PING" || t === "BEACON" || t === "CSP_REPORT" || t === "CSPVIOLATIONREPORT") return "beacon";
    if (t === "PREFLIGHT") return "preflight";
    if (t === "SIGNEDEXCHANGE") return "other";
    if (t === "PREFETCH") return "prefetch";
    if (t === "OTHER") return "other";
    return "other";
}

function buildRequestEntry(tabId, data, params) {
    const session = getSession(data.sessionId);
    const rootTabId = session?.rootTabId ?? tabId;

    return {
        id: params.requestId,
        tabId,
        sessionId: data.sessionId,
        rootTabId,
        openerTabId: data.openerTabId,
        isPopup: rootTabId !== tabId,
        time: Date.now(),
        requestTimestamp: typeof params.timestamp === "number" ? params.timestamp : null,
        wallTime: typeof params.wallTime === "number" ? params.wallTime : null,
        type: params.type,
        typeCategory: getRequestTypeCategory(params.type),
        method: params.request?.method,
        url: params.request?.url,
        requestHeaders: params.request?.headers || {},
        postData: params.request?.postData,
        initiator: params.initiator,
        priority: params.request?.initialPriority,
        hasPostData: Boolean(params.request?.hasPostData || params.request?.postData),
        finished: false,
        failed: false,
        pageId: data.pageId || 1,
        pageUrl: data.pageUrl || ""
    };
}

function decodeBase64Utf8(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

// ── Debugger attach / request body capture ─────────────────────────

async function attachDebugger(tabId) {
    const data = ensureTabData(tabId);
    if (data.attached) return;
    if (data.attachPromise) return data.attachPromise;

    data.attachPromise = (async () => {
        await chrome.debugger.attach({ tabId }, "1.3");
        data.attached = true;

        await chrome.debugger.sendCommand({ tabId }, "Network.enable", {
            maxTotalBufferSize: 104857600,
            maxResourceBufferSize: 10485760,
            maxPostDataSize: 10485760
        });

        console.log(`[Logger] Attached debugger tab ${tabId}`);
    })().finally(() => {
        data.attachPromise = null;
    });

    return data.attachPromise;
}

async function trackAndAttachTab(tabId) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    const openerTabId = typeof tab?.openerTabId === "number" ? tab.openerTabId : null;

    ensureSessionForTab(tabId, openerTabId);

    if (tab?.url) {
        handleNavigation(tabId, tab.url);
    }

    await attachDebugger(tabId);
    return getTrackedSessionId(tabId);
}

async function fetchRequestPostData(tabId, requestId) {
    try {
        const result = await chrome.debugger.sendCommand(
            { tabId },
            "Network.getRequestPostData",
            { requestId }
        );
        return result?.postData || null;
    } catch {
        return null;
    }
}

async function fillResponseBody(tabId, req, requestId) {
    if (!shouldCaptureResponseBody(req)) return;

    try {
        const result = await chrome.debugger.sendCommand(
            { tabId },
            "Network.getResponseBody",
            { requestId }
        );
        if (!result) return;

        req.base64 = Boolean(result.base64Encoded);
        if (!result.base64Encoded) {
            req.responseBody = trimText(result.body, RESPONSE_BODY_PREVIEW_LIMIT);
            return;
        }

        const maxBase64Chars = Math.ceil((RESPONSE_BODY_PREVIEW_LIMIT * 4) / 3);
        const limitedBase64 = String(result.body || "").slice(0, maxBase64Chars);

        try {
            req.responseBody = trimText(decodeBase64Utf8(limitedBase64), RESPONSE_BODY_PREVIEW_LIMIT);
        } catch {
            req.responseBody = trimText(limitedBase64, RESPONSE_BODY_PREVIEW_LIMIT);
            req.responseBodyEncoding = "base64";
        }
    } catch (error) {
        req.responseBodyError = error?.message || String(error);
    } finally {
        await persistStateNow();
    }
}

// ── Popup / blank page capture ─────────────────────────────────────

async function capturePopupContent(tabId) {
    try {
        const data = tabData.get(tabId);
        if (!data?.attached) return null;

        const docResult = await chrome.debugger.sendCommand(
            { tabId },
            "Runtime.evaluate",
            {
                expression: `(function() {
                    try {
                        return {
                            url: location.href,
                            title: document.title || '',
                            html: document.documentElement ? document.documentElement.outerHTML : '',
                            contentType: document.contentType || 'text/html'
                        };
                    } catch(e) {
                        return { error: e.message };
                    }
                })()`,
                returnByValue: true
            }
        );

        if (docResult?.result?.value) {
            const captured = {
                tabId,
                capturedAt: Date.now(),
                ...docResult.result.value
            };

            popupCaptures.set(tabId, captured);
            schedulePersistState();
            return captured;
        }
    } catch (err) {
        console.warn(`[Logger] Failed to capture popup content tab ${tabId}:`, err);
    }
    return null;
}

async function savePopupToNewTab(tabId) {
    let captured = popupCaptures.get(tabId);

    if (!captured) {
        captured = await capturePopupContent(tabId);
    }

    if (!captured?.html) {
        const data = tabData.get(tabId);
        if (data?.pageUrl) {
            const newTab = await chrome.tabs.create({ url: data.pageUrl, active: true });
            return { success: true, newTabId: newTab.id, method: "url_navigate" };
        }
        return { success: false, reason: "no_content" };
    }

    const blob = new Blob([captured.html], { type: captured.contentType || "text/html" });
    const reader = new FileReader();

    return new Promise((resolve) => {
        reader.onloadend = async () => {
            try {
                const newTab = await chrome.tabs.create({
                    url: reader.result,
                    active: true
                });
                resolve({
                    success: true,
                    newTabId: newTab.id,
                    method: "data_url",
                    originalUrl: captured.url,
                    title: captured.title
                });
            } catch (err) {
                resolve({ success: false, reason: err.message });
            }
        };
        reader.readAsDataURL(blob);
    });
}

// ── Build response for sidepanel ───────────────────────────────────

function buildLogsResponse(tabId, filters = {}) {
    const data = tabData.get(tabId);
    if (!data?.sessionId) {
        return {
            sessionId: null,
            rootTabId: null,
            currentTabId: tabId,
            tabs: [],
            latestPageByTab: {},
            pageHistory: [],
            requests: [],
            pageId: 1,
            pageUrl: "",
            popupCaptures: []
        };
    }

    const session = getSession(data.sessionId);
    const rootTabId = session?.rootTabId ?? tabId;
    const tabIds = getSessionTabIds(data.sessionId);

    const requests = [];
    const pageHistory = [];
    const latestPageByTab = {};
    const tabs = [];
    const popupCapturesList = [];

    for (const relatedTabId of tabIds) {
        const relatedData = tabData.get(relatedTabId);
        if (!relatedData) continue;

        const isPopup = rootTabId !== relatedTabId;
        latestPageByTab[relatedTabId] = {
            pageId: relatedData.pageId,
            pageUrl: relatedData.pageUrl,
            isPopup,
            openerTabId: relatedData.openerTabId
        };

        tabs.push({
            tabId: relatedTabId,
            pageId: relatedData.pageId,
            pageUrl: relatedData.pageUrl,
            isPopup,
            openerTabId: relatedData.openerTabId,
            attached: relatedData.attached,
            hasPopupCapture: popupCaptures.has(relatedTabId)
        });

        for (const req of relatedData.requests) {
            requests.push(req);
        }

        for (const entry of relatedData.pageHistory) {
            pageHistory.push({
                ...entry,
                tabId: relatedTabId,
                isPopup,
                openerTabId: relatedData.openerTabId
            });
        }

        if (popupCaptures.has(relatedTabId)) {
            const pc = popupCaptures.get(relatedTabId);
            popupCapturesList.push({
                tabId: relatedTabId,
                url: pc.url,
                title: pc.title,
                capturedAt: pc.capturedAt,
                htmlLength: pc.html?.length || 0
            });
        }
    }

    for (const archivedTab of session?.archivedTabs?.values?.() || []) {
        latestPageByTab[archivedTab.tabId] = {
            pageId: archivedTab.pageId,
            pageUrl: archivedTab.pageUrl,
            isPopup: archivedTab.isPopup,
            openerTabId: archivedTab.openerTabId,
            closed: true,
            closedAt: archivedTab.closedAt
        };

        tabs.push({
            tabId: archivedTab.tabId,
            pageId: archivedTab.pageId,
            pageUrl: archivedTab.pageUrl,
            isPopup: archivedTab.isPopup,
            openerTabId: archivedTab.openerTabId,
            attached: false,
            closed: true,
            closedAt: archivedTab.closedAt,
            hasPopupCapture: popupCaptures.has(archivedTab.tabId)
        });

        for (const req of archivedTab.requests) {
            requests.push(req);
        }

        for (const entry of archivedTab.pageHistory) {
            pageHistory.push({
                ...entry,
                tabId: archivedTab.tabId,
                isPopup: archivedTab.isPopup,
                openerTabId: archivedTab.openerTabId,
                closed: true,
                closedAt: archivedTab.closedAt
            });
        }

        if (popupCaptures.has(archivedTab.tabId)) {
            const pc = popupCaptures.get(archivedTab.tabId);
            popupCapturesList.push({
                tabId: archivedTab.tabId,
                url: pc.url,
                title: pc.title,
                capturedAt: pc.capturedAt,
                htmlLength: pc.html?.length || 0,
                closed: true
            });
        }
    }

    pageHistory.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

    return {
        sessionId: data.sessionId,
        rootTabId,
        currentTabId: tabId,
        tabs,
        latestPageByTab,
        pageHistory,
        requests,
        pageId: data.pageId,
        pageUrl: data.pageUrl,
        popupCaptures: popupCapturesList
    };
}

function clearSessionLogs(tabId) {
    const data = tabData.get(tabId);
    if (!data?.sessionId) return;

    for (const relatedTabId of getSessionTabIds(data.sessionId)) {
        const relatedData = tabData.get(relatedTabId);
        if (!relatedData) continue;

        relatedData.requests = [];
        relatedData.byId.clear();
    }

    const session = getSession(data.sessionId);
    if (session) {
        session.archivedTabs.clear();
    }

    // Clear popup captures for this session
    for (const relatedTabId of getSessionTabIds(data.sessionId)) {
        popupCaptures.delete(relatedTabId);
    }

    schedulePersistState();
}

// ── Debugger event listener (captures ALL request types) ───────────

chrome.debugger.onEvent.addListener((source, method, params) => {
    const tabId = source.tabId;
    if (typeof tabId !== "number") return;

    const data = tabData.get(tabId);
    if (!data?.sessionId) return;

    if (method === "Network.requestWillBeSent") {
        const existing = data.byId.get(params.requestId);

        if (existing && params.redirectResponse) {
            existing.redirectStatus = params.redirectResponse.status;
            existing.redirectStatusText = params.redirectResponse.statusText;
            existing.redirectHeaders = params.redirectResponse.headers;
            existing.redirectedTo = params.request?.url;
            existing.finished = true;
            schedulePersistState();
        } else if (existing && !params.redirectResponse) {
            existing.type = params.type || existing.type;
            existing.typeCategory = getRequestTypeCategory(params.type || existing.type);
            existing.method = params.request?.method || existing.method;
            existing.url = params.request?.url || existing.url;
            existing.requestHeaders = params.request?.headers || existing.requestHeaders;
            existing.postData = params.request?.postData || existing.postData;
            existing.initiator = params.initiator || existing.initiator;
            schedulePersistState();
            return;
        }

        // Only track Fetch/XHR
        const reqType = String(params.type || "").toUpperCase();
        if (reqType !== "XHR" && reqType !== "FETCH") return;

        const entry = buildRequestEntry(tabId, data, params);
        pushRequest(data, entry);

        // Fetch full post data if hasPostData flag is set but postData is missing
        if (params.request?.hasPostData && !params.request?.postData) {
            fetchRequestPostData(tabId, params.requestId).then((postData) => {
                if (postData) {
                    entry.postData = postData;
                    schedulePersistState();
                }
            }).catch(() => {});
        }
        return;
    }

    if (method === "Network.requestWillBeSentExtraInfo") {
        const req = data.byId.get(params.requestId);
        if (req) {
            req.requestExtraHeaders = params.headers || {};
            req.requestAssociatedCookies = params.associatedCookies || [];
            req.connectTiming = params.connectTiming || null;
            schedulePersistState();
        }
        return;
    }

    if (method === "Network.responseReceived") {
        const req = data.byId.get(params.requestId);
        if (req) {
            req.status = params.response.status;
            req.statusText = params.response.statusText;
            req.mimeType = params.response.mimeType;
            req.protocol = params.response.protocol;
            req.responseHeaders = params.response.headers;
            req.remoteIPAddress = params.response.remoteIPAddress;
            req.remotePort = params.response.remotePort;
            req.fromDiskCache = Boolean(params.response.fromDiskCache);
            req.fromServiceWorker = Boolean(params.response.fromServiceWorker);
            req.fromPrefetchCache = Boolean(params.response.fromPrefetchCache);
            req.encodedDataLength = params.response.encodedDataLength;
            req.responseTiming = params.response.timing || null;
            schedulePersistState();
        }
        return;
    }

    if (method === "Network.responseReceivedExtraInfo") {
        const req = data.byId.get(params.requestId);
        if (req) {
            req.responseExtraStatusCode = params.statusCode;
            req.responseExtraHeaders = params.headers || {};
            req.responseBlockedCookies = params.blockedCookies || [];
            req.resourceIPAddressSpace = params.resourceIPAddressSpace || null;
            schedulePersistState();
        }
        return;
    }

    if (method === "Network.loadingFinished") {
        const req = data.byId.get(params.requestId);
        if (!req) return;

        req.finished = true;
        req.failed = false;
        req.encodedDataLength = params.encodedDataLength;
        req.endTime = Date.now();

        fillResponseBody(tabId, req, params.requestId).catch(() => {});
        void persistStateNow();
        return;
    }

    if (method === "Network.loadingFailed") {
        const req = data.byId.get(params.requestId);
        if (!req) return;

        req.finished = true;
        req.failed = true;
        req.errorText = params.errorText;
        req.canceled = Boolean(params.canceled);
        req.blockedReason = params.blockedReason || null;
        req.corsErrorStatus = params.corsErrorStatus || null;
        req.endTime = Date.now();
        void persistStateNow();
    }

    // WebSocket events
    if (method === "Network.webSocketCreated") {
        const entry = {
            id: params.requestId,
            tabId,
            sessionId: data.sessionId,
            rootTabId: getSession(data.sessionId)?.rootTabId ?? tabId,
            openerTabId: data.openerTabId,
            isPopup: (getSession(data.sessionId)?.rootTabId ?? tabId) !== tabId,
            time: Date.now(),
            type: "WebSocket",
            typeCategory: "websocket",
            method: "WS",
            url: params.url,
            initiator: params.initiator,
            finished: false,
            failed: false,
            pageId: data.pageId || 1,
            pageUrl: data.pageUrl || "",
            wsFrames: []
        };
        pushRequest(data, entry);
        return;
    }

    if (method === "Network.webSocketFrameReceived" || method === "Network.webSocketFrameSent") {
        const req = data.byId.get(params.requestId);
        if (req && req.wsFrames) {
            const direction = method === "Network.webSocketFrameSent" ? "sent" : "received";
            req.wsFrames.push({
                direction,
                opcode: params.response?.opcode,
                data: trimText(params.response?.payloadData, 10000),
                time: Date.now()
            });
            if (req.wsFrames.length > 200) {
                req.wsFrames = req.wsFrames.slice(-100);
            }
            schedulePersistState();
        }
        return;
    }

    if (method === "Network.webSocketClosed") {
        const req = data.byId.get(params.requestId);
        if (req) {
            req.finished = true;
            req.endTime = Date.now();
        }
        void persistStateNow();
        return;
    }

    if (method === "Network.webSocketFrameError") {
        const req = data.byId.get(params.requestId);
        if (req) {
            req.failed = true;
            req.errorText = params.errorMessage;
        }
        schedulePersistState();
    }

    // EventSource
    if (method === "Network.eventSourceMessageReceived") {
        const req = data.byId.get(params.requestId);
        if (req) {
            if (!req.eventSourceMessages) req.eventSourceMessages = [];
            req.eventSourceMessages.push({
                eventName: params.eventName,
                eventId: params.eventId,
                data: trimText(params.data, 5000),
                time: Date.now()
            });
            if (req.eventSourceMessages.length > 200) {
                req.eventSourceMessages = req.eventSourceMessages.slice(-100);
            }
            schedulePersistState();
        }
    }
});

chrome.debugger.onDetach.addListener((source) => {
    if (typeof source.tabId !== "number") return;

    const data = tabData.get(source.tabId);
    if (data) {
        data.attached = false;
        data.attachPromise = null;
    }
});

// ── Message handler ────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === "startCapture") {
        ensureStateReady()
            .then(() => trackAndAttachTab(msg.tabId))
            .then(() => sendResponse(true))
            .catch((error) => {
                console.error("[Logger] Attach failed:", error);
                sendResponse(false);
            });
        return true;
    }

    if (msg.action === "getLogs") {
        ensureStateReady()
            .then(() => sendResponse(buildLogsResponse(msg.tabId, msg.filters || {})))
            .catch((error) => {
                console.error("[Logger] getLogs failed:", error);
                sendResponse(buildLogsResponse(msg.tabId));
            });
        return true;
    }

    if (msg.action === "clearLogs") {
        ensureStateReady()
            .then(() => {
                clearSessionLogs(msg.tabId);
                return persistStateNow();
            })
            .then(() => sendResponse(true))
            .catch((error) => {
                console.error("[Logger] clearLogs failed:", error);
                sendResponse(false);
            });
        return true;
    }

    if (msg.action === "capturePopup") {
        ensureStateReady()
            .then(() => capturePopupContent(msg.tabId))
            .then((result) => sendResponse(result))
            .catch((error) => {
                console.error("[Logger] capturePopup failed:", error);
                sendResponse(null);
            });
        return true;
    }

    if (msg.action === "savePopupToTab") {
        ensureStateReady()
            .then(() => savePopupToNewTab(msg.tabId))
            .then((result) => sendResponse(result))
            .catch((error) => {
                console.error("[Logger] savePopupToTab failed:", error);
                sendResponse({ success: false, reason: error.message });
            });
        return true;
    }

    if (msg.action === "openUrlInNewTab") {
        chrome.tabs.create({ url: msg.url, active: true })
            .then((tab) => sendResponse({ success: true, tabId: tab.id }))
            .catch((err) => sendResponse({ success: false, reason: err.message }));
        return true;
    }

    return false;
});

// ── Tab lifecycle listeners ────────────────────────────────────────

chrome.tabs.onCreated.addListener((tab) => {
    void ensureStateReady().then(async () => {
        if (typeof tab.id !== "number") return;

        const openerTabId = typeof tab.openerTabId === "number" ? tab.openerTabId : null;
        const openerSessionId = openerTabId !== null ? getTrackedSessionId(openerTabId) : null;
        if (!openerSessionId) return;

        moveTabToSession(tab.id, openerSessionId, openerTabId);
        if (tab.url) {
            handleNavigation(tab.id, tab.url);
        }

        try {
            await attachDebugger(tab.id);
            console.log(`[Logger] Tracking popup tab ${tab.id} from opener tab ${openerTabId}`);

            // Auto-capture popup/blank content after a short delay
            setTimeout(() => {
                capturePopupContent(tab.id).catch(() => {});
            }, 1500);
        } catch {
            // Debugger attach may fail for some tabs
        }
    });
});

chrome.tabs.onRemoved.addListener((tabId) => {
    void ensureStateReady().then(() => {
        const data = tabData.get(tabId);
        if (!data) return;

        chrome.debugger.detach({ tabId }).catch(() => {});
        archiveClosedTab(tabId, data);
        removeTabFromSession(tabId);
        tabData.delete(tabId);
        void persistStateNow();
    });
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
    await ensureStateReady();

    const data = tabData.get(tabId);
    if (!data?.sessionId) return;

    if (changeInfo.url) {
        handleNavigation(tabId, changeInfo.url);

        // Re-capture popup content on navigation
        if (data.openerTabId !== null) {
            setTimeout(() => {
                capturePopupContent(tabId).catch(() => {});
            }, 2000);
        }
    }

    if (changeInfo.status === "complete" && data.attached === false) {
        try {
            await attachDebugger(tabId);
            console.log(`[Logger] Re-attached debugger after navigation tab ${tabId}`);
        } catch (err) {
            console.warn("[Logger] Failed to re-attach after navigation:", err);
        }
    }
});

// ── WebNavigation listeners ────────────────────────────────────────

if (chrome.webNavigation) {
    chrome.webNavigation.onCreatedNavigationTarget.addListener((details) => {
        void ensureStateReady().then(() => {
            if (typeof details.tabId !== "number") return;

            const openerSessionId = getTrackedSessionId(details.sourceTabId);
            if (!openerSessionId) return;

            moveTabToSession(details.tabId, openerSessionId, details.sourceTabId);
            handleNavigation(details.tabId, details.url);

            attachDebugger(details.tabId).then(() => {
                // Capture popup content after attach
                setTimeout(() => {
                    capturePopupContent(details.tabId).catch(() => {});
                }, 1500);
            }).catch(() => {});

            console.log(`[Logger] Navigation target tracked tab ${details.tabId} from source tab ${details.sourceTabId}`);
        });
    });

    chrome.webNavigation.onCommitted.addListener((details) => {
        void ensureStateReady().then(() => {
            if (details.frameId !== 0) return;
            handleNavigation(details.tabId, details.url);
        });
    });

    chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
        void ensureStateReady().then(() => {
            if (details.frameId !== 0) return;
            handleNavigation(details.tabId, details.url);
        });
    });
}

chrome.runtime.onSuspend?.addListener(() => {
    void persistStateNow();
});
