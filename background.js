// =============================================================================
// background.js — Service Worker  (Manifest V3)
// =============================================================================

const CONFIG = {
  maxStoredEntries: 5000,
  analysisDebounceMs: 2000,
  localServerUrl: "http://localhost:3847",
  skipPatterns: [
    /^chrome:\/\//,
    /^chrome-extension:\/\//,
    /^about:/,
    /^edge:\/\//,
    /^brave:\/\//,
    /^file:\/\//,
    /^devtools:\/\//,
    /^view-source:/,
  ],
};

const pendingMetadata = new Map();
const tabDebounceTimers = new Map();
let stats = { tracked: 0 };

function shouldSkipUrl(url) {
  if (!url) return true;
  return CONFIG.skipPatterns.some((pattern) => pattern.test(url));
}

function parseUrl(urlString) {
  try {
    const url = new URL(urlString);
    return {
      full: urlString,
      origin: url.origin,
      hostname: url.hostname,
      pathname: url.pathname,
      search: url.search,
      domain: url.hostname.replace(/^www\./, ""),
    };
  } catch {
    return null;
  }
}

// ╔═══════════════════════════════════════════════════════════════════════════════╗
// ║  STORAGE                                                                     ║
// ╚═══════════════════════════════════════════════════════════════════════════════╝

async function getStoredHistory() {
  const result = await chrome.storage.local.get("trackedHistory");
  return result.trackedHistory || [];
}

async function saveEntry(entry) {
  const history = await getStoredHistory();

  const existingIndex = history.findIndex((e) => e.url === entry.url);
  if (existingIndex !== -1) {
    history[existingIndex] = {
      ...history[existingIndex],
      ...entry,
      visitCount: (history[existingIndex].visitCount || 1) + 1,
      lastVisited: entry.visitedAt,
      firstVisited: history[existingIndex].firstVisited || history[existingIndex].visitedAt,
    };
  } else {
    entry.visitCount = 1;
    entry.firstVisited = entry.visitedAt;
    entry.lastVisited = entry.visitedAt;
    history.unshift(entry);
  }

  if (history.length > CONFIG.maxStoredEntries) {
    history.length = CONFIG.maxStoredEntries;
  }

  await chrome.storage.local.set({ trackedHistory: history });
  stats.tracked++;
  return entry;
}

async function getStoredEngagements() {
  const result = await chrome.storage.local.get("trackedEngagements");
  return result.trackedEngagements || [];
}

async function saveEngagement(event) {
  const engagements = await getStoredEngagements();
  engagements.unshift(event);

  if (engagements.length > CONFIG.maxStoredEntries) {
    engagements.length = CONFIG.maxStoredEntries;
  }

  await chrome.storage.local.set({ trackedEngagements: engagements });
  return event;
}

// ╔═══════════════════════════════════════════════════════════════════════════════╗
// ║  LOCAL SERVER SYNC                                                            ║
// ╚═══════════════════════════════════════════════════════════════════════════════╝

function sendToLocalServer(entry) {
  fetch(`${CONFIG.localServerUrl}/track`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(entry),
  })
    .then((r) => r.json())
    .then((data) => console.log(`[History BG] Server sync OK: ${entry.domain} (${data.totalEntries} total)`))
    .catch((err) => console.warn(`[History BG] Server sync failed:`, err.message));
}

function sendBatchToLocalServer(entries) {
  fetch(`${CONFIG.localServerUrl}/batch`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ entries }),
  })
    .then((r) => r.json())
    .then((data) => console.log(`[History BG] Batch sync OK: ${data.added} entries`))
    .catch((err) => console.warn(`[History BG] Batch sync failed:`, err.message));
}

function sendEngagementToLocalServer(event) {
  fetch(`${CONFIG.localServerUrl}/engagement`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(event),
  })
    .then((r) => r.json())
    .then((data) => console.log(`[History BG] Engagement sync OK: ${event.action} on ${event.platform} (${data.totalEngagements} total)`))
    .catch((err) => console.warn(`[History BG] Engagement sync failed:`, err.message));
}

// ╔═══════════════════════════════════════════════════════════════════════════════╗
// ║  CORE: Process a visited URL                                                 ║
// ╚═══════════════════════════════════════════════════════════════════════════════╝

async function processVisit(url, tabId, source = "realtime") {
  if (shouldSkipUrl(url)) return;

  const urlInfo = parseUrl(url);
  if (!urlInfo) return;

  const metadata = pendingMetadata.get(tabId) || {};
  pendingMetadata.delete(tabId);

  const entry = {
    url: urlInfo.full,
    domain: urlInfo.domain,
    pathname: urlInfo.pathname,
    search: urlInfo.search,
    title: metadata.title || "",
    metaDescription: metadata.metaDescription || "",
    ogTitle: metadata.ogTitle || "",
    ogDescription: metadata.ogDescription || "",
    keywords: metadata.keywords || "",
    author: metadata.author || "",
    language: metadata.language || "",
    visitedAt: new Date().toISOString(),
    source: source,
  };

  await saveEntry(entry);
  sendToLocalServer(entry);

  console.log(
    `[History BG] Tracked: ${urlInfo.domain}${urlInfo.pathname} [${source}]`
  );
}

// ╔═══════════════════════════════════════════════════════════════════════════════╗
// ║  REAL-TIME TRACKING: webNavigation.onCompleted                              ║
// ╚═══════════════════════════════════════════════════════════════════════════════╝

