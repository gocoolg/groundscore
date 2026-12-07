const DELIVERY_INFO = {
  run: { legal: true },
  wicket: { legal: true },
  wide: { legal: false },
  "no-ball": { legal: false }
};
const VALID_RUNS = [0, 1, 2, 3, 4, 6];

export function createQuickInnings(playersPerSide, overs, target = null) {
  const players = Number(playersPerSide);
  const limit = Number(overs);
  if (!Number.isInteger(players) || players < 1 || players > 15) throw new Error("Players per side must be between 1 and 15.");
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error("Overs must be between 1 and 50.");
  if (target !== null && (!Number.isInteger(Number(target)) || Number(target) < 1)) throw new Error("A chase target must be a positive whole number.");
  return {
    version: 2, playersPerSide: players, totalOvers: limit,
    target: target === null ? null : Number(target),
    balls: [], completed: false, completionReason: null, createdAt: new Date().toISOString()
  };
}

export function getInningsSummary(innings) {
  const balls = Array.isArray(innings?.balls) ? innings.balls : [];
  const totalRuns = balls.reduce((sum, ball) => sum + Number(ball.runs || 0), 0);
  const wickets = balls.filter(ball => ball.kind === "wicket" || ball.isWicket === true).length;
  const legalBalls = balls.filter(ball => ball.isLegal).length;
  const extras = balls.reduce((sum, ball) => sum + Number(ball.extraRuns || 0), 0);
  const overs = Math.floor(legalBalls / 6);
  const remainder = legalBalls % 6;
  const runRate = legalBalls ? totalRuns / (legalBalls / 6) : 0;
  return {
    totalRuns, wickets, legalBalls, extras, oversDisplay: overs + "." + remainder, runRate,
    maxLegalBalls: Number(innings?.totalOvers || 0) * 6
  };
}

export function getChaseProgress(innings, target) {
  const summary = getInningsSummary(innings);
  const runsRequired = Math.max(0, Number(target) - summary.totalRuns);
  const ballsRemaining = Math.max(0, summary.maxLegalBalls - summary.legalBalls);
  return {
    target: Number(target), runsRequired, ballsRemaining,
    requiredRunRate: ballsRemaining > 0 ? runsRequired * 6 / ballsRemaining : null,
    reached: runsRequired === 0
  };
}

export function getMatchResult(match) {
  if (!match?.innings1 || !match?.innings2) return null;
  const first = getInningsSummary(match.innings1);
  const second = getInningsSummary(match.innings2);
  const target = Number(match.target || first.totalRuns + 1);
  if (second.totalRuns >= target) {
    const playersPerSide = Number(match.playersPerSide || match.innings2.playersPerSide || 11);
    if (second.wickets >= playersPerSide - 1) return "Chasing side won with the last batter unbeaten";
    const wicketsRemaining = Math.max(0, playersPerSide - 1 - second.wickets);
    return "Chasing side won by " + wicketsRemaining + (wicketsRemaining === 1 ? " wicket" : " wickets");
  }
  if (second.totalRuns === first.totalRuns) return "Match tied";
  const runMargin = first.totalRuns - second.totalRuns;
  return "First innings side won by " + runMargin + (runMargin === 1 ? " run" : " runs");
}


export function getOversNewestFirst(innings) {
  return groupOvers(innings).slice().reverse();
}

export function getScoreCelebrationEvents(previousInnings, nextInnings) {
  if (!previousInnings || !nextInnings || !Array.isArray(nextInnings.balls) || !nextInnings.balls.length) return [];
  const previousSummary = getInningsSummary(previousInnings);
  const nextSummary = getInningsSummary(nextInnings);
  const delivery = nextInnings.balls[nextInnings.balls.length - 1];
  const events = [];

  if (delivery.isWicket === true || delivery.kind === "wicket") {
    events.push("wicket");
  } else if (Number(delivery.runsOffBat) === 6) {
    events.push("six");
  } else if (Number(delivery.runsOffBat) === 4) {
    events.push("four");
  }

  const previousOver = Math.floor(previousSummary.legalBalls / 6);
  const nextOver = Math.floor(nextSummary.legalBalls / 6);
  if (nextSummary.legalBalls > previousSummary.legalBalls &&
      nextOver > previousOver &&
      nextSummary.legalBalls % 6 === 0) {
    events.push("over");
  }

  return events;
}

