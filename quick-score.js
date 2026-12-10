import {
  createQuickInnings, endInnings, getChaseProgress, getInningsSummary,
  getMatchResult, getDeliveryDisplayNotation, getOversNewestFirst, getScoreCelebrationEvents, groupOvers, recordDelivery, undoLastDelivery
} from "./js/quick-score-engine.js?v=gs-20261210-collaborative-scoring";

const STORAGE_KEY = "groundscore.quickMatch.v2";
const LEGACY_STORAGE_KEY = "groundscore.quickScore.v1";
const $ = id => document.getElementById(id);
let match = null, innings = null, pendingExtraKind = null, sharedLinkMode = false;
let syncChain = Promise.resolve(), pollTimer = null, lastRemoteUpdatedAt = null;
let pendingCloudSaves = 0, localEditRevision = 0, conflictedEditRevision = 0;

function makeUuid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map(value => value.toString(16).padStart(2, "0")).join("");
  return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20);
}

function normalizeInnings(value, players, overs, target = null) {
  if (!value) return null;
  return {
    ...value, version: 2,
    playersPerSide: Number(value.playersPerSide || players),
    totalOvers: Number(value.totalOvers || overs),
    target: value.target ?? target,
    balls: Array.isArray(value.balls) ? value.balls.map(ball => {
      if (ball?.isWicket === true && ball.kind === "wide") return { ...ball, notation: "WD+W" };
      if (ball?.isWicket === true && ball.kind === "no-ball") return { ...ball, notation: "NB+W" };
      return ball;
    }) : [],
    completed: Boolean(value.completed) &&
      !(value.completionReason === "all-out" &&
        (Array.isArray(value.balls) ? value.balls.filter(ball => ball.kind === "wicket" || ball.isWicket === true).length : 0) < Number(value.playersPerSide || players)),
    completionReason: value.completionReason === "all-out" &&
      (Array.isArray(value.balls) ? value.balls.filter(ball => ball.kind === "wicket" || ball.isWicket === true).length : 0) < Number(value.playersPerSide || players)
      ? null : (value.completionReason || null)
  };
}

function loadLocalMatch() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      if (saved?.version === 2 && saved.innings1) {
        saved.innings1 = normalizeInnings(saved.innings1, saved.playersPerSide, saved.overs);
        saved.innings2 = normalizeInnings(saved.innings2, saved.playersPerSide, saved.overs, saved.target);
        if (saved.currentInnings === 1 && saved.status === "innings_break" && !saved.innings1.completed) {
          saved.status = "innings1";
        } else if (saved.currentInnings === 2 && saved.status === "completed" && saved.innings2 && !saved.innings2.completed) {
          saved.status = "innings2";
          saved.result = null;
        }
        return saved;
      }
    }
    const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw);
      if (legacy?.version === 1 && Array.isArray(legacy.balls)) {
        const first = normalizeInnings(legacy, legacy.playersPerSide, legacy.totalOvers);
        return {
          version: 2, id: makeUuid(), matchNumber: null,
          playersPerSide: first.playersPerSide, overs: first.totalOvers,
          currentInnings: 1, status: first.completed ? "innings_break" : "innings1",
          target: null, innings1: first, innings2: null, result: null,
          createdAt: first.createdAt || new Date().toISOString(), updatedAt: null
        };
      }
    }
  } catch {}
  return null;
}

function activeInnings() { return !match ? null : (match.currentInnings === 2 ? match.innings2 : match.innings1); }
function persistLocal() {
  if (!match) return;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(match)); }
  catch { setSyncStatus("This browser could not save locally. Keep this tab open."); }
}
function supabaseSettings() {
  const config = window.GROUNDSCORE_CONFIG || {};
  const url = String(config.SUPABASE_URL || "").replace(/\/+$/, "");
  const key = String(config.SUPABASE_ANON_KEY || "");
  if (!url || !key) throw new Error("Supabase configuration is missing.");
  return { url, key };
}
async function supabaseRequest(path, options = {}) {
  const { url, key } = supabaseSettings();
  const response = await fetch(url + "/rest/v1/" + path, {
    ...options,
    headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json", ...(options.headers || {}) }
  });
  const body = await response.text();
  if (!response.ok) {
    let detail = body;
    try { const parsed = JSON.parse(body); detail = parsed.message || parsed.details || parsed.hint || body; } catch {}
    if (response.status === 404 || (/quick_matches/i.test(detail) && /schema cache|does not exist/i.test(detail))) {
      throw new Error("Quick match table is missing. Run supabase/migrations/20261207_quick_matches.sql in Supabase SQL Editor.");
    }
    throw new Error(detail || "Supabase request failed (" + response.status + ").");
  }
  return body ? JSON.parse(body) : null;
}

function updateMatchUrl() {
  if (!match?.id) return;
  const url = new URL(window.location.href);
  url.searchParams.set("quickMatch", match.id);
  window.history.replaceState({}, "", url.toString());
}
function setSyncStatus(message, isError = false) {
  const node = $("quickSyncStatus");
  if (node) { node.textContent = message; node.classList.toggle("is-error", isError); }
}
function toDatabaseRecord(value) {
  return {
    id: value.id, players_per_side: value.playersPerSide, overs: value.overs,
    status: value.status, current_innings: value.currentInnings, target: value.target,
    innings1: value.innings1, innings2: value.innings2, result: value.result,
    updated_at: new Date().toISOString()
  };
}
function makeMatchConflictError() {
  const error = new Error("Another scorer updated this match first.");
  error.code = "MATCH_CONFLICT";
  return error;
}

