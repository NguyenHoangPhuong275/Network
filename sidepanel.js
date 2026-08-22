let currentTabId = null;
let currentPageId = null;
let pageHistory = [];
let activeFilter = "all";
let searchQuery = "";
let popupExpanded = true;

async function getCurrentTabId() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab?.id;
}

function truncate(text, max) {
    if (typeof text !== "string") return "";
    return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

function readStatus(req) {
    return typeof req.status === "number" ? req.status : null;
}

function getStatusClass(req) {
    if (req.failed) return "status-err";
    const s = readStatus(req);
    if (s === null) return "status-pending";
    if (s >= 200 && s < 300) return "status-ok";
    if (s >= 300 && s < 400) return "status-redirect";
    return "status-err";
}

function compactPreview(text, max) {
    return truncate(String(text || "").replace(/\s+/g, " ").trim(), max);
}

function readTabState(req, latestPageByTab) {
    if (!req || !latestPageByTab) return null;
    return latestPageByTab[req.tabId] || null;
}

function readLatestPageIdForTab(req, latestPageByTab) {
    const tabState = readTabState(req, latestPageByTab);
    return typeof tabState?.pageId === "number" ? tabState.pageId : null;
}

function isFromPreviousPage(req, latestPageByTab) {
    const latestPageId = readLatestPageIdForTab(req, latestPageByTab);
    return Boolean(req?.pageId && latestPageId && req.pageId < latestPageId);
}

function matchesFilter(req) {
    const type = String(req.type || "").toUpperCase();

    switch (activeFilter) {
        case "fetch":
            return type === "FETCH";
        case "xhr":
            return type === "XHR";
        case "has-payload":
            return Boolean(req.postData);
        case "has-response":
            return Boolean(req.responseBody);
        case "error":
            return req.failed || (readStatus(req) !== null && readStatus(req) >= 400);
        default:
            return true;
    }
}

function matchesSearch(req) {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    const fields = [
        req.url,
        req.method,
        String(req.status || ""),
        req.type,
        req.postData,
        req.responseBody,
        req.errorText
    ];
    return fields.some((f) => typeof f === "string" && f.toLowerCase().includes(q));
}

function getMethodClass(method) {
    const m = String(method || "").toUpperCase();
    if (m === "POST") return "method post";
    if (m === "PUT") return "method put";
    if (m === "DELETE") return "method delete";
    if (m === "PATCH") return "method patch";
    return "method";
}

// ── Copy to clipboard ──────────────────────────────────────────────

function copyText(text) {
    navigator.clipboard.writeText(text).catch(() => {
        const ta = document.createElement("textarea");
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
    });
}

// ── Headers table ──────────────────────────────────────────────────

function renderHeaders(headers) {
    if (!headers || typeof headers !== "object") return "<em style='color:#4b5563'>None</em>";
    const entries = Object.entries(headers);
    if (entries.length === 0) return "<em style='color:#4b5563'>None</em>";

    let html = '<table class="headers-table">';
    for (const [key, val] of entries) {
        html += `<tr><td>${escapeHtml(key)}</td><td>${escapeHtml(String(val))}</td></tr>`;
    }
    html += "</table>";
    return html;
}

function escapeHtml(str) {
    const d = document.createElement("div");
    d.textContent = str;
    return d.innerHTML;
}

// ── Format body (try JSON pretty) ──────────────────────────────────

function formatBody(text) {
    if (!text) return "";
    try {
        const parsed = JSON.parse(text);
        return JSON.stringify(parsed, null, 2);
    } catch {
        return text;
    }
}

// ── Modal ──────────────────────────────────────────────────────────

function showModal(req, latestPageByTab) {
    const modal = document.getElementById("modal");
    const body = document.getElementById("modalBody");
    const tabState = readTabState(req, latestPageByTab);

    const statusText = req.failed
        ? `FAILED (${req.errorText || "unknown"})`
        : (readStatus(req) ?? "Pending");

    const time = req.time ? new Date(req.time).toLocaleTimeString() : "-";

    let html = "";

    // General info
    html += `<div class="detail-section">
        <h3>General</h3>
        <div class="detail-kv">
            <span class="key">URL</span><span class="val">${escapeHtml(req.url || "-")}</span>
            <span class="key">Method</span><span class="val">${escapeHtml(req.method || "-")}</span>
            <span class="key">Type</span><span class="val">${escapeHtml(req.type || "-")}</span>
            <span class="key">Status</span><span class="val ${getStatusClass(req)}">${escapeHtml(String(statusText))}</span>
            <span class="key">Tab</span><span class="val">#${req.tabId || "-"}${req.isPopup ? " (popup)" : ""}${tabState?.closed ? " (closed)" : ""}</span>
            <span class="key">Page</span><span class="val">#${req.pageId || 1}${req.pageUrl ? ` — ${escapeHtml(truncate(req.pageUrl, 80))}` : ""}</span>
            <span class="key">Time</span><span class="val">${escapeHtml(time)}</span>
            <span class="key">Protocol</span><span class="val">${escapeHtml(req.protocol || "-")}</span>
            <span class="key">Remote</span><span class="val">${escapeHtml(req.remoteIPAddress || "-")}:${req.remotePort || "-"}</span>
        </div>
    </div>`;

    // Tab navigation with panels
    html += `<div class="tab-bar">
        <button class="tab-btn active" data-tab="reqHeaders">Request Headers</button>
        <button class="tab-btn" data-tab="resHeaders">Response Headers</button>
        <button class="tab-btn" data-tab="payload">Payload</button>
        <button class="tab-btn" data-tab="response">Response</button>
        ${req.initiator ? '<button class="tab-btn" data-tab="initiator">Initiator</button>' : ''}
    </div>`;

    // Request Headers panel
    const reqHeaders = { ...(req.requestHeaders || {}), ...(req.requestExtraHeaders || {}) };
    html += `<div class="tab-panel active" id="tab-reqHeaders">
        <div class="detail-section">${renderHeaders(reqHeaders)}</div>
    </div>`;

    // Response Headers panel
    const resHeaders = { ...(req.responseHeaders || {}), ...(req.responseExtraHeaders || {}) };
    html += `<div class="tab-panel" id="tab-resHeaders">
        <div class="detail-section">${renderHeaders(resHeaders)}</div>
    </div>`;

    // Payload panel
    html += `<div class="tab-panel" id="tab-payload">
        <div class="detail-section">`;
    if (req.postData) {
        const formatted = formatBody(req.postData);
        html += `<button class="copy-btn" onclick="copyText(\`${escapeHtml(req.postData).replace(/`/g, '\\`')}\`)">📋 Copy</button>`;
        html += `<div class="code-block">${escapeHtml(formatted)}</div>`;
    } else {
        html += `<em style="color:#4b5563">No payload</em>`;
    }
    html += `</div></div>`;

    // Response panel
    html += `<div class="tab-panel" id="tab-response">
        <div class="detail-section">`;
    if (req.responseBody) {
        const formatted = formatBody(req.responseBody);
        html += `<button class="copy-btn" onclick="copyText(document.getElementById('responseBodyText').textContent)">📋 Copy</button>`;
        html += `<div class="code-block" id="responseBodyText">${escapeHtml(formatted)}</div>`;
    } else if (req.responseBodySkipped) {
        html += `<em style="color:#4b5563">Skipped: ${escapeHtml(req.responseBodySkipped)}</em>`;
    } else if (req.responseBodyError) {
        html += `<em style="color:#f87171">Error: ${escapeHtml(req.responseBodyError)}</em>`;
    } else {
        html += `<em style="color:#4b5563">${req.finished ? "No body" : "Loading..."}</em>`;
    }
    html += `</div></div>`;

    // Initiator panel
    if (req.initiator) {
        html += `<div class="tab-panel" id="tab-initiator">
            <div class="detail-section">
                <div class="code-block">${escapeHtml(JSON.stringify(req.initiator, null, 2))}</div>
            </div>
        </div>`;
    }

    body.innerHTML = html;
    modal.classList.add("visible");

    // Tab switching
    body.querySelectorAll(".tab-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            body.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
            body.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
            btn.classList.add("active");
            const panel = document.getElementById(`tab-${btn.dataset.tab}`);
            if (panel) panel.classList.add("active");
        });
    });

    document.getElementById("modalTitle").textContent =
        `${req.method || "?"} ${truncate(req.url || "", 60)}`;
}

