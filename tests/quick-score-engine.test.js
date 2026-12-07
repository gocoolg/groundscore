import test from "node:test";
import assert from "node:assert/strict";
import {
  createQuickInnings, endInnings, getChaseProgress, getDeliveryDisplayNotation, getInningsSummary,
  getMatchResult, getOversNewestFirst, getScoreCelebrationEvents, groupOvers, recordDelivery, undoLastDelivery
} from "../js/quick-score-engine.js";

test("creates validated innings and supports an optional chase target", () => {
  const innings = createQuickInnings(8, 12);
  assert.equal(innings.playersPerSide, 8);
  assert.equal(innings.totalOvers, 12);
  assert.equal(innings.target, null);
  assert.equal(createQuickInnings(8, 12, 75).target, 75);
  assert.equal(createQuickInnings(1, 10).playersPerSide, 1);
  assert.throws(() => createQuickInnings(0, 10), /Players per side/);
  assert.throws(() => createQuickInnings(11, 51), /Overs/);
  assert.throws(() => createQuickInnings(11, 10, 0), /target/);
});

test("allows one player to bat alone until their wicket or the overs finish", () => {
  let innings = createQuickInnings(1, 2);
  assert.equal(innings.completed, false);
  innings = recordDelivery(innings, "run", 4);
  innings = recordDelivery(innings, "run", 2);
  assert.equal(getInningsSummary(innings).totalRuns, 6);
  assert.equal(getInningsSummary(innings).wickets, 0);
  assert.equal(innings.completed, false);

  innings = recordDelivery(innings, "wicket");
  assert.equal(innings.completed, true);
  assert.equal(innings.completionReason, "all-out");
  assert.equal(getInningsSummary(innings).wickets, 1);
  assert.equal(getInningsSummary(innings).legalBalls, 3);
});

test("a one-player chase can reach the target and wins with the batter unbeaten", () => {
  let chase = createQuickInnings(1, 2, 5);
  chase = recordDelivery(chase, "run", 4);
  chase = recordDelivery(chase, "run", 1);
  assert.equal(chase.completed, true);
  assert.equal(chase.completionReason, "target-reached");
  assert.equal(getMatchResult({
    playersPerSide: 1,
    innings1: createQuickInnings(1, 2),
    innings2: chase,
    target: 5
  }), "Chasing side won with the last batter unbeaten");
});

test("a one-player innings also ends on a wicket delivered with a wide or no-ball", () => {
  let wide = createQuickInnings(1, 2);
  wide = recordDelivery(wide, "wide", 0, { wicket: true });
  assert.equal(wide.completed, true);
  assert.equal(wide.completionReason, "all-out");
  assert.equal(getInningsSummary(wide).wickets, 1);
  assert.equal(getInningsSummary(wide).legalBalls, 0);

  let noBall = createQuickInnings(1, 2);
  noBall = recordDelivery(noBall, "no-ball", 0, { wicket: true });
  assert.equal(noBall.completed, true);
  assert.equal(noBall.completionReason, "all-out");
  assert.equal(getInningsSummary(noBall).wickets, 1);
  assert.equal(getInningsSummary(noBall).legalBalls, 0);
});

test("groups six legal balls into an over and starts the next over", () => {
  let innings = createQuickInnings(11, 2);
  for (let i = 0; i < 6; i++) innings = recordDelivery(innings, "run", 1);
  innings = recordDelivery(innings, "run", 4);
  const groups = groupOvers(innings);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].runs, 6);
  assert.equal(groups[0].complete, true);
  assert.equal(groups[1].overNumber, 2);
  assert.equal(groups[1].runs, 4);
});

test("wide and no-ball selected runs add one penalty and remain illegal", () => {
  let innings = createQuickInnings(11, 2);
  innings = recordDelivery(innings, "wide", 4);
  innings = recordDelivery(innings, "no-ball", 6);
  const summary = getInningsSummary(innings);
  assert.deepEqual(innings.balls.map(ball => ball.notation), ["WD+4", "NB+6"]);
  assert.equal(innings.balls[0].runs, 5);
  assert.equal(innings.balls[0].extraRuns, 5);
  assert.equal(innings.balls[1].runs, 7);
  assert.equal(innings.balls[1].extraRuns, 1);
  assert.equal(innings.balls[1].runsOffBat, 6);
  assert.equal(summary.totalRuns, 12);
  assert.equal(summary.extras, 6);
  assert.equal(summary.legalBalls, 0);
});

