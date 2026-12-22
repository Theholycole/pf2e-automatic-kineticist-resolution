// Second suite review (12-21): a card's button works once at a time, a move is measured along its path. Foundry mocked; no PF2e data needed.
import assert from "node:assert/strict";
import test from "node:test";

const MOD = "pf2e-automatic-kineticist-resolution";
const posted = [], applied = [], handlers = {};
class DamageRoll {
    constructor(formula) { this.formula = formula; }
    async evaluate() { await null; this.total = 10; return this; }
    async toMessage() {}
    toJSON() { return { formula: this.formula, total: this.total }; }
    alter() { return this; }
    static fromData(data) { return Object.assign(new DamageRoll(data.formula), { total: data.total }); }
}
const gm = { id: "gm", isGM: true, isSelf: true, targets: new Set() };
const messages = new Map();
globalThis.Hooks = { on: (name, fn) => (handlers[name] ??= []).push(fn), once() {}, off() {}, callAll() {} };
globalThis.CONFIG = { Dice: { rolls: [DamageRoll] }, PF2E: {} };
globalThis.Roll = DamageRoll;
globalThis.foundry = { utils: { deepClone: value => structuredClone(value), randomID: () => String(Math.random()), mergeObject: Object.assign, setProperty() {} }, applications: { api: {} } };
globalThis.ui = { notifications: { error(message) { throw new Error(message); }, warn() {}, info() {} } };
globalThis.canvas = { scene: null, grid: { size: 100, distance: 5 } };
globalThis.ChatMessage = { getWhisperRecipients: () => [gm], getSpeaker: () => ({}), create: async data => { posted.push(data); return data; } };
globalThis.game = { user: gm, users: Object.assign([gm], { activeGM: gm }), actors: [], messages, modules: new Map(), scenes: { get: () => null }, combat: null, time: { worldTime: 0 }, settings: { get: () => true } };
const buttons = {};
globalThis.document = { createElement: () => ({ querySelector: selector => ({ addEventListener: (_, fn) => (buttons[selector] = fn) }), querySelectorAll: () => [{ dataset: { index: "0" }, addEventListener: (_, fn) => (buttons.crit = fn) }] }) };
const html = { querySelector: () => null, appendChild() {} };
const settle = () => new Promise(resolve => setTimeout(resolve, 30));

const actor = { id: "a", uuid: "Actor.a", name: "Goblin", level: 1, itemTypes: { effect: [], condition: [], feat: [] }, items: [], getActiveTokens: () => [], async applyDamage({ damage }) { await null; applied.push(damage.total ?? damage); }, async createEmbeddedDocuments(_, list) { return list; } };
const scene = { id: "s", grid: { size: 100, distance: 5 }, regions: [], tokens: [] };
const token = { id: "t", uuid: "Token.t", name: "Goblin", actor, x: 0, y: 0, width: 1, height: 1, elevation: 0, parent: scene };
scene.tokens = Object.assign([token], { get: () => token });
globalThis.fromUuid = async uuid => (await null, uuid === "Token.t" ? token : uuid === "Actor.a" ? actor : null);
globalThis.fromUuidSync = uuid => (uuid === "Token.t" ? token : actor);
const card = (kind, data) => ({ id: `${kind}${Math.random()}`, speaker: { alias: "x" }, flags: { [MOD]: { [kind]: data } }, async update(changes) { await null; if (this.veto?.(changes)) return null; for (const [path, value] of Object.entries(changes)) { const keys = path.split(".").slice(1); let at = this.flags; for (const key of keys.slice(0, -1)) at = at[key] ??= {}; at[keys.at(-1)] = value; } return this; } });
const fire = [{ formula: "2d6", type: "fire", category: null }];

await import("../scripts/main.js");
const triggers = await import("../scripts/triggers.js");
const aura = await import("../scripts/aura.js");
const { renderCritJunctionCard } = await import("../scripts/blast.js");
const { eat } = await import("../scripts/creations.js");
const twice = async press => { applied.length = 0; press(); press(); await settle(); press(); await settle(); return applied.length; };

