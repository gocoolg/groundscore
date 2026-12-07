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

test("wide and no-ball add extras without using a legal ball", () => {
  let innings = createQuickInnings(11, 1);
  innings = recordDelivery(innings, "wide");
  innings = recordDelivery(innings, "no-ball");
  innings = recordDelivery(innings, "run", 2);
  const summary = getInningsSummary(innings);
  assert.equal(summary.totalRuns, 4);
  assert.equal(summary.extras, 2);
  assert.equal(summary.legalBalls, 1);
  assert.equal(summary.oversDisplay, "0.1");
  assert.equal(groupOvers(innings)[0].balls.length, 3);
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