// ── Render request item ────────────────────────────────────────────

function renderRequestItem(req, latestPageByTab, rootTabId) {
    const div = document.createElement("div");
    const fromPrev = isFromPreviousPage(req, latestPageByTab);
    const tabState = readTabState(req, latestPageByTab);
    div.className = `item${fromPrev ? " previous-page" : ""}`;

    // Title row
    const titleRow = document.createElement("div");
    titleRow.className = "req-title";

    const methodEl = document.createElement("span");
    methodEl.className = getMethodClass(req.method);
    methodEl.textContent = req.method || "?";
    titleRow.appendChild(methodEl);

    // Type tag
    const typeTag = document.createElement("span");
    typeTag.className = "tag tag-type";
    typeTag.textContent = req.type || "?";
    titleRow.appendChild(typeTag);

    // Status
    const statusEl = document.createElement("span");
    statusEl.className = getStatusClass(req);
    if (req.failed) {
        statusEl.textContent = `✗ ${req.errorText || "Failed"}`;
    } else {
        const s = readStatus(req);
        statusEl.textContent = s !== null ? String(s) : "⏳";
    }
    titleRow.appendChild(statusEl);

    // Popup tag
    if (typeof req.tabId === "number" && req.tabId !== rootTabId) {
        const tag = document.createElement("span");
        tag.className = "tag tag-popup";
        tag.textContent = `Tab#${req.tabId}`;
        titleRow.appendChild(tag);
    }

    if (tabState?.closed) {
        const tag = document.createElement("span");
        tag.className = "tag tag-closed";
        tag.textContent = "closed";
        titleRow.appendChild(tag);
    }

    if (fromPrev) {
        const tag = document.createElement("span");
        tag.className = "tag tag-page";
        tag.textContent = `Page#${req.pageId}`;
        tag.title = req.pageUrl || "";
        titleRow.appendChild(tag);
    }

    div.appendChild(titleRow);

    // URL
    const urlDiv = document.createElement("div");
    urlDiv.className = "req-url";
    urlDiv.textContent = truncate(req.url || "", 120);
    div.appendChild(urlDiv);

    // Meta
    const meta = document.createElement("div");
    meta.className = "req-meta";
    const at = req.time ? new Date(req.time).toLocaleTimeString() : "-";
    meta.textContent = at;
    div.appendChild(meta);

    // Payload hint
    if (req.postData) {
        const hint = document.createElement("div");
        hint.className = "payload-hint";
        hint.textContent = `📤 Payload: ${compactPreview(req.postData, 100)}`;
        div.appendChild(hint);
    }

    // Response preview
    if (req.responseBody) {
        const preview = document.createElement("div");
        preview.className = "response-preview";
        preview.textContent = `📥 ${compactPreview(req.responseBody, 120)}`;
        div.appendChild(preview);
    }

    div.onclick = () => showModal(req, latestPageByTab);

    return div;
}