test("records wide plus wicket as one penalty run, a wicket and an illegal delivery", () => {
  let innings = createQuickInnings(11, 2);
  innings = recordDelivery(innings, "wide", 0, { wicket: true });
  const summary = getInningsSummary(innings);
  assert.equal(innings.balls[0].notation, "WD+W");
  assert.equal(innings.balls[0].runs, 1);
  assert.equal(innings.balls[0].extraRuns, 1);
  assert.equal(innings.balls[0].isWicket, true);
  assert.equal(innings.balls[0].isLegal, false);
  assert.equal(summary.wickets, 1);
  assert.equal(summary.totalRuns, 1);
  assert.equal(summary.legalBalls, 0);
  assert.equal(groupOvers(innings)[0].wickets, 1);
});

test("records no-ball plus wicket as one penalty run, a wicket and an illegal delivery", () => {
  let innings = createQuickInnings(11, 2);
  innings = recordDelivery(innings, "no-ball", 0, { wicket: true });
  const summary = getInningsSummary(innings);
  assert.equal(innings.balls[0].notation, "NB+W");
  assert.equal(innings.balls[0].runs, 1);
  assert.equal(innings.balls[0].extraRuns, 1);
  assert.equal(innings.balls[0].isWicket, true);
  assert.equal(innings.balls[0].isLegal, false);
  assert.equal(summary.wickets, 1);
  assert.equal(summary.totalRuns, 1);
  assert.equal(summary.legalBalls, 0);
  assert.equal(groupOvers(innings)[0].wickets, 1);
});

test("wide and no-ball can be recorded with zero completed runs", () => {
  let innings = createQuickInnings(11, 1);
  innings = recordDelivery(innings, "wide", 0);
  innings = recordDelivery(innings, "no-ball", 0);
  assert.deepEqual(innings.balls.map(ball => ball.notation), ["WD+0", "NB+0"]);
  assert.equal(getInningsSummary(innings).totalRuns, 2);
});

test("calculates target, runs required, balls remaining and required rate", () => {
  let chase = createQuickInnings(11, 8, 101);
  chase = recordDelivery(chase, "run", 4);
  chase = recordDelivery(chase, "no-ball", 2);
  const progress = getChaseProgress(chase, 101);
  assert.equal(progress.target, 101);
  assert.equal(progress.runsRequired, 94);
  assert.equal(progress.ballsRemaining, 47);
  assert.equal(progress.requiredRunRate, 12);
  assert.equal(progress.reached, false);
});

test("chase target completes the innings immediately", () => {
  let chase = createQuickInnings(11, 8, 6);
  chase = recordDelivery(chase, "run", 4);
  chase = recordDelivery(chase, "no-ball", 0);
  chase = recordDelivery(chase, "run", 1);
  assert.equal(chase.completed, true);
  assert.equal(chase.completionReason, "target-reached");
  assert.equal(getInningsSummary(chase).totalRuns, 6);
  assert.throws(() => recordDelivery(chase, "run", 1), /ended/);
});

test("second innings completes when all out or overs expire", () => {
  let allOut = createQuickInnings(3, 5, 50);
  allOut = recordDelivery(allOut, "wicket");
  allOut = recordDelivery(allOut, "wicket");
  assert.equal(allOut.completed, false, "the last batter can continue alone");
  allOut = recordDelivery(allOut, "run", 2);
  assert.equal(allOut.completed, false);
  allOut = recordDelivery(allOut, "wicket");
  assert.equal(allOut.completionReason, "all-out");
  let overs = createQuickInnings(11, 1, 50);
  for (let i = 0; i < 6; i++) overs = recordDelivery(overs, "run", 0);
  assert.equal(overs.completionReason, "overs-complete");
  assert.equal(getChaseProgress(overs, 50).ballsRemaining, 0);
  assert.equal(getChaseProgress(overs, 50).requiredRunRate, null);
});

test("calculates results for chase wins, first innings wins and ties", () => {
  let first = createQuickInnings(11, 2);
  first = recordDelivery(first, "run", 4);
  first = endInnings(first);
  let win = createQuickInnings(11, 2, 5);
  win = recordDelivery(win, "run", 4);
  win = recordDelivery(win, "run", 1);
  assert.equal(getMatchResult({ innings1:first, innings2:win, target:5, playersPerSide:11 }), "Chasing side won by 10 wickets");
  let loss = createQuickInnings(11, 2, 5);
  loss = recordDelivery(loss, "run", 2);
  assert.equal(getMatchResult({ innings1:first, innings2:loss, target:5, playersPerSide:11 }), "First innings side won by 2 runs");
  let tie = createQuickInnings(11, 2, 5);
  tie = recordDelivery(tie, "run", 4);
  assert.equal(getMatchResult({ innings1:first, innings2:tie, target:5, playersPerSide:11 }), "Match tied");
});

