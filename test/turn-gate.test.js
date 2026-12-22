// Second suite review (12-21): a turn starts and ends once, whatever the GM does with the tracker.
import assert from "node:assert/strict";
import test from "node:test";
import { isNewTurn, forgetCombat } from "../scripts/turn-gate.js";

const fight = (id = "c") => {
    const combat = { id, started: true, round: 1, turn: 0, combatant: { id: "a" }, previous: null };
    const to = (round, turn, who, options = { direction: 1 }) => {
        combat.previous = { round: combat.round, turn: combat.turn, combatantId: combat.combatant.id };
        Object.assign(combat, { round, turn, combatant: { id: who } });
        return isNewTurn(combat, { round, turn }, options);
    };
    return { combat, to };
};

test("each turn counts once; stepping back, and forward again over it, does not", () => {
    const { to } = fight("steps");
    assert.deepEqual([to(1, 0, "a"), to(1, 1, "b"), to(1, 0, "a", { direction: -1 }), to(1, 1, "b"), to(2, 0, "a")], [true, true, false, false, true]);
});
test("a step back right after a reload still knows the turn it left was begun", () => {
    const { combat, to } = fight("reload");
    Object.assign(combat, { turn: 1, combatant: { id: "b" } });
    assert.deepEqual([to(1, 0, "a", { direction: -1 }), to(1, 1, "b"), to(1, 2, "d")], [false, false, true]);
});
test("a turn number shifted by a combatant leaving is the same turn", () => {
    const { to } = fight("shift");
    assert.deepEqual([to(1, 2, "d"), to(1, 1, "d", {}), to(1, 2, "e")], [true, false, true]);
});
test("every handler of one update gets the same answer, and a reset fight starts over", () => {
    const { combat } = fight("same");
    const changes = { turn: 0 };
    assert.deepEqual([isNewTurn(combat, changes, { direction: 1 }), isNewTurn(combat, changes, { direction: 1 })], [true, true]);
    assert.equal(isNewTurn(combat, { name: "x" }, {}), false);
    forgetCombat(combat);
    assert.equal(isNewTurn(combat, { turn: 0 }, { direction: 1 }), true);
});

test("Astra's 12-22 recheck 5: A, B, C played, back to B, A removed, forward to C — C's turn isn't new again", () => {
    const { to } = fight("reindex");
    assert.deepEqual([to(1, 0, "a"), to(1, 1, "b"), to(1, 2, "c"), to(1, 1, "b", { direction: -1 }), to(1, 0, "b", {}), to(1, 1, "c")], [true, true, true, false, false, false]);
    assert.equal(to(2, 0, "b"), true);
});