async function upsertMatchToDatabase() {
  const payload = toDatabaseRecord(match);
  let saved = null;
  if (!match.matchNumber) {
    const rows = await supabaseRequest("quick_matches?on_conflict=id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify(payload)
    });
    saved = Array.isArray(rows) ? rows[0] : rows;
  } else {
    const expectedVersion = match.updatedAt || lastRemoteUpdatedAt;
    if (!expectedVersion) throw makeMatchConflictError();
    const path = "quick_matches?id=eq." + encodeURIComponent(match.id) +
      "&updated_at=eq." + encodeURIComponent(expectedVersion) + "&is_deleted=eq.false";
    const rows = await supabaseRequest(path, {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(payload)
    });
    if (!Array.isArray(rows) || !rows.length) throw makeMatchConflictError();
    saved = rows[0];
  }
  if (!saved?.id || !saved?.match_number) {
    throw new Error("Database did not return a match number. Check the Quick Matches SQL migrations.");
  }
  if (match?.id === saved.id) {
    match.matchNumber = Number(saved.match_number);
    match.updatedAt = saved.updated_at;
    lastRemoteUpdatedAt = saved.updated_at;
    persistLocal();
    updateMatchUrl();
  }
}
function queueCloudSave() {
  if (!match) return syncChain;
  const queuedMatchId = match.id;
  const revision = ++localEditRevision;
  pendingCloudSaves += 1;
  syncChain = syncChain.then(async () => {
    if (!match || match.id !== queuedMatchId || revision <= conflictedEditRevision) return;
    setSyncStatus("Saving shared match…");
    try {
      await upsertMatchToDatabase();
      setSyncStatus(sharedLinkMode
        ? "Saved · anyone with this link can score"
        : "Saved to database · Match #" + match.matchNumber);
      $("quickShareMatchBtn").disabled = false;
      $("quickMatchNumber").textContent = "MATCH #" + match.matchNumber;
    } catch (error) {
      if (error.code === "MATCH_CONFLICT") {
        conflictedEditRevision = localEditRevision;
        try {
          const row = await fetchSharedMatch(queuedMatchId);
          match = mapDatabaseMatch(row);
          innings = activeInnings();
          lastRemoteUpdatedAt = row.updated_at;
          persistLocal();
          render();
          setSyncStatus("Another scorer updated this match first. Latest score loaded — review it before retrying your action.", true);
        } catch (reloadError) {
          setSyncStatus("This match changed elsewhere and could not be refreshed: " + reloadError.message, true);
        }
        return;
      }
      setSyncStatus("Could not save this match: " + error.message, true);
      $("quickShareMatchBtn").disabled = true;
      $("quickMatchNumber").textContent = "MATCH NOT SYNCED";
    }
  }).catch(error => setSyncStatus("Cloud save failed: " + error.message, true))
    .finally(() => { pendingCloudSaves = Math.max(0, pendingCloudSaves - 1); });
  return syncChain;
}

function mapDatabaseMatch(row) {
  const players = Number(row.players_per_side), overs = Number(row.overs);
  const target = row.target === null ? null : Number(row.target);
  const mapped = {
    version: 2, id: row.id, matchNumber: Number(row.match_number),
    playersPerSide: players, overs, currentInnings: Number(row.current_innings || 1),
    status: row.status, target,
    innings1: normalizeInnings(row.innings1, players, overs),
    innings2: normalizeInnings(row.innings2, players, overs, target),
    result: row.result || null, createdAt: row.created_at, updatedAt: row.updated_at
  };
  if (mapped.currentInnings === 1 && mapped.status === "innings_break" && !mapped.innings1.completed) {
    mapped.status = "innings1";
  } else if (mapped.currentInnings === 2 && mapped.status === "completed" && mapped.innings2 && !mapped.innings2.completed) {
    mapped.status = "innings2";
    mapped.result = null;
  }
  return mapped;
}

async function fetchSharedMatch(id) {
  const rows = await supabaseRequest("quick_matches?id=eq." + encodeURIComponent(id) + "&is_deleted=eq.false&select=*", {
    method: "GET", headers: { Accept: "application/json" }
  });
  if (!Array.isArray(rows) || !rows.length) throw new Error("This shared match could not be found.");
  return rows[0];
}
async function loadSharedMatch(id) {
  sharedLinkMode = true;
  $("quickSetupView").classList.add("hidden");
  $("quickScoreView").classList.remove("hidden");
  setSyncStatus("Loading shared match…");
  const row = await fetchSharedMatch(id);
  match = mapDatabaseMatch(row);
  innings = activeInnings();
  lastRemoteUpdatedAt = row.updated_at;
  persistLocal();
  render();
  setSyncStatus("Shared scoring enabled · anyone with this link can score");
  startRemotePolling();
}
function startRemotePolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    if (!match || !sharedLinkMode || pendingCloudSaves > 0) return;
    try {
      const row = await fetchSharedMatch(match.id);
      if (row.updated_at === lastRemoteUpdatedAt) return;
      match = mapDatabaseMatch(row);
      innings = activeInnings();
      lastRemoteUpdatedAt = row.updated_at;
      persistLocal();
      render();
      setSyncStatus("Another scorer updated the match · latest score loaded");
    } catch (error) {
      setSyncStatus("Waiting for connection: " + error.message, true);
    }
  }, 5000);
}