export function getDeliveryDisplayNotation(ball) {
  if (ball?.kind === "wide" && ball.isWicket === true) return "WD+W";
  if (ball?.kind === "no-ball" && ball.isWicket === true) return "NB+W";
  if (ball?.kind === "wicket") return "W";
  if (ball?.notation) return String(ball.notation);
  if (ball?.kind === "wide") return "WD+0";
  if (ball?.kind === "no-ball") return "NB+0";
  return "—";
}

export function recordDelivery(innings, kind, runs = 0, options = {}) {
  if (!innings || innings.completed) throw new Error("This innings has ended.");
  const info = DELIVERY_INFO[kind];
  if (!info) throw new Error("Choose a valid delivery type.");
  const value = Number(runs);
  if (!Number.isInteger(value) || !VALID_RUNS.includes(value)) throw new Error("Runs must be 0, 1, 2, 3, 4 or 6.");
  const wicketOnExtra = options?.wicket === true;
  if (wicketOnExtra && kind !== "wide" && kind !== "no-ball") {
    throw new Error("A combined wicket can only be recorded with a wide or no-ball.");
  }

  let totalRuns = 0, extraRuns = 0, runsOffBat = 0, notation = "";
  if (kind === "run") {
    totalRuns = value; runsOffBat = value; notation = String(value);
  } else if (kind === "wicket") {
    if (value !== 0) throw new Error("A wicket delivery cannot include runs in Quick Score.");
    notation = "W";
  } else if (kind === "wide") {
    totalRuns = 1 + (wicketOnExtra ? 0 : value);
    extraRuns = totalRuns;
    notation = wicketOnExtra ? "WD+W" : "WD+" + value;
  } else if (kind === "no-ball") {
    totalRuns = 1 + (wicketOnExtra ? 0 : value);
    extraRuns = 1;
    runsOffBat = wicketOnExtra ? 0 : value;
    notation = wicketOnExtra ? "NB+W" : "NB+" + value;
  }

  const delivery = {
    kind, runs: totalRuns, extraRuns, runsOffBat,
    completedRuns: wicketOnExtra ? 0 : value,
    isLegal: info.legal,
    isWicket: kind === "wicket" || wicketOnExtra,
    notation
  };
  const next = { ...innings, balls: [...innings.balls, delivery] };
  const summary = getInningsSummary(next);
  if (next.target && summary.totalRuns >= Number(next.target)) {
    next.completed = true; next.completionReason = "target-reached";
  } else if (summary.wickets >= Number(innings.playersPerSide)) {
    next.completed = true; next.completionReason = "all-out";
  } else if (summary.legalBalls >= summary.maxLegalBalls) {
    next.completed = true; next.completionReason = "overs-complete";
  }
  return next;
}

export function endInnings(innings) {
  if (!innings || !innings.balls.length) throw new Error("Record at least one delivery before ending the innings.");
  return { ...innings, completed: true, completionReason: "manual" };
}

export function undoLastDelivery(innings) {
  if (!innings || !innings.balls.length) return innings;
  const next = { ...innings, balls: innings.balls.slice(0, -1), completed: false, completionReason: null };
  const summary = getInningsSummary(next);
  if (next.target && summary.totalRuns >= Number(next.target)) {
    next.completed = true; next.completionReason = "target-reached";
  } else if (summary.wickets >= Number(innings.playersPerSide)) {
    next.completed = true; next.completionReason = "all-out";
  } else if (summary.legalBalls >= summary.maxLegalBalls) {
    next.completed = true; next.completionReason = "overs-complete";
  }
  return next;
}

export function groupOvers(innings) {
  const groups = [];
  let deliveries = [];
  let legalInOver = 0;
  for (const delivery of Array.isArray(innings?.balls) ? innings.balls : []) {
    if (legalInOver >= 6) { groups.push(deliveries); deliveries = []; legalInOver = 0; }
    deliveries.push(delivery);
    if (delivery.isLegal) legalInOver += 1;
  }
  if (deliveries.length) groups.push(deliveries);
  return groups.map((overBalls, index) => ({
    overNumber: index + 1,
    balls: overBalls,
    runs: overBalls.reduce((sum, ball) => sum + Number(ball.runs || 0), 0),
    wickets: overBalls.filter(ball => ball.kind === "wicket" || ball.isWicket === true).length,
    legalBalls: overBalls.filter(ball => ball.isLegal).length,
    complete: overBalls.filter(ball => ball.isLegal).length === 6
  }));
}
