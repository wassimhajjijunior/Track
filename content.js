// =============================================================================
// content.js — Content Script (injected into every page)
// =============================================================================
// Extracts page metadata and sends to background + local server.
// Tracks SPA navigations (pushState/replaceState/popstate) for sites like
// Facebook, YouTube, Gmail that change URLs without full page reloads.
// =============================================================================

(() => {
  "use strict";

  const MAX_TEXT_LENGTH = 2000;
  const SERVER_URL = "http://localhost:3847/track";
  const DEBOUNCE_MS = 1500;

  const ENGAGEMENT_SERVER_URL = "http://localhost:3847/engagement";

  let lastTrackedUrl = "";
  let debounceTimer = null;

  function isExtensionValid() {
    try {
      return chrome.runtime && chrome.runtime.id !== undefined;
    } catch (e) {
      return false;
    }
  }

  function getMetaContent(name) {
    const el =
      document.querySelector(`meta[name="${name}"]`) ||
      document.querySelector(`meta[property="${name}"]`);
    return el?.getAttribute("content") || "";
  }

  function extractBodyText() {
    const SKIP_TAGS = new Set([
      "SCRIPT", "STYLE", "NOSCRIPT", "SVG", "NAV", "FOOTER", "HEADER", "IFRAME",
    ]);

    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode(node) {
          if (SKIP_TAGS.has(node.parentElement?.tagName)) {
            return NodeFilter.FILTER_REJECT;
          }
          const text = node.textContent.trim();
          if (text.length < 3) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      }
    );

    const chunks = [];
    let totalLength = 0;

    while (walker.nextNode() && totalLength < MAX_TEXT_LENGTH) {
      const text = walker.currentNode.textContent.trim();
      chunks.push(text);
      totalLength += text.length;
    }

    return chunks.join(" ").slice(0, MAX_TEXT_LENGTH);
  }

  function extractHeadings() {
    const headings = [];
    document.querySelectorAll("h1, h2, h3").forEach((h) => {
      const text = h.textContent.trim();
      if (text.length > 0 && text.length < 200) {
        headings.push({ level: h.tagName, text });
      }
    });
    return headings.slice(0, 10);
  }

  function collectMetadata() {
    return {
      title: document.title || "",
      metaDescription: getMetaContent("description"),
      ogTitle: getMetaContent("og:title"),
      ogDescription: getMetaContent("og:description"),
      ogType: getMetaContent("og:type"),
      ogSiteName: getMetaContent("og:site_name"),
      keywords: getMetaContent("keywords"),
      author: getMetaContent("author"),
      canonical: document.querySelector('link[rel="canonical"]')?.href || "",
      language: document.documentElement.lang || "",
      headings: extractHeadings(),
      textSnippet: extractBodyText(),
      extractedAt: new Date().toISOString(),
    };
  }

  function trackCurrentPage() {
    const url = window.location.href;

    if (url === lastTrackedUrl) return;
    lastTrackedUrl = url;

    const metadata = collectMetadata();

    if (isExtensionValid()) {
      try {
        chrome.runtime.sendMessage(
          { type: "page_metadata", data: metadata },
          () => {
            if (chrome.runtime.lastError) {
              return;
            }
          }
        );
      } catch (e) {
        // Extension context invalidated
      }
    }

    const loc = window.location;
    const entry = {
      url: loc.href,
      domain: loc.hostname.replace(/^www\./, ""),
      pathname: loc.pathname,
      search: loc.search,
      title: metadata.title,
      metaDescription: metadata.metaDescription,
      ogTitle: metadata.ogTitle,
      ogDescription: metadata.ogDescription,
      keywords: metadata.keywords,
      author: metadata.author,
      language: metadata.language,
      visitedAt: new Date().toISOString(),
      source: "realtime",
    };

    fetch(SERVER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(entry),
    })
      .then((r) => r.json())
      .then((data) => console.log(`[History CS] Tracked: ${entry.domain}${entry.pathname} (${data.totalEntries} total)`))
      .catch(() => {});
  }

  function debouncedTrack() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(trackCurrentPage, DEBOUNCE_MS);
  }

  trackCurrentPage();

  const originalPushState = history.pushState;
  history.pushState = function (...args) {
    originalPushState.apply(this, args);
    debouncedTrack();
  };

  const originalReplaceState = history.replaceState;
  history.replaceState = function (...args) {
    originalReplaceState.apply(this, args);
    debouncedTrack();
  };

  window.addEventListener("popstate", debouncedTrack);

  let lastObservedUrl = window.location.href;
  const urlObserver = new MutationObserver(() => {
    if (window.location.href !== lastObservedUrl) {
      lastObservedUrl = window.location.href;
      debouncedTrack();
    }
  });
  urlObserver.observe(document, { subtree: true, childList: true });

  // ===========================================================================
  // ENGAGEMENT TRACKING — Detect likes, saves, shares, comments, follows
  // on Instagram, Facebook, YouTube, Twitter/X
  // ===========================================================================

  const PLATFORMS = {
    instagram: /instagram\.com/,
    facebook: /facebook\.com/,
    youtube: /youtube\.com/,
    twitter: /(twitter\.com|x\.com)/,
  };

  function detectPlatform() {
    const host = window.location.hostname;
    for (const [name, pattern] of Object.entries(PLATFORMS)) {
      if (pattern.test(host)) return name;
    }
    return null;
  }

  const ENGAGEMENT_SELECTORS = {
    instagram: {
      like:    { selector: 'svg[aria-label="Like"]',       action: "like",    activeLabel: "Unlike" },
      save:    { selector: 'svg[aria-label="Save"]',       action: "save",    activeLabel: "Remove" },
      comment: { selector: 'svg[aria-label="Comment"]',    action: "comment" },
      share:   { selector: 'svg[aria-label="Share Post"]', action: "share" },
      share2:  { selector: 'svg[aria-label="Share"]',      action: "share" },
    },
    facebook: {
      like:    { selector: '[role="toolbar"] [aria-label="Like"]', action: "like" },
      love:    { selector: '[aria-label="Love"]',          action: "love" },
      haha:    { selector: '[aria-label="Haha"]',          action: "haha" },
      comment: { selector: '[aria-label="Leave a comment"]', action: "comment" },
      share:   { selector: '[role="toolbar"] [aria-label="Share"]', action: "share" },
      share2:  { selector: '[aria-label="Send this to friends or post it on your timeline."]', action: "share" },
    },
    youtube: {
      like:      { selector: 'button[aria-label*="like this video"]',    action: "like" },
      like2:     { selector: '#segmented-like-button button',            action: "like" },
      dislike:   { selector: 'button[aria-label*="Dislike this video"]', action: "dislike" },
      dislike2:  { selector: '#segmented-dislike-button button',         action: "dislike" },
      subscribe: { selector: '#subscribe-button button',                action: "subscribe" },
      share:     { selector: 'button[aria-label="Share"]',              action: "share" },
      save:      { selector: 'button[aria-label="Save to playlist"]',   action: "save" },
    },
    twitter: {
      like:    { selector: '[data-testid="like"]',    action: "like" },
      unlike:  { selector: '[data-testid="unlike"]',  action: "unlike" },
      retweet: { selector: '[data-testid="retweet"]', action: "retweet" },
      reply:   { selector: '[data-testid="reply"]',   action: "reply" },
      share:   { selector: '[aria-label="Share post"]', action: "share" },
      bookmark:{ selector: '[data-testid="bookmark"]',  action: "save" },
      unbookmark:{ selector: '[data-testid="removeBookmark"]', action: "unsave" },
    },
  };

  // WeakSet prevents duplicate listeners on same DOM element
  const trackedElements = new WeakSet();

  function getPostContext(element) {
    const platform = detectPlatform();
    const context = { pageUrl: window.location.href, pageTitle: document.title };

    if (platform === "instagram") {
      const article = element.closest("article");
      if (article) {
        const timeLink = article.querySelector("a time")?.closest("a");
        if (timeLink) context.postUrl = timeLink.href;
        const header = article.querySelector("header");
        const userLink = header?.querySelector("a");
        if (userLink) {
          context.username = userLink.textContent.trim();
          context.profileUrl = userLink.href;
        }
      }
    } else if (platform === "facebook") {
      const postLink = element.closest("[role='article']")?.querySelector("a[href*='/posts/']");
      if (postLink) context.postUrl = postLink.href;
    } else if (platform === "youtube") {
      context.videoUrl = window.location.href;
      context.videoTitle = document.querySelector("#title h1 yt-formatted-string")?.textContent || document.title;
      const channelEl = document.querySelector("#channel-name a");
      if (channelEl) {
        context.channelName = channelEl.textContent.trim();
        context.channelUrl = channelEl.href;
      }
    } else if (platform === "twitter") {
      const tweetArticle = element.closest("article");
      if (tweetArticle) {
        const tweetLink = tweetArticle.querySelector("a[href*='/status/']");
        if (tweetLink) context.postUrl = tweetLink.href;
        const username = tweetArticle.querySelector('[data-testid="User-Name"] a');
        if (username) {
          context.username = username.textContent.trim();
          context.profileUrl = username.href;
        }
      }
    }

    return context;
  }

  function sendEngagementEvent(action, platform, element) {
    const context = getPostContext(element);

    const event = {
      type: "engagement",
      action,
      platform,
      timestamp: new Date().toISOString(),
      ...context,
    };

    console.log(`[Engagement] ${platform}: ${action}`, event);

    if (isExtensionValid()) {
      try {
        chrome.runtime.sendMessage(
          { type: "engagement_event", data: event },
          () => {
            if (chrome.runtime.lastError) {
              return;
            }
          }
        );
      } catch (e) {
        // Extension context invalidated
      }
    }

    fetch(ENGAGEMENT_SERVER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(event),
    })
      .then((r) => r.json())
      .then((data) => console.log(`[Engagement] Server sync OK (${data.totalEngagements} total)`))
      .catch(() => {});
  }

  function attachEngagementListeners() {
    const platform = detectPlatform();
    if (!platform) return;

    const selectors = ENGAGEMENT_SELECTORS[platform];
    if (!selectors) return;

    for (const [key, config] of Object.entries(selectors)) {
      const elements = document.querySelectorAll(config.selector);

      elements.forEach((el) => {
        const clickTarget =
          el.closest("button") ||
          el.closest('[role="button"]') ||
          el.closest("a") ||
          el.parentElement;

        if (!clickTarget || trackedElements.has(clickTarget)) return;
        trackedElements.add(clickTarget);

        clickTarget.addEventListener("click", () => {
          const currentLabel = el.getAttribute("aria-label");
          let action = config.action;

          if (config.activeLabel && currentLabel === config.activeLabel) {
            action = "un" + config.action;
          }

          sendEngagementEvent(action, platform, clickTarget);
        }, { capture: true });
      });
    }
  }

  // Follow/Subscribe buttons live outside the standard action bar
  function attachFollowListeners() {
    const platform = detectPlatform();
    if (!platform) return;

    let followSelectors = [];
    if (platform === "instagram") {
      followSelectors = ['button:not([data-engagement-tracked])'];
    } else if (platform === "twitter") {
      followSelectors = ['[data-testid$="-follow"]', '[role="button"][aria-label*="Follow"]'];
    } else if (platform === "youtube") {
      followSelectors = ['#subscribe-button button'];
    }

    for (const sel of followSelectors) {
      document.querySelectorAll(sel).forEach((btn) => {
        if (trackedElements.has(btn)) return;

        const text = btn.textContent.trim().toLowerCase();
        if (
          text === "follow" ||
          text === "subscribe" ||
          btn.getAttribute("aria-label")?.toLowerCase().includes("follow") ||
          btn.getAttribute("aria-label")?.toLowerCase().includes("subscribe")
        ) {
          trackedElements.add(btn);
          btn.setAttribute("data-engagement-tracked", "true");
          btn.addEventListener("click", () => {
            const isFollowing = text === "following" || text === "unfollow" || text === "subscribed";
            sendEngagementEvent(isFollowing ? "unfollow" : "follow", platform, btn);
          }, { capture: true });
        }
      });
    }
  }

  function initEngagementTracking() {
    const platform = detectPlatform();
    if (!platform) return;

    console.log(`[Engagement] Initializing tracking for ${platform}`);

    attachEngagementListeners();
    attachFollowListeners();

    let engagementScanTimer = null;
    const engagementObserver = new MutationObserver(() => {
      clearTimeout(engagementScanTimer);
      engagementScanTimer = setTimeout(() => {
        attachEngagementListeners();
        attachFollowListeners();
      }, 500);
    });

    engagementObserver.observe(document.body, {
      childList: true,
      subtree: true,
    });
  }

  if (detectPlatform()) {
    setTimeout(initEngagementTracking, 2000);
  }
})();