test("uses singular run wording for a one-run win and plural for larger margins", () => {
  let first = createQuickInnings(11, 2);
  first = recordDelivery(first, "run", 4);
  first = recordDelivery(first, "run", 3);
  first = endInnings(first);

  let oneRunChase = createQuickInnings(11, 2, 8);
  oneRunChase = recordDelivery(oneRunChase, "run", 6);
  assert.equal(
    getMatchResult({ innings1: first, innings2: oneRunChase, target: 8, playersPerSide: 11 }),
    "First innings side won by 1 run"
  );

  let twoRunChase = createQuickInnings(11, 2, 8);
  twoRunChase = recordDelivery(twoRunChase, "run", 4);
  twoRunChase = recordDelivery(twoRunChase, "run", 1);
  assert.equal(
    getMatchResult({ innings1: first, innings2: twoRunChase, target: 8, playersPerSide: 11 }),
    "First innings side won by 2 runs"
  );
});

test("undo removes the last delivery and recalculates innings completion", () => {
  let innings = createQuickInnings(11, 1);
  for (let i = 0; i < 6; i++) innings = recordDelivery(innings, "run", 1);
  assert.equal(innings.completed, true);
  innings = undoLastDelivery(innings);
  assert.equal(innings.completed, false);
  assert.equal(getInningsSummary(innings).legalBalls, 5);
  assert.equal(getInningsSummary(innings).totalRuns, 5);
});

test("undo after a combined wide/no-ball wicket removes the wicket and penalty together", () => {
  let innings = createQuickInnings(11, 1);
  innings = recordDelivery(innings, "no-ball", 0, { wicket: true });
  innings = undoLastDelivery(innings);
  assert.equal(innings.balls.length, 0);
  assert.equal(getInningsSummary(innings).wickets, 0);
  assert.equal(getInningsSummary(innings).totalRuns, 0);
});

test("combined extra wickets can end the innings when the side is all out", () => {
  let innings = createQuickInnings(2, 5);
  innings = recordDelivery(innings, "wide", 0, { wicket: true });
  assert.equal(innings.completed, false, "one remaining player can continue alone");
  innings = recordDelivery(innings, "no-ball", 0, { wicket: true });
  assert.equal(innings.completed, true);
  assert.equal(innings.completionReason, "all-out");
  assert.equal(getInningsSummary(innings).legalBalls, 0);
});

test("manual end requires a delivery and can be reopened with undo", () => {
  const empty = createQuickInnings(11, 10);
  assert.throws(() => endInnings(empty), /at least one delivery/);
  let innings = recordDelivery(empty, "run", 2);
  innings = endInnings(innings);
  assert.equal(innings.completionReason, "manual");
  innings = undoLastDelivery(innings);
  assert.equal(innings.completed, false);
  assert.equal(innings.balls.length, 0);
});

test("combined wicket deliveries always display wicket notation even when saved text is stale", () => {
  assert.equal(getDeliveryDisplayNotation({kind:"wide",notation:"WD+0",isWicket:true}), "WD+W");
  assert.equal(getDeliveryDisplayNotation({kind:"no-ball",notation:"NB+0",isWicket:true}), "NB+W");
  assert.equal(getDeliveryDisplayNotation({kind:"wide",notation:"WD+4",isWicket:false}), "WD+4");
  assert.equal(getDeliveryDisplayNotation({kind:"wicket",notation:"W",isWicket:true}), "W");
});

test("three-player side can continue scoring after two wickets have fallen", () => {
  let innings = createQuickInnings(3, 2);
  innings = recordDelivery(innings, "wicket");
  innings = recordDelivery(innings, "wicket");
  assert.equal(getInningsSummary(innings).wickets, 2);
  assert.equal(innings.completed, false);
  innings = recordDelivery(innings, "run", 4);
  assert.equal(getInningsSummary(innings).totalRuns, 4);
  assert.equal(innings.completed, false);
  innings = recordDelivery(innings, "wicket");
  assert.equal(innings.completed, true);
  assert.equal(innings.completionReason, "all-out");
});

