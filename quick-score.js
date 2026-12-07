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

function loadSavedInnings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    if (saved?.version !== 1 || !Array.isArray(saved.balls)) return null;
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

function startNewInnings(event) {
  event.preventDefault();
  showSetupError("");
  const players = Number($("quickPlayersPerSide").value);
  const overs = Number($("quickOversLimit").value);
  if (innings && !window.confirm("Start a new quick score sheet? The current sheet on this browser will be replaced.")) return;
  try {
    innings = createQuickInnings(players, overs);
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
    persistInnings();
    render();
  } catch (error) {
    showScoreError(error.message);
  }
}

function undoDelivery() {
  if (!innings || !innings.balls.length) return;
  innings = undoLastDelivery(innings);
  persistInnings();
  render();
}

function finishInnings() {
  if (!innings || innings.completed || !innings.balls.length) return;
  if (!window.confirm("End this innings now? You can still undo the last delivery afterwards.")) return;
  innings = endInnings(innings);
  persistInnings();
  render();
}

function startAnotherSheet() {
  if (innings && !window.confirm("Start a new sheet? This will replace the saved quick score on this browser.")) return;
  const players = innings?.playersPerSide || Number($("quickPlayersPerSide").value) || 11;
  const overs = innings?.totalOvers || Number($("quickOversLimit").value) || 10;
  innings = null;
  persistInnings();
  $("quickPlayersPerSide").value = String(players);
  $("quickOversLimit").value = String(overs);
  showScoreError("");
  showSetupError("");
  render();
}

function renderOvers(groups, completed) {
  const target = $("quickOverList");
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
      const label = ball.kind === "wide" ? "WD+1" :
        ball.kind === "no-ball" ? "NB+1" :
        ball.kind === "bye" ? "B+1" :
        ball.kind === "leg-bye" ? "LB+1" : ball.notation;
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

function render() {
  const setup = $("quickSetupView");
  const score = $("quickScoreView");
  if (!innings) {
    setup.classList.remove("hidden");
    score.classList.add("hidden");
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
  renderOvers(groups, innings.completed);
  showScoreError("");
}

$("quickSetupForm").addEventListener("submit", startNewInnings);
$("quickRunPad").addEventListener("click", event => {
  const button = event.target.closest("button[data-kind]");
  if (!button || button.disabled) return;
  const kind = button.dataset.kind;
  const runs = button.dataset.runs === undefined ? 0 : Number(button.dataset.runs);
  addDelivery(kind, runs);
});
$("quickRunPad").addEventListener("keydown", () => {});
document.querySelector(".quick-extras-pad").addEventListener("click", event => {
  const button = event.target.closest("button[data-kind]");
  if (!button || button.disabled) return;
  addDelivery(button.dataset.kind, 0);
});
$("quickUndoBtn").addEventListener("click", undoDelivery);
$("quickEndInningsBtn").addEventListener("click", finishInnings);
$("quickNewSheetBtn").addEventListener("click", startAnotherSheet);
$("quickPrintBtn").addEventListener("click", () => window.print());

if (innings) {
  $("quickPlayersPerSide").value = String(innings.playersPerSide);
  $("quickOversLimit").value = String(innings.totalOvers);
}
render();
