(() => {
  "use strict";

  const $id = (id) => document.getElementById(id);
  const statusBar = $id("status-bar");
  const historyList = $id("history-list");
  const engagementList = $id("engagement-list");
  const searchInput = $id("search-input");

  let allEntries = [];
  let allEngagements = [];
  let currentTab = "history";

  function setStatus(text, type = "") {
    statusBar.textContent = text;
    statusBar.className = "status-bar" + (type ? ` ${type}` : "");
  }

  function escapeHtml(str) {
    const div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }

  function timeAgo(isoString) {
    const diff = Date.now() - new Date(isoString).getTime();
    const minutes = Math.floor(diff / 60000);
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
  }

  function handleRuntimeError(fallbackMsg) {
    if (chrome.runtime.lastError) {
      const errMsg = chrome.runtime.lastError.message;
      if (errMsg.includes("Extension context invalidated")) {
        setStatus("Extension updated. Close and reopen popup.", "error");
        return true;
      }
      console.error("Runtime error:", errMsg);
      if (fallbackMsg) setStatus(fallbackMsg, "error");
      return true;
    }
    return false;
  }

  function renderEntry(entry) {
    const title = entry.title || entry.domain || "Untitled";
    const visitCount = entry.visitCount || 1;

    const descriptionHtml = entry.metaDescription
      ? `<div class="entry-description">${escapeHtml(entry.metaDescription)}</div>`
      : entry.ogDescription
        ? `<div class="entry-description">${escapeHtml(entry.ogDescription)}</div>`
        : "";

    return `
      <div class="entry" data-url="${escapeHtml(entry.url)}">
        <div class="entry-header">
          <span class="entry-title" title="${escapeHtml(title)}">${escapeHtml(title)}</span>
          <span class="entry-visit-count">${visitCount} visit${visitCount > 1 ? "s" : ""}</span>
        </div>
        <div class="entry-url">
          <span class="entry-domain">${escapeHtml(entry.domain)}</span>${escapeHtml(entry.pathname || "")}
        </div>
        ${descriptionHtml}
        <div class="entry-meta">
          <span>${timeAgo(entry.lastVisited || entry.visitedAt)} · ${entry.source}</span>
          <div class="entry-actions">
            <button class="btn-open" data-url="${escapeHtml(entry.url)}">Open</button>
          </div>
        </div>
      </div>
    `;
  }

  function renderEntries(entries) {
    if (entries.length === 0) {
      historyList.innerHTML = `
        <div class="empty-state">
          <p>No browsing history tracked yet.</p>
          <p>Browse some websites or click "Scan Past History" to import.</p>
        </div>
      `;
      return;
    }

    historyList.innerHTML = entries.map(renderEntry).join("");

    historyList.querySelectorAll(".btn-open").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        chrome.tabs.create({ url: e.target.dataset.url });
      });
    });
  }

  function filterEntries(query) {
    if (!query) return allEntries;
    const q = query.toLowerCase();
    return allEntries.filter((entry) => {
      const searchable = [
        entry.url,
        entry.title,
        entry.domain,
        entry.metaDescription,
        entry.ogDescription,
        entry.keywords,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return searchable.includes(q);
    });
  }

  function filterEngagements(query) {
    if (!query) return allEngagements;
    const q = query.toLowerCase();
    return allEngagements.filter((e) => {
      const searchable = [e.action, e.platform, e.pageUrl, e.username, e.channelName].filter(Boolean).join(" ").toLowerCase();
      return searchable.includes(q);
    });
  }

  const ACTION_ICONS = {
    like: "❤️",
    unlike: "💔",
    save: "🔖",
    unsave: "📑",
    comment: "💬",
    share: "📤",
    follow: "➕",
    unfollow: "➖",
    subscribe: "🔔",
    retweet: "🔁",
    reply: "↩️",
    love: "😍",
    haha: "😂",
    dislike: "👎",
  };

  function renderEngagement(engagement) {
    const icon = ACTION_ICONS[engagement.action] || "👆";
    const context = engagement.username || engagement.channelName || engagement.pageTitle || "";

    return `
      <div class="engagement-entry" data-action="${engagement.action}">
        <div class="engagement-icon">${icon}</div>
        <div class="engagement-content">
          <div>
            <span class="engagement-action">${engagement.action}</span>
            <span class="engagement-platform">on ${engagement.platform}</span>
          </div>
          ${context ? `<div class="engagement-context">${escapeHtml(context)}</div>` : ""}
        </div>
        <div class="engagement-time">${timeAgo(engagement.timestamp)}</div>
      </div>
    `;
  }

  function renderEngagements(engagements) {
    if (engagements.length === 0) {
      engagementList.innerHTML = `
        <div class="empty-state">
          <p>No engagement events tracked yet.</p>
          <p>Like, save, or share posts on Instagram, Facebook, YouTube, or Twitter/X to see them here.</p>
        </div>
      `;
      return;
    }

    engagementList.innerHTML = engagements.map(renderEngagement).join("");
  }

  function loadEngagements() {
    chrome.runtime.sendMessage({ type: "get_engagements" }, (response) => {
      if (handleRuntimeError("Failed to load engagements")) return;
      if (!response?.success) {
        setStatus("Failed to load engagements", "error");
        return;
      }

      allEngagements = response.engagements;
      if (currentTab === "engagements") {
        const filtered = filterEngagements(searchInput.value);
        renderEngagements(filtered);
        setStatus(`${filtered.length} engagements loaded`);
      }
    });
  }

  function switchTab(tab) {
    currentTab = tab;

    $id("tab-history").classList.toggle("active", tab === "history");
    $id("tab-engagements").classList.toggle("active", tab === "engagements");

    historyList.style.display = tab === "history" ? "block" : "none";
    engagementList.style.display = tab === "engagements" ? "block" : "none";

    if (tab === "history") {
      const filtered = filterEntries(searchInput.value);
      renderEntries(filtered);
      setStatus(`${filtered.length} of ${allEntries.length} entries shown`);
    } else {
      const filtered = filterEngagements(searchInput.value);
      renderEngagements(filtered);
      setStatus(`${filtered.length} of ${allEngagements.length} engagements shown`);
    }
  }

  function loadHistory() {
    chrome.runtime.sendMessage({ type: "get_history" }, (response) => {
      if (handleRuntimeError("Failed to load history")) return;
      if (!response?.success) {
        setStatus("Failed to load history", "error");
        return;
      }

      allEntries = response.history;
      const filtered = filterEntries(searchInput.value);
      renderEntries(filtered);

      chrome.runtime.sendMessage({ type: "get_stats" }, (statsResponse) => {
        if (handleRuntimeError()) return;
        if (statsResponse) {
          $id("stat-total").textContent = statsResponse.totalEntries || 0;
          $id("stat-domains").textContent = statsResponse.uniqueDomains || 0;
          $id("stat-engagements").textContent = statsResponse.totalEngagements || 0;
        }
      });

      loadEngagements();
      setStatus(`${allEntries.length} entries loaded`);
    });
  }

  searchInput.addEventListener("input", () => {
    if (currentTab === "history") {
      const filtered = filterEntries(searchInput.value);
      renderEntries(filtered);
      setStatus(`${filtered.length} of ${allEntries.length} entries shown`);
    } else {
      const filtered = filterEngagements(searchInput.value);
      renderEngagements(filtered);
      setStatus(`${filtered.length} of ${allEngagements.length} engagements shown`);
    }
  });

  $id("btn-export").addEventListener("click", () => {
    setStatus("Exporting JSON...", "active");
    chrome.runtime.sendMessage({ type: "export_json" }, (response) => {
      if (handleRuntimeError("Export failed")) return;
      if (response?.success) {
        setStatus(`Exported ${response.entryCount} entries`, "active");
      } else {
        setStatus(`Export failed: ${response?.error || "unknown"}`, "error");
      }
    });
  });

  $id("btn-scan").addEventListener("click", () => {
    const scanOptions = $id("scan-options");
    scanOptions.style.display = scanOptions.style.display === "none" ? "flex" : "none";
  });

  $id("btn-scan-cancel").addEventListener("click", () => {
    $id("scan-options").style.display = "none";
  });

  $id("btn-scan-go").addEventListener("click", () => {
    const daysBack = parseInt($id("scan-days").value, 10);
    const maxResults = parseInt($id("scan-max").value, 10);

    $id("btn-scan-go").disabled = true;
    setStatus(`Scanning last ${daysBack} days (max ${maxResults})...`, "active");

    chrome.runtime.sendMessage(
      { type: "scan_history", daysBack, maxResults },
      (response) => {
        $id("btn-scan-go").disabled = false;
        $id("scan-options").style.display = "none";

        if (handleRuntimeError("Scan failed")) return;
        if (response?.success) {
          setStatus(
            `Scan complete: ${response.newEntries} new from ${response.scanned} total`,
            "active"
          );
          loadHistory();
        } else {
          setStatus("Scan failed", "error");
        }
      }
    );
  });

  $id("btn-clear").addEventListener("click", () => {
    if (!confirm("Delete all tracked history data? This cannot be undone.")) return;
    chrome.runtime.sendMessage({ type: "clear_history" }, (response) => {
      if (handleRuntimeError()) return;
      if (response?.success) {
        setStatus("All data cleared");
        allEntries = [];
        allEngagements = [];
        loadHistory();
      }
    });
  });

  $id("tab-history").addEventListener("click", () => switchTab("history"));
  $id("tab-engagements").addEventListener("click", () => switchTab("engagements"));

  loadHistory();
})();