// ── Render popup captures ──────────────────────────────────────────

function renderPopups(popupCaptures, tabs) {
    const section = document.getElementById("popupSection");
    const list = document.getElementById("popupList");
    const countEl = document.getElementById("popupCount");

    // Find popup tabs (tabs that are popups or have about:blank)
    const popupTabs = tabs.filter((t) =>
        t.isPopup ||
        (t.pageUrl && (t.pageUrl.startsWith("about:") || t.pageUrl === ""))
    );

    const allPopups = [...popupCaptures];

    // Add popup tabs that don't have captures yet
    for (const pt of popupTabs) {
        if (!allPopups.find((p) => p.tabId === pt.tabId)) {
            allPopups.push({
                tabId: pt.tabId,
                url: pt.pageUrl || "about:blank",
                title: "",
                closed: pt.closed
            });
        }
    }

    if (allPopups.length === 0) {
        section.style.display = "none";
        return;
    }

    section.style.display = "block";
    countEl.textContent = `(${allPopups.length})`;
    list.innerHTML = "";

    if (!popupExpanded) {
        list.style.display = "none";
        return;
    }
    list.style.display = "block";

    for (const popup of allPopups) {
        const item = document.createElement("div");
        item.className = "popup-item";

        const urlSpan = document.createElement("span");
        urlSpan.className = "popup-url";
        urlSpan.textContent = truncate(popup.url || popup.title || "about:blank", 60);
        if (popup.closed) {
            const closedTag = document.createElement("span");
            closedTag.className = "closed-tag";
            closedTag.textContent = "[CLOSED]";
            urlSpan.appendChild(closedTag);
        }
        item.appendChild(urlSpan);

        // Save to new tab button
        const saveBtn = document.createElement("button");
        saveBtn.textContent = "🔗 Open Tab";
        saveBtn.onclick = async (e) => {
            e.stopPropagation();
            saveBtn.textContent = "⏳...";
            saveBtn.disabled = true;

            try {
                // Try to save popup content first
                const result = await chrome.runtime.sendMessage({
                    action: "savePopupToTab",
                    tabId: popup.tabId
                });

                if (result?.success) {
                    saveBtn.textContent = "✓ Opened";
                    return;
                }

                // Fallback: open URL directly
                if (popup.url && !popup.url.startsWith("about:")) {
                    await chrome.runtime.sendMessage({
                        action: "openUrlInNewTab",
                        url: popup.url
                    });
                    saveBtn.textContent = "✓ Opened";
                } else {
                    saveBtn.textContent = "✗ No content";
                }
            } catch {
                saveBtn.textContent = "✗ Error";
            }

            setTimeout(() => {
                saveBtn.textContent = "🔗 Open Tab";
                saveBtn.disabled = false;
            }, 2000);
        };
        item.appendChild(saveBtn);

        list.appendChild(item);
    }
}