function showMatchesView() {
  sharedLinkMode = false;
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  $("quickMatchesView").classList.remove("hidden");
  $("quickSetupView").classList.add("hidden");
  $("quickScoreView").classList.add("hidden");
  $("quickFullscreenCard").classList.add("hidden");
  document.body.classList.remove("quick-scorecard-open");
}

function showSetupView() {
  sharedLinkMode = false;
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  $("quickMatchesView").classList.add("hidden");
  $("quickSetupView").classList.remove("hidden");
  $("quickScoreView").classList.add("hidden");
  $("quickFullscreenCard").classList.add("hidden");
  document.body.classList.remove("quick-scorecard-open");
}

function matchStatusLabel(value) {
  if (value.status === "completed") return "COMPLETED";
  if (value.status === "innings_break") return "INNINGS BREAK";
  if (value.currentInnings === 2) return "CHASE LIVE";
  return "1ST INNINGS LIVE";
}

function renderQuickMatchCard(value, isLocal = false) {
  const first = value.innings1 ? getInningsSummary(value.innings1) : null;
  const second = value.innings2 ? getInningsSummary(value.innings2) : null;
  const current = value.currentInnings === 2 ? second : first;
  let progressText = matchStatusLabel(value);
  if (value.currentInnings === 2 && value.target && second && value.status !== "completed") {
    const chase = getChaseProgress(value.innings2, value.target);
    progressText = chase.runsRequired + " runs needed · " + chase.ballsRemaining + " balls left";
  } else if (value.status === "innings_break" && first) {
    progressText = "Target " + (first.totalRuns + 1) + " · Ready for second innings";
  } else if (value.status === "completed") {
    progressText = getMatchResult(value) || value.result || "Match completed";
  }
  const date = value.createdAt ? new Date(value.createdAt).toLocaleString() : "";
  const firstScore = first ? first.totalRuns + "/" + first.wickets + " (" + first.oversDisplay + ")" : "—";
  const secondScore = second ? second.totalRuns + "/" + second.wickets + " (" + second.oversDisplay + ")" : "—";
  const currentLabel = value.currentInnings === 2 ? "2nd innings" : "1st innings";
  const numberLabel = value.matchNumber ? "MATCH #" + value.matchNumber : "UNSYNCED MATCH";
  const statusClass = value.status === "completed" ? "is-complete" : "is-live";
  return '<article class="quick-match-card">' +
    '<div class="quick-match-card-top"><div><span class="quick-match-number">' + escapeHtml(numberLabel) + '</span>' +
    '<span class="quick-match-date">' + escapeHtml(date) + '</span></div>' +
    '<span class="quick-match-status ' + statusClass + '">' + escapeHtml(matchStatusLabel(value)) + '</span></div>' +
    '<div class="quick-match-card-scores">' +
    '<div><span>1ST INNINGS</span><strong>' + escapeHtml(firstScore) + '</strong></div>' +
    '<div><span>2ND INNINGS</span><strong>' + escapeHtml(secondScore) + '</strong></div></div>' +
    '<div class="quick-match-progress">' + escapeHtml(progressText) + '</div>' +
    '<div class="quick-match-card-footer"><span>' + escapeHtml(value.playersPerSide + " players · " + value.overs + " overs · " + currentLabel) + '</span>' +
    '<div><button class="btn btn-secondary quick-list-open" data-open-match-id="' + escapeHtml(value.id) + '" type="button">' + (isLocal ? "Resume scoring" : "View scorecard") + '</button>' +
    '<button class="btn btn-quiet quick-list-share" data-share-match-id="' + escapeHtml(value.id) + '" data-match-number="' + escapeHtml(value.matchNumber || "") + '" type="button"' + (value.matchNumber ? "" : " disabled title=\"Save to database before sharing\"") + '>Share ↗</button>' +
    '<button class="btn btn-quiet quick-list-delete" data-delete-match-id="' + escapeHtml(value.id) + '" data-match-number="' + escapeHtml(value.matchNumber || "") + '" type="button">Delete</button></div></div>' +
    '</article>';
}

function renderQuickMatchList(values, localMatch = null, loadError = "") {
  const target = $("quickMatchList");
  const unique = [];
  const seen = new Set();
  for (const value of values) {
    if (!value?.id || seen.has(value.id)) continue;
    seen.add(value.id);
    unique.push(value);
  }
  if (localMatch && localMatch.id) {
    const existingIndex = unique.findIndex(value => value.id === localMatch.id);
    if (existingIndex >= 0) unique[existingIndex] = localMatch;
    else unique.unshift(localMatch);
    seen.add(localMatch.id);
  }
  $("quickMatchesSummary").textContent = unique.length + (unique.length === 1 ? " saved match" : " saved matches") +
    (loadError ? " · database unavailable" : "");
  if (!unique.length) {
    target.innerHTML = '<div class="quick-empty"><strong>No quick matches yet.</strong><br>Start a new match to create your first scorecard.</div>' +
      (loadError ? '<p class="quick-list-error">' + escapeHtml(loadError) + '</p>' : "");
    return;
  }
  target.innerHTML = unique.map(value => renderQuickMatchCard(value, Boolean(localMatch && value.id === localMatch.id))).join("") +
    (loadError ? '<p class="quick-list-error">' + escapeHtml(loadError) + '</p>' : "");
}