chrome.webNavigation.onCompleted.addListener((details) => {
  if (details.frameId !== 0) return;

  const { tabId, url } = details;
  if (shouldSkipUrl(url)) return;

  clearTimeout(tabDebounceTimers.get(tabId));
  tabDebounceTimers.set(
    tabId,
    setTimeout(() => {
      tabDebounceTimers.delete(tabId);
      processVisit(url, tabId, "realtime");
    }, CONFIG.analysisDebounceMs)
  );
});

// ╔═══════════════════════════════════════════════════════════════════════════════╗
// ║  HISTORY API: Scan past browser history on demand                            ║
// ╚═══════════════════════════════════════════════════════════════════════════════╝

async function scanBrowserHistory(daysBack = 7, maxResults = 100) {
  const startTime = Date.now() - daysBack * 24 * 60 * 60 * 1000;

  return new Promise((resolve) => {
    chrome.history.search(
      { text: "", startTime, maxResults },
      async (historyItems) => {
        const existingHistory = await getStoredHistory();
        const existingUrls = new Set(existingHistory.map((e) => e.url));

        let newCount = 0;
        const newEntries = [];

        for (const item of historyItems) {
          if (shouldSkipUrl(item.url)) continue;
          if (existingUrls.has(item.url)) continue;

          const urlInfo = parseUrl(item.url);
          if (!urlInfo) continue;

          const entry = {
            url: urlInfo.full,
            domain: urlInfo.domain,
            pathname: urlInfo.pathname,
            search: urlInfo.search,
            title: item.title || "",
            metaDescription: "",
            visitedAt: new Date(item.lastVisitTime).toISOString(),
            source: "history_api",
            visitCount: item.visitCount || 1,
          };

          await saveEntry(entry);
          newEntries.push(entry);
          newCount++;
        }

        if (newEntries.length > 0) {
          sendBatchToLocalServer(newEntries);
        }

        console.log(
          `[History BG] History scan complete: ${newCount} new entries from ${historyItems.length} total`
        );
        resolve({ scanned: historyItems.length, newEntries: newCount });
      }
    );
  });
}

// ╔═══════════════════════════════════════════════════════════════════════════════╗
// ║  EXPORT: Download history as JSON                                            ║
// ╚═══════════════════════════════════════════════════════════════════════════════╝

async function exportHistoryAsJson() {
  const history = await getStoredHistory();

  const exportData = {
    exportedAt: new Date().toISOString(),
    totalEntries: history.length,
    stats: { ...stats },
    entries: history,
  };

  const jsonString = JSON.stringify(exportData, null, 2);
  const blob = new Blob([jsonString], { type: "application/json" });

  const reader = new FileReader();
  return new Promise((resolve) => {
    reader.onloadend = () => {
      const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
      const filename = `history_tracker/browsing_history_${timestamp}.json`;

      chrome.downloads.download(
        { url: reader.result, filename, saveAs: false },
        (downloadId) => {
          if (chrome.runtime.lastError) {
            console.error("[History BG] Export error:", chrome.runtime.lastError.message);
            resolve({ success: false, error: chrome.runtime.lastError.message });
          } else {
            console.log(`[History BG] Exported ${history.length} entries`);
            resolve({ success: true, downloadId, filename, entryCount: history.length });
          }
        }
      );
    };
    reader.readAsDataURL(blob);
  });
}

// ╔═══════════════════════════════════════════════════════════════════════════════╗
// ║  MESSAGE HANDLER                                                             ║
// ╚═══════════════════════════════════════════════════════════════════════════════╝

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "page_metadata") {
    const tabId = sender.tab?.id;
    if (tabId) {
      pendingMetadata.set(tabId, message.data);
      console.log(`[History BG] Metadata received for tab ${tabId}: "${message.data.title}"`);
    }
    sendResponse({ success: true });
    return false;
  }

  if (message.type === "engagement_event") {
    const event = message.data;
    console.log(`[History BG] Engagement: ${event.action} on ${event.platform}`);
    saveEngagement(event).then(() => {
      sendEngagementToLocalServer(event);
      sendResponse({ success: true });
    });
    return true;
  }

  if (message.type === "get_history") {
    getStoredHistory().then((history) => {
      sendResponse({ success: true, history, stats });
    });
    return true;
  }

  if (message.type === "export_json") {
    exportHistoryAsJson().then((result) => {
      sendResponse(result);
    });
    return true;
  }

  if (message.type === "scan_history") {
    const { daysBack = 7, maxResults = 100 } = message;
    scanBrowserHistory(daysBack, maxResults).then((result) => {
      sendResponse({ success: true, ...result });
    });
    return true;
  }

  if (message.type === "clear_history") {
    chrome.storage.local.remove(["trackedHistory", "trackedEngagements"], () => {
      stats = { tracked: 0 };
      sendResponse({ success: true });
    });
    return true;
  }

  if (message.type === "get_stats") {
    getStoredHistory().then(async (history) => {
      const domains = new Set(history.map((e) => e.domain));
      const engagements = await getStoredEngagements();
      sendResponse({
        totalEntries: history.length,
        uniqueDomains: domains.size,
        totalEngagements: engagements.length,
        ...stats,
      });
    });
    return true;
  }

  if (message.type === "get_engagements") {
    getStoredEngagements().then((engagements) => {
      sendResponse({ success: true, engagements });
    });
    return true;
  }
});

// ╔═══════════════════════════════════════════════════════════════════════════════╗
// ║  CLEANUP                                                                     ║
// ╚═══════════════════════════════════════════════════════════════════════════════╝

chrome.tabs.onRemoved.addListener((tabId) => {
  clearTimeout(tabDebounceTimers.get(tabId));
  tabDebounceTimers.delete(tabId);
  pendingMetadata.delete(tabId);
});

console.log("[History BG] Service worker loaded — tracking browsing history.");