// ── Load logs ──────────────────────────────────────────────────────

async function startCapture() {
    currentTabId = await getCurrentTabId();
    if (!currentTabId) return;
    await chrome.runtime.sendMessage({ action: "startCapture", tabId: currentTabId });
}

async function loadLogs() {
    const tabId = await getCurrentTabId();

    if (tabId && tabId !== currentTabId) {
        currentTabId = tabId;
        await chrome.runtime.sendMessage({ action: "startCapture", tabId: currentTabId });
    }
    if (!currentTabId) return;

    const logsResponse = await chrome.runtime.sendMessage({ action: "getLogs", tabId: currentTabId });
    const logs = Array.isArray(logsResponse?.requests) ? logsResponse.requests :
        Array.isArray(logsResponse) ? logsResponse : [];
    const latestPageByTab = logsResponse?.latestPageByTab || {};
    const tabs = Array.isArray(logsResponse?.tabs) ? logsResponse.tabs : [];
    const rootTabId = typeof logsResponse?.rootTabId === "number" ? logsResponse.rootTabId : currentTabId;
    const popupCapturesList = Array.isArray(logsResponse?.popupCaptures) ? logsResponse.popupCaptures : [];

    currentPageId = logsResponse?.pageId || null;
    pageHistory = logsResponse?.pageHistory || [];

    // Filter: only Fetch/XHR
    const fetchXhr = logs.filter((req) => {
        const t = String(req.type || "").toUpperCase();
        return t === "XHR" || t === "FETCH";
    });

    // Apply user filters
    const filtered = fetchXhr
        .filter((req) => matchesFilter(req))
        .filter((req) => matchesSearch(req))
        .sort((a, b) => (b.time || 0) - (a.time || 0));

    // Count text
    const currentPageCount = filtered.filter((req) => !isFromPreviousPage(req, latestPageByTab)).length;
    const previousPagesCount = filtered.length - currentPageCount;
    let countText = `${filtered.length} requests`;
    if (fetchXhr.length !== filtered.length) {
        countText += ` (${fetchXhr.length} total)`;
    }
    if (tabs.length > 1) {
        countText += ` · ${tabs.length} tabs`;
    }
    if (previousPagesCount > 0) {
        countText += ` · ${previousPagesCount} prev page`;
    }
    document.getElementById("count").textContent = countText;

    // Render popups
    renderPopups(popupCapturesList, tabs);

    // Render requests
    const list = document.getElementById("list");

    if (filtered.length === 0) {
        list.innerHTML = `<div class="empty-state">
            <div class="icon">📡</div>
            <div>No matching requests</div>
        </div>`;
        return;
    }

    list.innerHTML = "";
    for (const req of filtered) {
        list.appendChild(renderRequestItem(req, latestPageByTab, rootTabId));
    }
}