async function refreshQuickMatchList() {
  $("quickMatchesSummary").textContent = "Loading saved matches…";
  $("quickMatchList").innerHTML = '<div class="quick-empty">Loading matches…</div>';
  const localMatch = loadLocalMatch();
  let values = [];
  let loadError = "";
  try {
    const rows = await supabaseRequest("quick_matches?select=*&is_deleted=eq.false&order=match_number.desc&limit=100");
    values = (Array.isArray(rows) ? rows : []).map(mapDatabaseMatch);
  } catch (error) {
    loadError = error.message;
  }
  renderQuickMatchList(values, localMatch, loadError);
}

async function deleteQuickMatch(id, number) {
  const displayName = number ? "Match #" + number : "this unsynced match";
  const confirmed = window.confirm(
    "Delete " + displayName + " from Quick Matches?\\n\\n" +
    "It will disappear from the listing and its share link will stop working. " +
    "The database keeps the scorecard for recovery."
  );
  if (!confirmed) return;

  const localMatch = loadLocalMatch();
  try {
    if (localMatch?.id === id && !localMatch.matchNumber) {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      const rows = await supabaseRequest(
        "quick_matches?id=eq." + encodeURIComponent(id) + "&is_deleted=eq.false",
        {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({
            is_deleted: true,
            updated_at: new Date().toISOString()
          })
        }
      );
      if (!Array.isArray(rows) || !rows.length) {
        throw new Error("This match was not found or has already been deleted.");
      }
      if (localMatch?.id === id) localStorage.removeItem(STORAGE_KEY);
    }

    if (match?.id === id) {
      match = null;
      innings = null;
      sharedLinkMode = false;
      history.replaceState({}, "", window.location.pathname);
    }

    await refreshQuickMatchList();
    $("quickMatchesSummary").textContent = displayName + " deleted.";
  } catch (error) {
    $("quickMatchesSummary").textContent = "Could not delete " + displayName + ": " + error.message;
    const button = document.querySelector('[data-delete-match-id="' + id + '"]');
    if (button) {
      button.disabled = false;
      button.textContent = "Delete";
    }
  }
}

async function openMatchFromList(id) {
  const localMatch = loadLocalMatch();
  if (localMatch?.id === id && !localMatch.matchNumber) {
    match = localMatch;
    sharedLinkMode = false;
    innings = activeInnings();
    history.replaceState({}, "", window.location.pathname + "?quickMatch=" + encodeURIComponent(id));
    render();
    queueCloudSave();
    return;
  }
  try {
    await loadSharedMatch(id);
    updateMatchUrl();
  } catch (error) {
    $("quickMatchesSummary").textContent = "Could not open match: " + error.message;
  }
}

async function shareListedMatch(id, number) {
  const url = new URL(window.location.href);
  url.searchParams.set("quickMatch", id);
  if (match?.id === id && match.matchNumber) {
    sharedLinkMode = true;
    startRemotePolling();
    render();
  }
  try {
    if (navigator.share) {
      await navigator.share({ title: "GroundScore Match #" + (number || ""), text: "Follow this cricket scorecard", url: url.toString() });
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url.toString());
      $("quickMatchesSummary").textContent = "Match link copied to clipboard.";
    } else {
      window.prompt("Copy this match link", url.toString());
    }
  } catch (error) {
    if (error?.name !== "AbortError") $("quickMatchesSummary").textContent = "Could not share match: " + error.message;
  }
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[char]));
}
function showSetupError(message) { $("quickSetupError").textContent = message || ""; }
function showScoreError(message) { $("quickScoreError").textContent = message || ""; }
function setPendingExtra(kind) { pendingExtraKind = pendingExtraKind === kind ? null : kind; renderExtraSelection(); }
function clearPendingExtra() { pendingExtraKind = null; renderExtraSelection(); }
function renderExtraSelection() {
  const prompt = $("quickExtraSelection"), label = $("quickExtraSelectionLabel");
  const hint = document.querySelector(".quick-extras-heading .quick-tap-hint");
  const runHint = document.querySelector(".quick-scoring-controls .quick-section-heading .quick-tap-hint");
  document.querySelectorAll(".quick-extra-key").forEach(button => {
    const selected = button.dataset.extra === pendingExtraKind;
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-pressed", selected ? "true" : "false");
  });
  if (pendingExtraKind) {
    const name = pendingExtraKind === "no-ball" ? "NO BALL" : "WIDE";
    prompt.classList.remove("hidden"); label.textContent = name + " SELECTED — TAP RUNS OR RECORD WICKET";
    hint.textContent = "Selected: " + name; runHint.textContent = "Tap a run or choose Wicket below";
  } else {
    prompt.classList.add("hidden"); hint.textContent = "Choose a delivery type"; runHint.textContent = "Tap a run or choose Wide, No Ball or Wicket";
  }
}

