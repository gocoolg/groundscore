const DELIVERY_INFO = {
  run: { label: "", legal: true },
  wicket: { label: "W", legal: true },
  wide: { label: "WD", legal: false },
  "no-ball": { label: "NB", legal: false }
};

const VALID_RUNS = [0, 1, 2, 3, 4, 6];

export function createQuickInnings(playersPerSide, overs) {
  const players = Number(playersPerSide);
  const limit = Number(overs);
  if (!Number.isInteger(players) || players < 2 || players > 15) {
    throw new Error("Players per side must be between 2 and 15.");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new Error("Overs must be between 1 and 50.");
  }
  return {
    version: 1,
    playersPerSide: players,
    totalOvers: limit,
    balls: [],
    completed: false,
    completionReason: null,
    createdAt: new Date().toISOString()
  };
}

export function getInningsSummary(innings) {
  const balls = Array.isArray(innings?.balls) ? innings.balls : [];
  const totalRuns = balls.reduce((sum, ball) => sum + Number(ball.runs || 0), 0);
  const wickets = balls.filter(ball => ball.kind === "wicket").length;
  const legalBalls = balls.filter(ball => ball.isLegal).length;
  const extras = balls.reduce((sum, ball) => sum + Number(ball.extraRuns || 0), 0);
  const overs = Math.floor(legalBalls / 6);
  const remainder = legalBalls % 6;
  const runRate = legalBalls ? totalRuns / (legalBalls / 6) : 0;
  return {
    totalRuns,
    wickets,
    legalBalls,
    extras,
    oversDisplay: overs + "." + remainder,
    runRate,
    maxLegalBalls: Number(innings?.totalOvers || 0) * 6
  };
}

export function formatOvers(legalBalls) {
  const balls = Math.max(0, Number(legalBalls) || 0);
  return Math.floor(balls / 6) + "." + (balls % 6);
}

export function recordDelivery(innings, kind, runs = 0) {
  if (!innings || innings.completed) throw new Error("This innings has ended.");
  const info = DELIVERY_INFO[kind];
  if (!info) throw new Error("Choose a valid delivery type.");

  const value = Number(runs);
  if (!Number.isInteger(value) || !VALID_RUNS.includes(value)) {
    throw new Error("Runs must be 0, 1, 2, 3, 4 or 6.");
  }

  let totalRuns = 0;
  let extraRuns = 0;
  let runsOffBat = 0;
  let notation = "";

  if (kind === "run") {
    totalRuns = value;
    runsOffBat = value;
    notation = String(value);
  } else if (kind === "wicket") {
    if (value !== 0) throw new Error("A wicket delivery cannot include runs in Quick Score.");
    notation = "W";
  } else if (kind === "wide") {
    totalRuns = 1 + value;
    extraRuns = totalRuns;
    notation = "WD+" + value;
  } else if (kind === "no-ball") {
    totalRuns = 1 + value;
    extraRuns = 1;
    runsOffBat = value;
    notation = "NB+" + value;
  }

  const delivery = {
    kind,
    runs: totalRuns,
    extraRuns,
    runsOffBat,
    completedRuns: value,
    isLegal: info.legal,
    notation
  };
  const next = { ...innings, balls: [...innings.balls, delivery] };
  const summary = getInningsSummary(next);
  if (summary.wickets >= Math.max(1, innings.playersPerSide - 1)) {
    next.completed = true;
    next.completionReason = "all-out";
  } else if (summary.legalBalls >= summary.maxLegalBalls) {
    next.completed = true;
    next.completionReason = "overs-complete";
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
  if (summary.wickets >= Math.max(1, innings.playersPerSide - 1)) {
    next.completed = true;
    next.completionReason = "all-out";
  } else if (summary.legalBalls >= summary.maxLegalBalls) {
    next.completed = true;
    next.completionReason = "overs-complete";
  }
  return next;
}

export function groupOvers(innings) {
  const groups = [];
  let deliveries = [];
  let legalInOver = 0;
  const balls = Array.isArray(innings?.balls) ? innings.balls : [];

  for (const delivery of balls) {
    if (legalInOver >= 6) {
      groups.push(deliveries);
      deliveries = [];
      legalInOver = 0;
    }
    deliveries.push(delivery);
    if (delivery.isLegal) legalInOver += 1;
  }
  if (deliveries.length) groups.push(deliveries);

  return groups.map((overBalls, index) => {
    const runs = overBalls.reduce((sum, ball) => sum + Number(ball.runs || 0), 0);
    const wickets = overBalls.filter(ball => ball.kind === "wicket").length;
    const legalBalls = overBalls.filter(ball => ball.isLegal).length;
    return {
      overNumber: index + 1,
      balls: overBalls,
      runs,
      wickets,
      legalBalls,
      complete: legalBalls === 6
    };
  });
}