// ── Event handlers ─────────────────────────────────────────────────

// Export
document.getElementById("export").onclick = async () => {
    if (!currentTabId) return;

    const logsResponse = await chrome.runtime.sendMessage({ action: "getLogs", tabId: currentTabId });
    const logs = Array.isArray(logsResponse?.requests) ? logsResponse.requests :
        Array.isArray(logsResponse) ? logsResponse : [];

    const tracked = logs.filter((req) => {
        const t = String(req.type || "").toUpperCase();
        return t === "XHR" || t === "FETCH";
    });

    const exportData = {
        exportedAt: new Date().toISOString(),
        sessionId: logsResponse?.sessionId || null,
        rootTabId: logsResponse?.rootTabId || null,
        totalRequests: tracked.length,
        tabs: logsResponse?.tabs || [],
        latestPageByTab: logsResponse?.latestPageByTab || {},
        pageHistory: logsResponse?.pageHistory || [],
        popupCaptures: logsResponse?.popupCaptures || [],
        requests: tracked
    };

    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `network-log-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
};

// Clear
document.getElementById("clear").onclick = async () => {
    if (!currentTabId) return;
    await chrome.runtime.sendMessage({ action: "clearLogs", tabId: currentTabId });
    loadLogs();
};

// Refresh
document.getElementById("refresh").onclick = loadLogs;

// Search
let searchTimer = null;
document.getElementById("search").addEventListener("input", (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
        searchQuery = e.target.value.trim();
        loadLogs();
    }, 250);
});

// Filter buttons
document.querySelectorAll(".filter-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
        document.querySelectorAll(".filter-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        activeFilter = btn.dataset.filter;
        loadLogs();
    });
});

// Popup toggle
document.getElementById("popupToggle").addEventListener("click", () => {
    popupExpanded = !popupExpanded;
    document.getElementById("popupArrow").textContent = popupExpanded ? "▼" : "▶";
    loadLogs();
});

// Modal close
document.getElementById("modalClose").addEventListener("click", () => {
    document.getElementById("modal").classList.remove("visible");
});
document.getElementById("modal").addEventListener("click", (e) => {
    if (e.target === document.getElementById("modal")) {
        document.getElementById("modal").classList.remove("visible");
    }
});

// Keyboard shortcuts
document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
        document.getElementById("modal").classList.remove("visible");
    }
});

// ── Init ───────────────────────────────────────────────────────────

startCapture().then(() => loadLogs());
setInterval(loadLogs, 1500);