function createMatch(players, overs) {
  return {
    version: 2, id: makeUuid(), matchNumber: null, playersPerSide: Number(players), overs: Number(overs),
    currentInnings: 1, status: "innings1", target: null,
    innings1: createQuickInnings(players, overs), innings2: null, result: null,
    createdAt: new Date().toISOString(), updatedAt: null
  };
}
function startNewMatch(event) {
  if (event) event.preventDefault();
  showSetupError("");
  const players = Number($("quickPlayersPerSide").value), overs = Number($("quickOversLimit").value);
  if (match && !window.confirm("Start a new match? The current match will remain saved in the database and can still be opened with its share link.")) return;
  try {
    match = createMatch(players, overs); sharedLinkMode = false; innings = match.innings1;
    clearPendingExtra(); persistLocal(); render(); queueCloudSave();
  } catch (error) { showSetupError(error.message); }
}
const SCORE_CELEBRATIONS = {
  four: { kicker: "BOUNDARY", title: "FOUR!", detail: "RACES TO THE ROPE" },
  six: { kicker: "MAXIMUM", title: "SIX!", detail: "OUT OF THE GROUND" },
  wicket: { kicker: "BIG MOMENT", title: "WICKET!", detail: "A BREAKTHROUGH" },
  over: { kicker: "OVER COMPLETE", title: "6 BALLS", detail: "NEW OVER" }
};
let scoreCelebrationQueue = [];
let scoreCelebrationTimer = null;
let scoreCelebrationActive = false;

function enqueueScoreCelebrations(events) {
  if (!Array.isArray(events) || !events.length) return;
  scoreCelebrationQueue.push(...events);
  playNextScoreCelebration();
}

function playNextScoreCelebration() {
  if (scoreCelebrationActive || !scoreCelebrationQueue.length) return;
  const event = scoreCelebrationQueue.shift();
  const config = SCORE_CELEBRATIONS[event.type];
  if (!config) {
    playNextScoreCelebration();
    return;
  }

  const board = $("quickBoard");
  $("quickCelebrationKicker").textContent = config.kicker;
  $("quickCelebrationTitle").textContent = config.title;
  $("quickCelebrationDetail").textContent = event.detail || config.detail;

  board.classList.remove(
    "is-celebrating", "celebration-four", "celebration-six",
    "celebration-wicket", "celebration-over"
  );
  void board.offsetWidth;
  board.classList.add("is-celebrating", "celebration-" + event.type);
  scoreCelebrationActive = true;

  scoreCelebrationTimer = window.setTimeout(() => {
    board.classList.remove(
      "is-celebrating", "celebration-four", "celebration-six",
      "celebration-wicket", "celebration-over"
    );
    scoreCelebrationActive = false;
    scoreCelebrationTimer = null;
    if (scoreCelebrationQueue.length) {
      scoreCelebrationTimer = window.setTimeout(playNextScoreCelebration, 100);
    }
  }, window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 650 : 1050);
}

function addDelivery(kind, runs, options = {}) {
  if (!match || !innings || innings.completed) return;
  showScoreError("");
  try {
    const previousInnings = innings;
    const nextInnings = recordDelivery(previousInnings, kind, runs, options);
    const celebrationEvents = getScoreCelebrationEvents(previousInnings, nextInnings).map(type => {
      if (type !== "over") return { type };
      const overGroups = groupOvers(nextInnings);
      const completedOver = overGroups[overGroups.length - 1];
      return {
        type,
        detail: completedOver
          ? "OVER " + completedOver.overNumber + " · " + completedOver.runs + " RUNS"
          : "SIX LEGAL BALLS"
      };
    });
    innings = nextInnings;
    if (match.currentInnings === 1) {
      match.innings1 = innings;
      if (innings.completed) match.status = "innings_break";
    } else {
      match.innings2 = innings;
      if (innings.completed) { match.status = "completed"; match.result = getMatchResult(match); }
    }
    clearPendingExtra(); persistLocal(); render(); queueCloudSave();
    enqueueScoreCelebrations(celebrationEvents);
  } catch (error) { showScoreError(error.message); }
}
function undoDelivery() {
  if (!match || !innings?.balls.length) return;
  clearPendingExtra(); innings = undoLastDelivery(innings);
  if (match.currentInnings === 1) {
    match.innings1 = innings; match.status = innings.completed ? "innings_break" : "innings1";
  } else {
    match.innings2 = innings; match.status = innings.completed ? "completed" : "innings2";
    match.result = innings.completed ? getMatchResult(match) : null;
  }
  persistLocal(); render(); queueCloudSave();
}
function finishInnings() {
  if (!match) return;
  if (match.currentInnings === 1) {
    if (innings.completed) { startSecondInnings(); return; }
    if (!innings.balls.length) return;
    if (!window.confirm("End the first innings and set the chase target?")) return;
    innings = endInnings(innings); match.innings1 = innings; match.status = "innings_break";
    persistLocal(); render(); queueCloudSave(); return;
  }
  if (innings.completed || !innings.balls.length) return;
  if (!window.confirm("End the second innings and complete this match?")) return;
  innings = endInnings(innings); match.innings2 = innings; match.status = "completed";
  match.result = getMatchResult(match); persistLocal(); render(); queueCloudSave();
}
function startSecondInnings() {
  if (!match || match.currentInnings !== 1 || !innings.completed) return;
  const firstSummary = getInningsSummary(match.innings1);
  match.target = firstSummary.totalRuns + 1;
  match.currentInnings = 2;
  match.innings2 = createQuickInnings(match.playersPerSide, match.overs, match.target);
  match.status = "innings2"; match.result = null; innings = match.innings2;
  clearPendingExtra(); persistLocal(); render(); queueCloudSave();
}
function startAnotherMatch() {
  if (!window.confirm("Create a new match? The current match will remain saved and shareable.")) return;
  const players = match?.playersPerSide || Number($("quickPlayersPerSide").value) || 11;
  const overs = match?.overs || Number($("quickOversLimit").value) || 10;
  $("quickPlayersPerSide").value = String(players); $("quickOversLimit").value = String(overs);
  match = null; innings = null; sharedLinkMode = false; clearPendingExtra();
  history.replaceState({}, "", window.location.pathname);
  $("quickShareMatchBtn").disabled = true; showScoreError(""); showSetupError("");
  showSetupView();
}
function getResultMessage() {
  if (!match || !match.innings2 || match.status !== "completed") return "";
  return getMatchResult(match) || match.result || "Match completed.";
}

