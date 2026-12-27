// Tournament table ("Kept on average") regression tests.
//
// Run with:  node --test tests/tournament-table.test.mjs
//
// The game ships as a single bundled index.html with no build step, so
// these tests pull the shipped rows() function straight out of index.html
// and run it against fixture results. That way the test fails if the
// bundled calculation ever drifts from the behaviour asserted here,
// instead of testing a copy of the logic that can silently diverge.
//
// Regression being guarded: in a round robin, the final used to count
// toward each finalist's games-played denominator (n) but not toward
// their total kept (low), so both finalists' "Kept on average" fell by
// a factor of 3/4 after the final (e.g. 80% -> 60%) even when the
// winner kept most of its ship. The final now counts in both.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, "..", "index.html"), "utf8");

// Extract `o.rows = function (e) { ... };` exactly as shipped.
const start = html.indexOf("o.rows=function");
const end = html.indexOf("o.table=o.rows", start);
assert.ok(start >= 0 && end > start, "rows() not found in index.html");
const rowsSource = html.slice(start, end);

function loadRows() {
  const o = { faction: (_tourney, id) => ({ name: id }) };
  // rowsSource is the assignment `o.rows=function(e){...};`
  new Function("o", rowsSource)(o);
  assert.equal(typeof o.rows, "function");
  return o.rows;
}

const rows = loadRows();

// One match, one game. lowA/lowB are each side's lowest hull fraction
// (the "kept" figure), winnerSide is 0 for a, 1 for b.
function match(side, a, b, winnerSide, lowA, lowB) {
  return {
    side,
    a,
    b,
    winner: winnerSide ? b : a,
    loser: winnerSide ? a : b,
    games: [{ result: { winner: winnerSide, low: [lowA, lowB] } }],
  };
}

function tourney(order, matches) {
  return { order, settings: { mode: "robin" }, matches };
}

function byId(table) {
  return Object.fromEntries(table.map((r) => [r.id, r]));
}

// Fixture transcribed from a real round-robin export
// (round-robin-results.csv): 4 factions, 3 group days, then a final
// Meat Boys vs WAAAAAAGH which WAAAAAAGH won keeping 100% of its ship.
const GROUP = [
  match("table", "crown", "meat", 1, 0.0, 0.889),
  match("table", "navy", "waaagh", 1, 0.0, 0.92),
  match("table", "waaagh", "crown", 0, 0.439, 0.0),
  match("table", "navy", "meat", 1, 0.0, 0.919),
  match("table", "crown", "navy", 1, 0.0, 0.493),
  match("table", "waaagh", "meat", 1, 0.0, 0.803),
];
const FINAL = match("final", "meat", "waaagh", 1, 0.0, 1.0);
const ORDER = ["crown", "meat", "navy", "waaagh"];

test("group-stage kept-on-average matches the export", () => {
  const t = byId(rows(tourney(ORDER, GROUP)));
  assert.equal(t.meat.low, 0.87); // (88.9 + 91.9 + 80.3) / 3
  assert.equal(t.waaagh.low, 0.453); // (92.0 + 43.9 + 0) / 3
  assert.equal(t.navy.low, 0.164); // (0 + 0 + 49.3) / 3
  assert.equal(t.crown.low, 0);
  for (const id of ORDER) assert.equal(t[id].n, 3, `${id} games counted`);
});

test("final counts toward kept-on-average for both finalists", () => {
  const before = byId(rows(tourney(ORDER, GROUP)));
  const after = byId(rows(tourney(ORDER, [...GROUP, FINAL])));

  // Winner kept 100% in the final, so its average must rise, not fall
  // by 3/4 to 0.34 as it did before the fix.
  assert.equal(after.waaagh.low, 0.59); // (92.0 + 43.9 + 0 + 100) / 4
  assert.ok(after.waaagh.low > before.waaagh.low);

  // Loser kept 0% in the final, so its average falls to the true mean.
  assert.equal(after.meat.low, 0.653); // (88.9 + 91.9 + 80.3 + 0) / 4

  assert.equal(after.meat.n, 4);
  assert.equal(after.waaagh.n, 4);

  // Non-finalists are untouched by the final.
  assert.equal(after.navy.low, before.navy.low);
  assert.equal(after.crown.low, before.crown.low);
  assert.equal(after.navy.n, 3);
});

test("80% average winning the final keeping 90% rises, not drops to 60%", () => {
  // The originally reported case, in miniature.
  const matches = [
    match("table", "navy", "x", 0, 0.8, 0.1),
    match("table", "navy", "y", 0, 0.8, 0.1),
    match("table", "navy", "z", 0, 0.8, 0.1),
    match("table", "x", "y", 0, 0.5, 0.5),
    match("table", "x", "z", 0, 0.5, 0.5),
    match("table", "y", "z", 0, 0.5, 0.5),
    match("final", "navy", "x", 0, 0.9, 0.0),
  ];
  const t = byId(rows(tourney(["navy", "x", "y", "z"], matches)));
  assert.equal(t.navy.low, 0.825); // (80 + 80 + 80 + 90) / 4, not 240 / 4
  assert.equal(t.navy.n, 4);
});

test("kept-on-average is always the mean of every counted game", () => {
  // Invariant guard for stat bugs of this shape generally: for every
  // faction, low * n must reconstruct the sum of that faction's kept
  // fractions across all games in the fixture, final included.
  const matches = [...GROUP, FINAL];
  const sums = Object.fromEntries(ORDER.map((id) => [id, 0]));
  const counts = Object.fromEntries(ORDER.map((id) => [id, 0]));
  for (const m of matches) {
    for (const [side, id] of [[0, m.a], [1, m.b]]) {
      sums[id] += m.games[0].result.low[side];
      counts[id] += 1;
    }
  }
  const t = byId(rows(tourney(ORDER, matches)));
  for (const id of ORDER) {
    assert.equal(t[id].n, counts[id], `${id} denominator`);
    assert.ok(
      Math.abs(t[id].low * t[id].n - sums[id]) < 0.002,
      `${id}: low*n=${t[id].low * t[id].n} should equal kept sum ${sums[id]}`,
    );
  }
});

test("round-robin Won/Lost still count group games only", () => {
  // Including the final in the average must not change league W/L.
  const after = byId(rows(tourney(ORDER, [...GROUP, FINAL])));
  assert.deepEqual([after.meat.w, after.meat.l], [3, 0]);
  assert.deepEqual([after.waaagh.w, after.waaagh.l], [2, 1]);
  assert.deepEqual([after.navy.w, after.navy.l], [1, 2]);
  assert.deepEqual([after.crown.w, after.crown.l], [0, 3]);
});
