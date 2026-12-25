// A stand and its user share Hit Points; the Stand module counts damage with the same `effectUse` once.
import test from "node:test";
import assert from "node:assert/strict";

test("one card's or pulse's creatures share a use, a later pulse is its own, and an unnamed one goes by its roll", async t => {
    const saved = { foundry: globalThis.foundry, CONFIG: globalThis.CONFIG, canvas: globalThis.canvas, game: globalThis.game, ChatMessage: globalThis.ChatMessage };
    t.after(() => Object.assign(globalThis, saved));
    class DamageRoll { constructor(formula) { this.formula = formula; } async evaluate() { return this; } alter() { return this; } static fromData(data) { return Object.assign(new DamageRoll(data.formula), data); } }
    Object.assign(globalThis, { foundry: { utils: {} }, CONFIG: { Dice: { rolls: [DamageRoll] } }, canvas: { tokens: { placeables: [] }, scene: null }, game: { modules: new Map(), user: {} }, ChatMessage: {} });
    const { applyDamageChange, applyHealing } = await import("../scripts/apply.js");
    const seen = [], body = name => ({ name, uuid: name, items: [], itemTypes: { effect: [], condition: [] }, getActiveTokens: () => [], applyDamage: async args => { seen.push(args.effectUse); } });
    const hit = async (name, occurrence, change) => { await applyDamageChange(body(name), { multiplier: 1, ...change }, { instanceId: "impulse", occurrence, postRiderRolls: false, damageJSON: { formula: "7[fire]" } }); return seen.at(-1); };
    assert.equal(await hit("user", "card1", {}), await hit("stand", "card1", {}));
    assert.notEqual(await hit("user", "card1", {}), await hit("stand", "card2", {}));
    assert.notEqual(await hit("user", "card1", {}), await hit("user", "card1", { amount: 3, type: "fire" }));
    assert.equal(await hit("user", undefined, {}), undefined);
    await applyHealing(body("user"), 5, { occurrence: "card1" }); await applyHealing(body("stand"), 5, { occurrence: "card1" });
    assert.equal(seen.at(-1), seen.at(-2));
    await applyHealing(body("user"), 5, {}); assert.equal(seen.at(-1), undefined);
});