function renderOverCards(inningsData, isCurrent) {
  const groups = getOversNewestFirst(inningsData);
  if (!groups.length) return '<div class="quick-empty">No deliveries recorded yet.</div>';
  return groups.map((group, index) => {
    const current = isCurrent && index === 0 && !inningsData.completed;
    const eventHtml = group.balls.map(ball => {
      let className = "quick-ball-chip kind-" + ball.kind;
      if (ball.kind === "run" && ball.runs === 4) className += " kind-run-four";
      if (ball.kind === "run" && ball.runs === 6) className += " kind-run-six";
      if (ball.isWicket === true) className += " has-wicket";
      const label = getDeliveryDisplayNotation(ball);
      return '<span class="' + className + '" aria-label="' + escapeHtml(label) + '">' + escapeHtml(label) + '</span>';
    }).join("");
    const legalLabel = group.legalBalls === 6 ? "6 legal balls" : group.legalBalls + " legal balls";
    const wicketLabel = group.wickets ? " · " + group.wickets + (group.wickets === 1 ? " wicket" : " wickets") : "";
    return '<article class="quick-over-card' + (current ? ' is-current' : '') + '">' +
      '<div class="quick-over-head"><span class="quick-over-title">Over ' + group.overNumber + '</span>' +
      '<span class="quick-over-meta">' + group.runs + ' runs · ' + legalLabel + wicketLabel + '</span></div>' +
      '<div class="quick-over-events">' + eventHtml + '</div></article>';
  }).join("");
}
function renderMatchHistory(target) {
  if (!match) {
    target.innerHTML = '<div class="quick-empty">Your innings scorecards will appear here.</div>';
    return;
  }
  const rows = [
    { number: 1, data: match.innings1, label: "1st innings" },
    { number: 2, data: match.innings2, label: "2nd innings" }
  ].filter(row => row.data);

  target.innerHTML = rows.map(row => {
    const summary = getInningsSummary(row.data);
    const status = row.data.completed ? "COMPLETE" : "LIVE";
    const targetLabel = row.number === 2 && match.target ? " · Target " + match.target : "";
    const isCurrent = match.currentInnings === row.number && match.status !== "completed";
    const openAttribute = isCurrent ? " open" : "";
    return '<details class="quick-innings-card"' + openAttribute + '>' +
      '<summary class="quick-innings-card-summary">' +
        '<div class="quick-innings-card-main">' +
          '<span class="quick-innings-label">' + row.label.toUpperCase() + ' · ' + status + '</span>' +
          '<strong>' + summary.totalRuns + '/' + summary.wickets + '</strong>' +
        '</div>' +
        '<div class="quick-innings-card-side">' +
          '<span class="quick-innings-meta">' + summary.oversDisplay + ' / ' + match.overs + ' ov' + targetLabel + '</span>' +
          '<span class="quick-innings-expand" aria-hidden="true"></span>' +
        '</div>' +
      '</summary>' +
      '<div class="quick-innings-over-list">' +
        renderOverCards(row.data, isCurrent && !row.data.completed) +
      '</div>' +
    '</details>';
  }).join("");
}

