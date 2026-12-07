import test from "node:test";
import assert from "node:assert/strict";
import {
  createQuickInnings,
  endInnings,
  getInningsSummary,
  groupOvers,
  recordDelivery,
  undoLastDelivery
} from "../js/quick-score-engine.js";

test("creates an innings with validated player and over settings", () => {
  const innings = createQuickInnings(8, 12);
  assert.equal(innings.playersPerSide, 8);
  assert.equal(innings.totalOvers, 12);
  assert.equal(innings.balls.length, 0);
  assert.throws(() => createQuickInnings(1, 10), /Players per side/);
  assert.throws(() => createQuickInnings(11, 51), /Overs/);
});

test("groups six legal balls into an over and starts the next over", () => {
  let innings = createQuickInnings(11, 2);
  for (let i = 0; i < 6; i += 1) innings = recordDelivery(innings, "run", 1);
  innings = recordDelivery(innings, "run", 4);
  const groups = groupOvers(innings);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].runs, 6);
  assert.equal(groups[0].complete, true);
  assert.equal(groups[1].overNumber, 2);
  assert.equal(groups[1].runs, 4);
});

test("wide with selected completed runs adds the wide penalty and displays WD notation", () => {
  let innings = createQuickInnings(11, 2);
  innings = recordDelivery(innings, "wide", 4);
  const summary = getInningsSummary(innings);
  const delivery = innings.balls[0];
  assert.equal(delivery.runs, 5);
  assert.equal(delivery.extraRuns, 5);
  assert.equal(delivery.completedRuns, 4);
  assert.equal(delivery.notation, "WD+4");
  assert.equal(summary.totalRuns, 5);
  assert.equal(summary.extras, 5);
  assert.equal(summary.legalBalls, 0);
  assert.equal(groupOvers(innings)[0].runs, 5);
});

test("no-ball with selected runs adds one penalty run, keeps the ball illegal and displays NB notation", () => {
  let innings = createQuickInnings(11, 2);
  innings = recordDelivery(innings, "no-ball", 6);
  const summary = getInningsSummary(innings);
  const delivery = innings.balls[0];
  assert.equal(delivery.runs, 7);
  assert.equal(delivery.extraRuns, 1);
  assert.equal(delivery.runsOffBat, 6);
  assert.equal(delivery.completedRuns, 6);
  assert.equal(delivery.notation, "NB+6");
  assert.equal(summary.totalRuns, 7);
  assert.equal(summary.extras, 1);
  assert.equal(summary.legalBalls, 0);
  assert.equal(groupOvers(innings)[0].runs, 7);
});

test("wide and no-ball with zero completed runs are recorded as +0", () => {
  let innings = createQuickInnings(11, 1);
  innings = recordDelivery(innings, "wide", 0);
  innings = recordDelivery(innings, "no-ball", 0);
  assert.deepEqual(innings.balls.map(ball => ball.notation), ["WD+0", "NB+0"]);
  assert.equal(getInningsSummary(innings).totalRuns, 2);
});

test("rejects invalid delivery types, including removed bye shortcuts", () => {
  const innings = createQuickInnings(11, 1);
  assert.throws(() => recordDelivery(innings, "bye", 1), /valid delivery type/);
  assert.throws(() => recordDelivery(innings, "no-ball", 5), /Runs must be/);
  assert.throws(() => recordDelivery(innings, "wide", -1), /Runs must be/);
});

test("innings ends automatically at the over limit or when all out", () => {
  let byOvers = createQuickInnings(11, 1);
  for (let i = 0; i < 6; i += 1) byOvers = recordDelivery(byOvers, "run", 0);
  assert.equal(byOvers.completed, true);
  assert.equal(byOvers.completionReason, "overs-complete");
  assert.throws(() => recordDelivery(byOvers, "run", 1), /ended/);

  let allOut = createQuickInnings(3, 5);
  allOut = recordDelivery(allOut, "wicket");
  allOut = recordDelivery(allOut, "wicket");
  assert.equal(allOut.completed, true);
  assert.equal(allOut.completionReason, "all-out");
});

test("undo removes the last delivery and recalculates innings completion", () => {
  let innings = createQuickInnings(11, 1);
  for (let i = 0; i < 6; i += 1) innings = recordDelivery(innings, "run", 1);
  assert.equal(innings.completed, true);
  innings = undoLastDelivery(innings);
  assert.equal(innings.completed, false);
  assert.equal(getInningsSummary(innings).legalBalls, 5);
  assert.equal(getInningsSummary(innings).totalRuns, 5);
});

test("undo after a wide or no-ball removes the full penalty and additional runs", () => {
  let innings = createQuickInnings(11, 1);
  innings = recordDelivery(innings, "no-ball", 4);
  innings = undoLastDelivery(innings);
  assert.equal(innings.balls.length, 0);
  assert.equal(getInningsSummary(innings).totalRuns, 0);
  assert.equal(getInningsSummary(innings).extras, 0);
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
