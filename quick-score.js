import {
  createQuickInnings,
  endInnings,
  getInningsSummary,
  groupOvers,
  recordDelivery,
  undoLastDelivery
} from "./js/quick-score-engine.js";

const STORAGE_KEY = "groundscore.quickScore.v1";
const $ = id => document.getElementById(id);
let innings = loadSavedInnings();
let pendingExtraKind = null;

function loadSavedInnings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    if (saved?.version !== 1 || !Array.isArray(saved.balls)) return null;
    // Migrate sheets saved by the first Quick Score version.
    saved.balls = saved.balls.map(ball => {
      if (ball.kind === "wide" && ball.notation === "WD") {
        return { ...ball, completedRuns: 0, notation: "WD+0" };
      }
      if (ball.kind === "no-ball" && ball.notation === "NB") {
        return { ...ball, completedRuns: 0, runsOffBat: 0, notation: "NB+0" };
      }
      return ball;
    });
    return saved;
  } catch {
    return null;
  }
}

function persistInnings() {
  try {
    if (innings) localStorage.setItem(STORAGE_KEY, JSON.stringify(innings));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    $("quickScoreError").textContent = "This browser could not save the score sheet. Keep this tab open to avoid losing it.";
  }
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

function showSetupError(message) {
  $("quickSetupError").textContent = message || "";
}

function showScoreError(message) {
  $("quickScoreError").textContent = message || "";
}

function setPendingExtra(kind) {
  pendingExtraKind = pendingExtraKind === kind ? null : kind;
  renderExtraSelection();
}

function clearPendingExtra() {
  pendingExtraKind = null;
  renderExtraSelection();
}

function renderExtraSelection() {
  const prompt = $("quickExtraSelection");
  const label = $("quickExtraSelectionLabel");
  const hint = document.querySelector(".quick-extras-heading .quick-tap-hint");
  const runHint = document.querySelector(".quick-scoring-controls .quick-section-heading .quick-tap-hint");
  document.querySelectorAll(".quick-extra-key").forEach(button => {
    const selected = button.dataset.extra === pendingExtraKind;
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-pressed", selected ? "true" : "false");
  });
  if (pendingExtraKind) {
    const name = pendingExtraKind === "no-ball" ? "NO BALL" : "WIDE";
    prompt.classList.remove("hidden");
    label.textContent = name + " SELECTED — NOW TAP THE RUNS ABOVE";
    hint.textContent = "Selected: " + name;
    runHint.textContent = "Tap 0, 1, 2, 3, 4 or 6 to finish";
  } else {
    prompt.classList.add("hidden");
    hint.textContent = "Then tap the runs above";
    runHint.textContent = "Tap the result of the ball";
  }
}

function startNewInnings(event) {
  event.preventDefault();
  showSetupError("");
  const players = Number($("quickPlayersPerSide").value);
  const overs = Number($("quickOversLimit").value);
  if (innings && !window.confirm("Start a new quick score sheet? The current sheet on this browser will be replaced.")) return;
  try {
    innings = createQuickInnings(players, overs);
    clearPendingExtra();
    persistInnings();
    render();
  } catch (error) {
    showSetupError(error.message);
  }
}

function addDelivery(kind, runs) {
  if (!innings || innings.completed) return;
  showScoreError("");
  try {
    innings = recordDelivery(innings, kind, runs);
    clearPendingExtra();
    persistInnings();
    render();
  } catch (error) {
    showScoreError(error.message);
  }
}

function undoDelivery() {
  if (!innings || !innings.balls.length) return;
  clearPendingExtra();
  innings = undoLastDelivery(innings);
  persistInnings();
  render();
}

function finishInnings() {
  if (!innings || innings.completed || !innings.balls.length) return;
  if (!window.confirm("End this innings now? You can still undo the last delivery afterwards.")) return;
  clearPendingExtra();
  innings = endInnings(innings);
  persistInnings();
  render();
}

function startAnotherSheet() {
  if (innings && !window.confirm("Start a new sheet? This will replace the saved quick score on this browser.")) return;
  const players = innings?.playersPerSide || Number($("quickPlayersPerSide").value) || 11;
  const overs = innings?.totalOvers || Number($("quickOversLimit").value) || 10;
  innings = null;
  clearPendingExtra();
  persistInnings();
  $("quickPlayersPerSide").value = String(players);
  $("quickOversLimit").value = String(overs);
  showScoreError("");
  showSetupError("");
  render();
}

function renderOversInto(target, groups, completed) {
  if (!groups.length) {
    target.innerHTML = '<div class="quick-empty">Your overs will appear here as you score.</div>';
    return;
  }
  target.innerHTML = groups.map((group, index) => {
    const current = index === groups.length - 1 && !completed;
    const eventHtml = group.balls.map(ball => {
      let className = "quick-ball-chip kind-" + ball.kind;
      if (ball.kind === "run" && ball.runs === 4) className += " kind-run-four";
      if (ball.kind === "run" && ball.runs === 6) className += " kind-run-six";
      const label = ball.notation || (ball.kind === "wide" ? "WD+0" : ball.kind === "no-ball" ? "NB+0" : "W");
      return '<span class="' + className + '" aria-label="' + escapeHtml(label) + '">' + escapeHtml(label) + '</span>';
    }).join("");
    const legalLabel = group.legalBalls === 6 ? "6 legal balls" : group.legalBalls + " legal balls";
    const wicketLabel = group.wickets ? " · " + group.wickets + (group.wickets === 1 ? " wicket" : " wickets") : "";
    return '<article class="quick-over-card' + (current ? ' is-current' : '') + '">' +
      '<div class="quick-over-head">' +
        '<span class="quick-over-title">Over ' + group.overNumber + (current ? ' · IN PROGRESS' : '') + '</span>' +
        '<span class="quick-over-meta">' + group.runs + ' runs · ' + legalLabel + wicketLabel + '</span>' +
      '</div>' +
      '<div class="quick-over-events">' + eventHtml + '</div>' +
    '</article>';
  }).join("");
}

function renderOvers(groups, completed) {
  renderOversInto($("quickOverList"), groups, completed);
  renderOversInto($("quickFullscreenOverList"), groups, completed);
}

function renderFullscreenSummary(summary, groups) {
  $("quickFullscreenScore").textContent = summary.totalRuns + "/" + summary.wickets;
  $("quickFullscreenOvers").textContent = summary.oversDisplay + " / " + innings.totalOvers + " OVERS";
  $("quickFullscreenRunRate").textContent = "CRR " + summary.runRate.toFixed(2);
  $("quickFullscreenWickets").textContent = String(summary.wickets);
  $("quickFullscreenExtras").textContent = String(summary.extras);
  $("quickFullscreenLegalBalls").textContent = String(summary.legalBalls);
  $("quickFullscreenStatus").textContent = innings.completed ? "INNINGS COMPLETE" : "LIVE INNINGS";
  $("quickFullscreenStatus").classList.toggle("is-complete", innings.completed);
  $("quickFullscreenOverCount").textContent = groups.length + (groups.length === 1 ? " over" : " overs");
  const completion = $("quickFullscreenCompletion");
  completion.classList.toggle("hidden", !innings.completed);
  completion.textContent = innings.completionReason === "all-out" ? "All out — innings complete." :
    innings.completionReason === "overs-complete" ? "Over limit reached — innings complete." :
    "Innings ended manually.";
  $("quickFullscreenFooterSummary").textContent = summary.totalRuns + "/" + summary.wickets + " in " + summary.oversDisplay + " overs";
}

function render() {
  const setup = $("quickSetupView");
  const score = $("quickScoreView");
  if (!innings) {
    setup.classList.remove("hidden");
    score.classList.add("hidden");
    $("quickFullscreenCard").classList.add("hidden");
    document.body.classList.remove("quick-scorecard-open");
    return;
  }

  setup.classList.add("hidden");
  score.classList.remove("hidden");

  const summary = getInningsSummary(innings);
  const groups = groupOvers(innings);
  $("quickSetupSummary").textContent = innings.playersPerSide + " players per side · " + innings.totalOvers + " overs";
  $("quickScoreText").textContent = summary.totalRuns + "/" + summary.wickets;
  $("quickOversText").textContent = summary.oversDisplay + " / " + innings.totalOvers + " OVERS";
  $("quickRunRate").textContent = "CRR " + summary.runRate.toFixed(2);
  $("quickWickets").textContent = String(summary.wickets);
  $("quickExtras").textContent = String(summary.extras);
  $("quickLegalBalls").textContent = String(summary.legalBalls);
  $("quickOverCount").textContent = groups.length + (groups.length === 1 ? " over" : " overs");

  const status = $("quickInningsStatus");
  status.textContent = innings.completed ? "INNINGS COMPLETE" : "LIVE INNINGS";
  status.classList.toggle("is-complete", innings.completed);

  const completion = $("quickCompletionMessage");
  if (innings.completed) {
    const message = innings.completionReason === "all-out" ? "All out — innings complete." :
      innings.completionReason === "overs-complete" ? "Over limit reached — innings complete." :
      "Innings ended manually.";
    completion.textContent = message;
    completion.classList.remove("hidden");
  } else {
    completion.classList.add("hidden");
  }

  document.querySelectorAll(".quick-score-key, .quick-extra-key").forEach(button => {
    button.disabled = innings.completed;
  });
  $("quickUndoBtn").disabled = innings.balls.length === 0;
  $("quickEndInningsBtn").disabled = innings.completed || innings.balls.length === 0;
  renderExtraSelection();
  renderOvers(groups, innings.completed);
  renderFullscreenSummary(summary, groups);
  showScoreError("");
}

async function openFullscreenScorecard() {
  const overlay = $("quickFullscreenCard");
  overlay.classList.remove("hidden");
  document.body.classList.add("quick-scorecard-open");
  $("quickFullscreenCloseBtn").focus();
  if (typeof overlay.requestFullscreen === "function" && !document.fullscreenElement) {
    try {
      await overlay.requestFullscreen();
    } catch {
      // The fixed-position overlay remains full-screen when the browser API is unavailable.
    }
  }
}

async function closeFullscreenScorecard() {
  $("quickFullscreenCard").classList.add("hidden");
  document.body.classList.remove("quick-scorecard-open");
  if (document.fullscreenElement && typeof document.exitFullscreen === "function") {
    try {
      await document.exitFullscreen();
    } catch {
      // The overlay is already hidden; browser fullscreen exit is optional.
    }
  }
}

$("quickSetupForm").addEventListener("submit", startNewInnings);
$("quickRunPad").addEventListener("click", event => {
  const button = event.target.closest("button[data-kind]");
  if (!button || button.disabled) return;
  const kind = button.dataset.kind;
  const runs = button.dataset.runs === undefined ? 0 : Number(button.dataset.runs);
  if (kind === "wicket") {
    clearPendingExtra();
    addDelivery("wicket", 0);
    return;
  }
  addDelivery(pendingExtraKind || "run", runs);
});
document.querySelector(".quick-extras-pad").addEventListener("click", event => {
  const button = event.target.closest("button[data-extra]");
  if (!button || button.disabled) return;
  setPendingExtra(button.dataset.extra);
});
$("quickCancelExtraBtn").addEventListener("click", clearPendingExtra);
$("quickUndoBtn").addEventListener("click", undoDelivery);
$("quickEndInningsBtn").addEventListener("click", finishInnings);
$("quickNewSheetBtn").addEventListener("click", startAnotherSheet);
$("quickPrintBtn").addEventListener("click", () => window.print());
$("quickFullscreenOpenBtn").addEventListener("click", openFullscreenScorecard);
$("quickFullscreenCloseBtn").addEventListener("click", closeFullscreenScorecard);
$("quickFullscreenPrintBtn").addEventListener("click", () => window.print());
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !$("quickFullscreenCard").classList.contains("hidden")) {
    closeFullscreenScorecard();
  }
});
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement && $("quickFullscreenCard").classList.contains("hidden")) {
    document.body.classList.remove("quick-scorecard-open");
  }
});

if (innings) {
  $("quickPlayersPerSide").value = String(innings.playersPerSide);
  $("quickOversLimit").value = String(innings.totalOvers);
}
render();