function renderChase() {
  const matchComplete = match.status === "completed";
  const isChasing = match.currentInnings === 2 && match.target !== null && !matchComplete;
  $("quickChasePanel").classList.toggle("hidden", !isChasing);
  $("quickMatchResultPanel").classList.toggle("hidden", !matchComplete);
  if (matchComplete) {
    $("quickMatchResultText").textContent = getResultMessage();
    const first = getInningsSummary(match.innings1);
    const second = getInningsSummary(match.innings2);
    $("quickResultFirstScore").textContent = first.totalRuns + "/" + first.wickets;
    $("quickResultSecondScore").textContent = second.totalRuns + "/" + second.wickets;
    return;
  }
  if (!isChasing) return;
  const progress = getChaseProgress(innings, match.target);
  $("quickTargetScore").textContent = String(progress.target);
  $("quickRunsRequired").textContent = String(progress.runsRequired);
  $("quickBallsRemaining").textContent = String(progress.ballsRemaining);
  $("quickRequiredRate").textContent = progress.requiredRunRate === null ? "—" : progress.requiredRunRate.toFixed(2);
}
function renderFullscreen(summary) {
  $("quickFullscreenMatchNumber").textContent = match.matchNumber ? "MATCH #" + match.matchNumber : "QUICK MATCH";
  $("quickFullscreenScore").textContent = summary.totalRuns + "/" + summary.wickets;
  $("quickFullscreenOvers").textContent = summary.oversDisplay + " / " + match.overs + " OVERS";
  $("quickFullscreenRunRate").textContent = "CRR " + summary.runRate.toFixed(2);
  $("quickFullscreenWickets").textContent = String(summary.wickets);
  $("quickFullscreenExtras").textContent = String(summary.extras);
  $("quickFullscreenLegalBalls").textContent = String(summary.legalBalls);
  $("quickFullscreenStatus").textContent = match.status === "completed" ? "MATCH COMPLETE" : (match.currentInnings === 1 ? "1ST INNINGS" : "2ND INNINGS");
  $("quickFullscreenStatus").classList.toggle("is-complete", match.status === "completed");
  $("quickFullscreenChase").classList.toggle("hidden", match.currentInnings !== 2 || match.target === null || match.status === "completed");
  if (match.currentInnings === 2 && match.target !== null && match.status !== "completed") {
    const p = getChaseProgress(innings, match.target);
    $("quickFullscreenChaseText").textContent = "Target " + p.target + " · " + p.runsRequired + " runs required · " + p.ballsRemaining + " balls remaining";
  }
  const completed = innings.completed || match.status === "completed";
  $("quickFullscreenCompletion").classList.toggle("hidden", !completed);
  $("quickFullscreenCompletion").textContent = match.status === "completed" ? getResultMessage() :
    match.currentInnings === 1 ? "First innings complete · target " + (summary.totalRuns + 1) : "Innings complete.";
  renderMatchHistory($("quickFullscreenOverList"));
  $("quickFullscreenFooterSummary").textContent = match.matchNumber ? "Match #" + match.matchNumber + " · " + (match.status === "completed" ? getResultMessage() : "Live scorecard") : "Quick match scorecard";
}
function render() {
  if (!match || !innings) {
    showMatchesView();
    return;
  }
  $("quickMatchesView").classList.add("hidden"); $("quickSetupView").classList.add("hidden"); $("quickScoreView").classList.remove("hidden");
  $("quickScoreView").classList.remove("quick-viewer-mode");
  $("quickScoreView").classList.toggle("is-match-complete", match.status === "completed");
  $("quickScoreView").classList.toggle("is-innings-ended", innings.completed);
  const summary = getInningsSummary(innings);
  $("quickMatchNumber").textContent = match.matchNumber ? "MATCH #" + match.matchNumber : "MATCH NOT SYNCED";
  $("quickSetupSummary").textContent = match.playersPerSide + " players per side · " + match.overs + " overs · " + (match.currentInnings === 1 ? "1st innings" : "2nd innings");
  if (sharedLinkMode) setSyncStatus("Shared scoring enabled · anyone with this link can score");
  else if (match.matchNumber) setSyncStatus("Saved to database · Match #" + match.matchNumber);
  else setSyncStatus("Saving to database…");
  $("quickShareMatchBtn").disabled = !match.matchNumber;
  $("quickNewSheetBtn").classList.toggle("hidden", sharedLinkMode);
  $("quickBackToMatchesBtn").classList.remove("hidden");
  $("quickScoreText").textContent = summary.totalRuns + "/" + summary.wickets;
  $("quickOversText").textContent = summary.oversDisplay + " / " + match.overs + " OVERS";
  $("quickRunRate").textContent = "CRR " + summary.runRate.toFixed(2);
  $("quickWickets").textContent = String(summary.wickets);
  $("quickExtras").textContent = String(summary.extras);
  $("quickLegalBalls").textContent = String(summary.legalBalls);
  $("quickOverCount").textContent = groupOvers(innings).length + " current overs";
  $("quickInningsStatus").textContent = match.status === "completed" ? "MATCH COMPLETE" : innings.completed ? "INNINGS COMPLETE" : "LIVE INNINGS";
  $("quickInningsStatus").classList.toggle("is-complete", innings.completed || match.status === "completed");
  if (match.status === "completed") {
    $("quickCompletionMessage").classList.add("hidden");
  } else if (innings.completed) {
    $("quickCompletionMessage").textContent = match.currentInnings === 1 ? "First innings complete. Target to chase: " + (summary.totalRuns + 1) + "." : "Second innings complete.";
    $("quickCompletionMessage").classList.remove("hidden");
  } else $("quickCompletionMessage").classList.add("hidden");

  $("quickEndInningsBtn").disabled = match.currentInnings === 2 && innings.completed;
  $("quickEndInningsBtn").textContent =
    match.status === "completed" ? "Match complete" :
    match.currentInnings === 1 && innings.completed ? "Start second innings →" :
    match.currentInnings === 1 ? "End first innings →" : "End second innings →";
  $("quickUndoBtn").disabled = innings.balls.length === 0;
  document.querySelectorAll(".quick-score-key, .quick-extra-key, #quickCancelExtraBtn").forEach(button => { button.disabled = innings.completed; });
  $("quickScoringControls").classList.remove("hidden");
  $("quickOverList").innerHTML = renderOverCards(innings, !innings.completed);
  renderChase();
  renderMatchHistory($("quickMatchInningsList"));
  renderFullscreen(summary);
  renderExtraSelection();
  showScoreError("");
}
async function openFullscreenScorecard() {
  const overlay = $("quickFullscreenCard"); overlay.classList.remove("hidden");
  document.body.classList.add("quick-scorecard-open"); $("quickFullscreenCloseBtn").focus();
  if (typeof overlay.requestFullscreen === "function" && !document.fullscreenElement) {
    try { await overlay.requestFullscreen(); } catch {}
  }
}
async function closeFullscreenScorecard() {
  $("quickFullscreenCard").classList.add("hidden"); document.body.classList.remove("quick-scorecard-open");
  if (document.fullscreenElement && typeof document.exitFullscreen === "function") {
    try { await document.exitFullscreen(); } catch {}
  }
}
async function shareMatch() {
  if (!match?.id || !match?.matchNumber) { setSyncStatus("Share link will be available after the database saves this match number.", true); return; }
  const url = new URL(window.location.href); url.searchParams.set("quickMatch", match.id);
  sharedLinkMode = true;
  startRemotePolling();
  render();
  try {
    if (navigator.share) await navigator.share({ title: "GroundScore Match #" + match.matchNumber, text: "Follow this live cricket scorecard", url: url.toString() });
    else if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(url.toString()); setSyncStatus("Match link copied · Match #" + match.matchNumber); }
    else window.prompt("Copy this match link", url.toString());
  } catch (error) { if (error?.name !== "AbortError") setSyncStatus("Could not share this match link: " + error.message, true); }
}
async function initialize() {
  const sharedId = new URLSearchParams(window.location.search).get("quickMatch");
  if (sharedId) {
    try {
      await loadSharedMatch(sharedId);
    } catch (error) {
      $("quickSetupError").textContent = error.message;
      showSetupView();
    }
    return;
  }
  showMatchesView();
  await refreshQuickMatchList();
}