test("three-player side can chase the target with its last batter unbeaten", () => {
  let first = createQuickInnings(3, 2);
  first = recordDelivery(first, "run", 4);
  first = endInnings(first);
  let chase = createQuickInnings(3, 2, 5);
  chase = recordDelivery(chase, "wicket");
  chase = recordDelivery(chase, "wicket");
  assert.equal(chase.completed, false);
  chase = recordDelivery(chase, "run", 4);
  chase = recordDelivery(chase, "run", 1);
  assert.equal(chase.completed, true);
  assert.equal(getMatchResult({playersPerSide:3,innings1:first,innings2:chase,target:5}), "Chasing side won with the last batter unbeaten");
});

test("score celebrations trigger for fours, sixes and wickets", () => {
  let innings = createQuickInnings(11, 3);
  let next = recordDelivery(innings, "run", 4);
  assert.deepEqual(getScoreCelebrationEvents(innings, next), ["four"]);

  innings = next;
  next = recordDelivery(innings, "run", 6);
  assert.deepEqual(getScoreCelebrationEvents(innings, next), ["six"]);

  innings = next;
  next = recordDelivery(innings, "wicket");
  assert.deepEqual(getScoreCelebrationEvents(innings, next), ["wicket"]);
});

test("score celebrations show a wicket for wide plus wicket and no-ball plus wicket", () => {
  let innings = createQuickInnings(11, 2);
  let next = recordDelivery(innings, "wide", 0, { wicket: true });
  assert.deepEqual(getScoreCelebrationEvents(innings, next), ["wicket"]);

  innings = createQuickInnings(11, 2);
  next = recordDelivery(innings, "no-ball", 0, { wicket: true });
  assert.deepEqual(getScoreCelebrationEvents(innings, next), ["wicket"]);
});

test("over celebration triggers only after six legal balls, not wides or no-balls", () => {
  let innings = createQuickInnings(11, 2);
  for (let ball = 0; ball < 5; ball += 1) {
    const next = recordDelivery(innings, "run", 1);
    assert.deepEqual(getScoreCelebrationEvents(innings, next), []);
    innings = next;
  }
  let next = recordDelivery(innings, "wide", 0);
  assert.deepEqual(getScoreCelebrationEvents(innings, next), []);
  innings = next;
  next = recordDelivery(innings, "run", 1);
  assert.deepEqual(getScoreCelebrationEvents(innings, next), ["over"]);
});

test("a boundary or wicket on the sixth legal ball queues its event before over complete", () => {
  let innings = createQuickInnings(11, 2);
  for (let ball = 0; ball < 5; ball += 1) innings = recordDelivery(innings, "run", 0);
  let next = recordDelivery(innings, "run", 4);
  assert.deepEqual(getScoreCelebrationEvents(innings, next), ["four", "over"]);

  innings = createQuickInnings(11, 2);
  for (let ball = 0; ball < 5; ball += 1) innings = recordDelivery(innings, "run", 0);
  next = recordDelivery(innings, "wicket");
  assert.deepEqual(getScoreCelebrationEvents(innings, next), ["wicket", "over"]);
});

test("a six from the bat on a no-ball celebrates six but a wide run does not celebrate a boundary", () => {
  let innings = createQuickInnings(11, 2);
  let next = recordDelivery(innings, "no-ball", 6);
  assert.deepEqual(getScoreCelebrationEvents(innings, next), ["six"]);

  innings = createQuickInnings(11, 2);
  next = recordDelivery(innings, "wide", 4);
  assert.deepEqual(getScoreCelebrationEvents(innings, next), []);
});

test("shows newest over first while preserving ball order and chronological numbering", () => {
  let innings = createQuickInnings(11, 4);
  for (let ball = 0; ball < 18; ball += 1) {
    innings = recordDelivery(innings, "run", ball % 7 === 0 ? 4 : 1);
  }

  const chronological = groupOvers(innings);
  const display = getOversNewestFirst(innings);
  assert.deepEqual(display.map(over => over.overNumber), [3, 2, 1]);
  assert.deepEqual(display.map(over => over.runs), chronological.slice().reverse().map(over => over.runs));
  assert.deepEqual(display[0].balls, chronological[2].balls);
  assert.deepEqual(display[2].balls, chronological[0].balls);
});

test("the current partial over appears first in newest-first display", () => {
  let innings = createQuickInnings(11, 3);
  for (let ball = 0; ball < 6; ball += 1) innings = recordDelivery(innings, "run", 1);
  innings = recordDelivery(innings, "run", 4);

  const display = getOversNewestFirst(innings);
  assert.equal(display[0].overNumber, 2);
  assert.equal(display[0].legalBalls, 1);
  assert.equal(display[1].overNumber, 1);
  assert.equal(display[1].legalBalls, 6);
});