test("a lingering area's Apply pressed twice, then once more, deals its damage once", async () => {
    const message = card("later", { tokenUuid: "Token.t", damage: fire, save: null, times: 1, instance: null, status: "open" });
    triggers.renderLaterCard(message, html);
    assert.equal(await twice(buttons['[data-kin="later-apply"]']), 1);
    buttons['[data-kin="later-skip"]']();
    await settle();
    assert.match(message.flags[MOD].later.status, /^failure/);
});
test("a follow-up's sigil ignites once", async () => {
    const message = card("followUpCard", { tokenUuid: "Token.t", effectUuid: "Gone", followUp: { damage: fire }, status: "open" });
    triggers.renderFollowUpCard(message, html);
    assert.equal(await twice(buttons['[data-kin="ignite"]']), 1);
});
test("an aura's card applies once", async () => {
    const message = card("trigger", { holderTokenUuid: "Token.t", effectUuid: "Gone", trigger: { damage: fire, save: { statistic: "reflex" } }, targetTokenUuid: "Token.t", status: "open" });
    assert.ok(message);
    let rolls = 0;
    actor.saves = { reflex: { roll: async () => { rolls++; await null; return { degreeOfSuccess: 1 }; } } };
    aura.renderTriggerCard(message, html);
    await twice(buttons['[data-kin="trigger-save"]']);
    assert.equal(rolls, 1);
});
test("a critical blast junction applies once", async () => {
    const message = card("critJunction", { actorUuid: "Actor.a", targetTokenUuid: "Token.t", offers: [{ element: "fire", change: { op: "damage", target: "target", multiplier: 1, components: fire } }], status: "open" });
    renderCritJunctionCard(message, html);
    assert.equal(await twice(buttons.crit), 1);
});
test("one fruit is eaten once", async () => {
    const message = card("food", { name: "Fruit", components: [{ formula: "1d8", type: "untyped", category: null }], sourceActorUuid: "Actor.a", eaten: false, slug: "fruit" });
    messages.set("f", message);
    applied.length = 0;
    await Promise.all([eat("f", "Actor.a"), eat("f", "Actor.a")]);
    await eat("f", "Actor.a");
    assert.equal(applied.length, 1);
});

// One hazardous square at (200, 0), from the floor up to 10 feet.
const lava = { name: "Lava", uuid: "R", flags: { [MOD]: { instance: "i", terrain: { hazardous: true, hazard: fire } } }, testPoint: at => at.x > 200 && at.x < 300 && at.y > 0 && at.y < 100 && at.elevation < 10 };
const walk = async (points, { method = "dragging", options = {} } = {}) => {
    posted.length = 0;
    scene.regions = [lava];
    const [origin, ...waypoints] = points.map(([x, y, elevation = 0, action = "walk"]) => ({ x, y, elevation, action }));
    for (const fn of handlers.moveToken) fn(token, { origin, passed: { waypoints }, method }, options);
    await settle();
    return posted.map(message => message.flags[MOD].later?.times ?? 0);
};
test("a move counts the squares it passes, not the straight line between its ends", async () => {
    assert.deepEqual(await walk([[0, 0], [0, 200], [400, 200], [400, 0]]), []);
    assert.deepEqual(await walk([[0, 0], [400, 0], [400, 400]]), [1]);
    assert.deepEqual(await walk([[0, 0], [400, 0], [0, 0]]), [2]);
});
test("teleports, forced moves, undone moves and flying over cross nothing; dropping in does", async () => {
    assert.deepEqual(await walk([[0, 0], [400, 0, 0, "blink"]]), []);
    assert.deepEqual(await walk([[0, 0], [400, 0]], { options: { [MOD]: { forcedMovement: true } } }), []);
    assert.deepEqual(await walk([[400, 0], [0, 0]], { method: "undo" }), []);
    assert.deepEqual(await walk([[0, 0, 20], [400, 0, 20]]), []);
    assert.deepEqual(await walk([[200, 0, 20], [200, 0, 0]]), [1]);
});
test("a condition that lasts while in the area ends when the creature flies out of it", async () => {
    let ended = 0;
    actor.itemTypes.effect = [{ flags: { [MOD]: { areaBound: "R" } }, async delete() { ended++; } }];
    const sync = globalThis.fromUuidSync;
    globalThis.fromUuidSync = uuid => (uuid === "R" ? lava : sync(uuid));
    await walk([[200, 0], [200, 0, 5]]);
    assert.equal(ended, 0);
    await walk([[200, 0], [200, 0, 40]]);
    assert.equal(ended, 1);
    globalThis.fromUuidSync = sync;
    actor.itemTypes.effect = [];
});
test("the module's updateCombat posts nothing when the GM steps a turn back", async () => {
    scene.regions = [{ ...lava, flags: { [MOD]: { instance: "i", terrain: { turnStart: { damage: fire } } } } }];
    Object.assign(token, { x: 200 });
    const combat = { id: "c", started: true, round: 1, turn: 1, scene, combatant: { id: "k", token }, previous: { round: 1, turn: 0, combatantId: "j" } };
    const update = async direction => { posted.length = 0; for (const fn of handlers.updateCombat) fn(combat, { turn: combat.turn }, { direction }); await settle(); return posted.length; };
    assert.deepEqual([await update(1), await update(-1), await update(1)], [1, 0, 0]);
});