$("quickSetupForm").addEventListener("submit", startNewMatch);
$("quickRunPad").addEventListener("click", event => {
  const button = event.target.closest("button[data-kind='run']");
  if (!button || button.disabled) return;
  const runs = Number(button.dataset.runs);
  addDelivery(pendingExtraKind || "run", runs);
});
document.querySelector(".quick-extras-pad").addEventListener("click", event => {
  const wicketButton = event.target.closest("button[data-kind='wicket']");
  if (wicketButton && !wicketButton.disabled) {
    if (pendingExtraKind) addDelivery(pendingExtraKind, 0, { wicket: true });
    else addDelivery("wicket", 0);
    return;
  }
  const extraButton = event.target.closest("button[data-extra]");
  if (!extraButton || extraButton.disabled) return;
  setPendingExtra(extraButton.dataset.extra);
});
$("quickCancelExtraBtn").addEventListener("click", clearPendingExtra);
$("quickUndoBtn").addEventListener("click", undoDelivery);
$("quickEndInningsBtn").addEventListener("click", finishInnings);
$("quickNewSheetBtn").addEventListener("click", startAnotherMatch);
$("quickPrintBtn").addEventListener("click", () => window.print());
$("quickShareMatchBtn").addEventListener("click", shareMatch);
$("quickFullscreenOpenBtn").addEventListener("click", openFullscreenScorecard);
$("quickFullscreenCloseBtn").addEventListener("click", closeFullscreenScorecard);
$("quickFullscreenPrintBtn").addEventListener("click", () => window.print());
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !$("quickFullscreenCard").classList.contains("hidden")) closeFullscreenScorecard();
});
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement && $("quickFullscreenCard").classList.contains("hidden")) document.body.classList.remove("quick-scorecard-open");
});

initialize();

$("quickNewMatchBtn").addEventListener("click", showSetupView);
$("quickBackToMatchesFromSetupBtn").addEventListener("click", () => {
  showMatchesView();
  refreshQuickMatchList();
});
$("quickBackToMatchesBtn").addEventListener("click", () => {
  match = null; innings = null; sharedLinkMode = false; clearPendingExtra();
  history.replaceState({}, "", window.location.pathname);
  showMatchesView();
  refreshQuickMatchList();
});
$("quickRefreshMatchesBtn").addEventListener("click", refreshQuickMatchList);
$("quickMatchList").addEventListener("click", event => {
  const openButton = event.target.closest("[data-open-match-id]");
  if (openButton) {
    openMatchFromList(openButton.dataset.openMatchId);
    return;
  }
  const shareButton = event.target.closest("[data-share-match-id]");
  if (shareButton) {
    shareListedMatch(shareButton.dataset.shareMatchId, shareButton.dataset.matchNumber);
    return;
  }
  const deleteButton = event.target.closest("[data-delete-match-id]");
  if (deleteButton) {
    deleteButton.disabled = true;
    deleteButton.textContent = "Deleting…";
    deleteQuickMatch(deleteButton.dataset.deleteMatchId, deleteButton.dataset.matchNumber);
  }
});
