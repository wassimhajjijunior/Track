// =============================================================================
// server.js — Local History Tracker Server
// Receives browsing entries from the Chrome extension and writes to JSON file
// Run: node server.js
// =============================================================================

const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = 3847;
const JSON_FILE = path.join(__dirname, "browsing_history.json");

// ╔═══════════════════════════════════════════════════════════════════════════════╗
// ║  FILE I/O                                                                     ║
// ╚═══════════════════════════════════════════════════════════════════════════════╝

function readHistory() {
  try {
    if (fs.existsSync(JSON_FILE)) {
      const raw = fs.readFileSync(JSON_FILE, "utf8");
      const data = JSON.parse(raw);
      if (!data.engagements) data.engagements = [];
      return data;
    }
  } catch (err) {
    console.error("[Server] Error reading JSON file:", err.message);
  }
  return { entries: [], engagements: [], lastUpdated: null, totalTracked: 0 };
}

function writeHistory(data) {
  data.lastUpdated = new Date().toISOString();
  fs.writeFileSync(JSON_FILE, JSON.stringify(data, null, 2), "utf8");
}

function addEntry(entry) {
  const data = readHistory();

  const existingIndex = data.entries.findIndex((e) => e.url === entry.url);
  if (existingIndex !== -1) {
    data.entries[existingIndex] = {
      ...data.entries[existingIndex],
      ...entry,
      visitCount: (data.entries[existingIndex].visitCount || 1) + 1,
      lastVisited: entry.visitedAt,
      firstVisited:
        data.entries[existingIndex].firstVisited ||
        data.entries[existingIndex].visitedAt,
    };
  } else {
    entry.visitCount = 1;
    entry.firstVisited = entry.visitedAt;
    entry.lastVisited = entry.visitedAt;
    data.entries.unshift(entry);
  }

  data.totalTracked = data.entries.length;
  writeHistory(data);

  return data.entries.length;
}

// ╔═══════════════════════════════════════════════════════════════════════════════╗
// ║  HTTP SERVER                                                                  ║
// ╚═══════════════════════════════════════════════════════════════════════════════╝

const server = http.createServer((req, res) => {
  // CORS headers — extension runs on chrome-extension:// origin
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  // POST /track — receive a new entry
  if (req.method === "POST" && req.url === "/track") {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      try {
        const entry = JSON.parse(body);
        const totalEntries = addEntry(entry);
        console.log(
          `[${new Date().toLocaleTimeString()}] Tracked: ${entry.domain}${entry.pathname} (${totalEntries} total)`
        );
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: true, totalEntries }));
      } catch (err) {
        console.error("[Server] Parse error:", err.message);
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  // POST /batch — receive multiple entries at once (for scan_history)
  if (req.method === "POST" && req.url === "/batch") {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      try {
        const { entries } = JSON.parse(body);
        let added = 0;
        for (const entry of entries) {
          addEntry(entry);
          added++;
        }
        const data = readHistory();
        console.log(
          `[${new Date().toLocaleTimeString()}] Batch: ${added} entries imported (${data.totalTracked} total)`
        );
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({ success: true, added, totalEntries: data.totalTracked })
        );
      } catch (err) {
        console.error("[Server] Batch error:", err.message);
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  // POST /engagement — receive an engagement event (like, save, share, etc.)
  if (req.method === "POST" && req.url === "/engagement") {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      try {
        const event = JSON.parse(body);
        const data = readHistory();
        data.engagements.unshift(event);
        writeHistory(data);
        console.log(
          `[${new Date().toLocaleTimeString()}] Engagement: ${event.platform} → ${event.action} (${data.engagements.length} total)`
        );
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: true, totalEngagements: data.engagements.length }));
      } catch (err) {
        console.error("[Server] Engagement error:", err.message);
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  // GET /history — return all stored entries
  if (req.method === "GET" && req.url === "/history") {
    const data = readHistory();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
    return;
  }

  // GET /status — health check
  if (req.method === "GET" && (req.url === "/" || req.url === "/status")) {
    const data = readHistory();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        status: "running",
        totalEntries: data.totalTracked,
        totalEngagements: data.engagements.length,
        file: JSON_FILE,
        lastUpdated: data.lastUpdated,
      })
    );
    return;
  }

  res.writeHead(404);
  res.end("Not found");
});

server.listen(PORT, () => {
  console.log(`\n╔══════════════════════════════════════════════════╗`);
  console.log(`║  History Tracker Server                          ║`);
  console.log(`╠══════════════════════════════════════════════════╣`);
  console.log(`║  Running on:  http://localhost:${PORT}             ║`);
  console.log(`║  JSON file:   browsing_history.json              ║`);
  console.log(`║  Press Ctrl+C to stop                            ║`);
  console.log(`╚══════════════════════════════════════════════════╝\n`);

  const data = readHistory();
  console.log(`[Server] Loaded ${data.totalTracked} existing entries\n`);
});