// (Astra's 12-22 recheck 2: two GMs pressing one card. The other GM's press goes to the active GM over the socket; the active GM runs every
// press for a card one at a time, so the save is rolled and the damage dealt once. A player's socket press is ignored.)
test("two GMs pressing one aura trigger: the other GM's press goes to the active GM, and the card applies once", async () => {
    const { onPressSocket } = await import("../scripts/once.js");
    const message = card("trigger", { holderTokenUuid: "Token.t", effectUuid: "Gone", trigger: { damage: fire, save: { statistic: "reflex" } }, targetTokenUuid: "Token.t", status: "open" });
    messages.set(message.id, message);
    let rolls = 0;
    actor.saves = { reflex: { roll: async () => { rolls++; await null; return { degreeOfSuccess: 1 }; } } };
    const other = { id: "gm2", isGM: true, isSelf: true, name: "GM 2", targets: new Set() };
    const player = { id: "p", isGM: false };
    const sent = [];
    const saved = { user: game.user, users: game.users, socket: game.socket };
    game.users = Object.assign([gm, other, player], { activeGM: { ...gm, isSelf: false, name: "GM" }, get: id => [gm, other, player].find(user => user.id === id) });
    game.user = other;
    game.socket = { emit: (_, data) => sent.push(data) };
    aura.renderTriggerCard(message, html);
    buttons['[data-kin="trigger-save"]']();
    assert.equal(rolls, 0, "nothing rolled on the other GM's client");
    assert.deepEqual(sent.map(data => [data.type, data.kind, data.messageId]), [["press", "trigger", message.id]]);
    game.user = gm;
    game.users.activeGM = gm;
    onPressSocket(sent[0], "gm2");
    onPressSocket({ ...sent[0], userId: "p" }, "p");
    buttons['[data-kin="trigger-save"]']();
    await settle();
    assert.equal(rolls, 1);
    assert.match(message.flags[MOD].trigger.status, /^applied/);
    Object.assign(game, saved);
});

// (Astra's 12-22 recheck: the first "applied" status vetoed — the damage dealt, the card still open. A second press doesn't deal it again;
// the card reads "check by hand" until a GM marks it done or reopens it.)
test("an aura trigger whose applied status is vetoed: no second run; the GM marks it done or reopens it", async () => {
    const message = card("trigger", { holderTokenUuid: "Token.t", effectUuid: "Gone", trigger: { damage: fire, save: { statistic: "reflex" } }, targetTokenUuid: "Token.t", status: "open" });
    let vetoes = 1;
    message.veto = (changes) => Object.keys(changes).some((path) => path.endsWith("trigger.status")) && vetoes-- > 0;
    let rolls = 0;
    actor.saves = { reflex: { roll: async () => { rolls++; return { degreeOfSuccess: 1 }; } } };
    aura.renderTriggerCard(message, html);
    await buttons['[data-kin="trigger-save"]']();
    await settle();
    assert.equal(rolls, 1);
    assert.equal(message.flags[MOD].trigger.status, "open");
    assert.ok(message.flags[MOD].press, "the reservation kept");
    const errors = [];
    const notify = ui.notifications.error;
    ui.notifications.error = (text) => errors.push(text);
    await buttons['[data-kin="trigger-save"]']();
    await settle();
    ui.notifications.error = notify;
    assert.equal(rolls, 1, "no second save, no second damage");
    assert.match(errors.join(" "), /check by hand/);
    message.flags[MOD].press.at = 0;
    const element = { innerHTML: "", querySelector: (selector) => ({ addEventListener: (_, fn) => (buttons[selector] = fn) }) };
    const { unsurePress } = await import("../scripts/once.js");
    assert.equal(unsurePress(message, element, { appendChild() {} }), true);
    assert.match(element.innerHTML, /may or may not have applied/);
    await buttons['[data-kin="press-reopen"]']();
    await settle();
    assert.equal(message.flags[MOD].press, null);
    await buttons['[data-kin="trigger-save"]']();
    await settle();
    assert.equal(rolls, 2, "reopened by the GM: run again, on purpose");
    assert.match(message.flags[MOD].trigger.status, /^applied/);
});

// (Astra's third 12-22 recheck: a delayed copy of a Reopen for reservation A, arriving after a later attempt B left its own reservation,
// does nothing — the next press is still refused.)
test("a late Reopen for an earlier reservation doesn't clear a later one", async () => {
    const { runPress, registerPress } = await import("../scripts/once.js");
    const data = { status: "open" };
    const message = card("trigger", data);
    message.flags[MOD].press = { kind: "trigger", id: "A", at: 0 };
    let runs = 0;
    registerPress("trigger", async () => { runs++; });
    await runPress("settle", message, { how: "reopen", id: "A" });
    await runPress("trigger", message, {}).catch(() => null);
    assert.equal(runs, 1);
    const second = message.flags[MOD].press?.id;
    assert.ok(second && second !== "A", "attempt B's reservation kept (its status never landed)");
    await runPress("settle", message, { how: "reopen", id: "A" });
    await runPress("settle", message, { how: "reopen" });
    await assert.rejects(runPress("trigger", message, {}), /check by hand/);
    assert.equal(runs, 1, "no repeat");
    await runPress("settle", message, { how: "done", id: second });
    assert.equal(message.flags[MOD].trigger.status, "Marked done by the GM");
});

test("a late Mark done on an applied card whose reservation wasn't cleared keeps the card's receipt", async () => {
    const { runPress } = await import("../scripts/once.js");
    const message = card("trigger", { status: "applied: 3 fire" });
    message.flags[MOD].press = { kind: "trigger", id: "C", at: 0 };
    await runPress("settle", message, { how: "done", id: "C" });
    assert.equal(message.flags[MOD].trigger.status, "applied: 3 fire");
});
