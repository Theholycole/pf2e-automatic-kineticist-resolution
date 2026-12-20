// Suite review 12-20, Kineticist batch 3 (Spec 6–8): movement without steps, modes with saves, the seasons, two options in order, Extract
// Element and Pacifying Infusion against Foundry doubles, printed as one JSON line.
// Run from the repository root after `node tools/export-fixtures.mjs` (the impulses come from .cache/kineticist-items.json).
import fs from "node:fs";

const root = new URL("../../", import.meta.url);
const data = JSON.parse(fs.readFileSync(new URL(".cache/kineticist-items.json", root)));
const impulses = data.impulses.concat(data.plus.filter(x => x.system?.traits?.value?.includes("impulse")));
const ID = "pf2e-automatic-kineticist-resolution";
let n = 0;
const docs = new Map(), messages = new Map();
const gm = { id: "gm", isGM: true, isSelf: true, targets: new Set() }, gm2 = { id: "gm2", isGM: true, targets: new Set() };
const player = { id: "p", isGM: false, targets: new Set() }, other = { id: "o", isGM: false, targets: new Set() };
const users = new Map([gm, gm2, player, other].map(u => [u.id, u]));
const put = obj => (docs.set(obj.uuid, obj), obj);
const patch = (o, k, v) => { const p = k.split("."); const last = p.pop(); for (const f of p) o = o[f] ??= {}; o[last] = structuredClone(v); };
const hooks = { preCreate: null };
const withGet = list => Object.assign(list, { get: id => list.find(entry => entry.id === id) ?? null });
const scene = { id: "scene", regions: [], tokens: withGet([]), grid: { size: 100, distance: 5 }, async createEmbeddedDocuments(type, list) { const made = list.map(d => ({ ...d, id: `${type}${++n}`, uuid: `Scene.scene.${type}.${n}`, parent: scene })); (type === "Region" ? scene.regions : type === "Token" ? scene.tokens : []).push(...made); scene.made.push(...made.map(m => type)); return made; }, made: [] };
const elsewhere = { id: "elsewhere", regions: [], tokens: withGet([]), grid: { size: 100, distance: 5 }, made: [], async createEmbeddedDocuments(type, list) { elsewhere.made.push(...list.map(() => type)); return list; } };

function person(name, { owners = [], parent = scene } = {}) {
    const actor = put({ id: name, uuid: `Actor.${name}`, owners, level: 12, type: "character", name, flags: { [ID]: {} }, itemTypes: { effect: [], feat: [], condition: [] }, system: { attributes: { hp: { temp: 0 } } }, hp: 50, traits: new Set(),
        getRollOptions: () => [], classDC: { dc: { value: 31 } }, testUserPermission(user) { return user.isGM || this.owners.includes(user.id); },
        async setFlag(mod, k, v) { (this.flags[mod] ??= {})[k] = v; },
        async unsetFlag(mod, k) { const parts = k.split("."); let o = this.flags[mod]; for (const part of parts.slice(0, -1)) o = o?.[part]; if (o) delete o[parts.at(-1)]; },
        async update(d) { for (const [k, v] of Object.entries(d)) patch(this, k, v); return this; },
        async applyDamage({ damage }) {
            if (this.fails) throw new Error(`${name} refused the damage`);
            this.hp -= damage.total ?? damage;
            await ChatMessage.create({ content: `${name} takes damage`, flags: { pf2e: { damageTaken: true } } });
        },
        async createEmbeddedDocuments(_, items) { const made = items.map(item => ({ type: "effect", ...item, flags: item.flags ?? {}, id: `i${++n}`, actor: this, async setFlag(mod, k, v) { patch(this.flags[mod] ??= {}, k, v); }, async update() { return this; } })); for (const item of made) (item.type === "condition" ? this.itemTypes.condition : this.itemTypes.effect).push(item); return made; },
        deleted: [],
        async deleteEmbeddedDocuments(_, ids) { this.deleted.push(...ids); this.itemTypes.effect = this.itemTypes.effect.filter(item => !ids.includes(item.id)); this.itemTypes.condition = this.itemTypes.condition.filter(item => !ids.includes(item.id)); } });
    const token = put({ name, id: name, uuid: `Token.${name}`, actor, object: { id: name }, parent, hidden: false, x: 0, y: 0, elevation: 0, width: 1, height: 1 });
    parent.tokens.push(token);
    actor.getActiveTokens = () => [token];
    return token;
}
const caster = person("Caster", { owners: ["p"] }), actor = caster.actor;
// (PF2e's linked Effects, read from the test install's system packs.)
const { readDocuments } = await import(new URL("tools/leveldb.mjs", root));
for (const doc of readDocuments(`${process.env.HOME}/foundry-feat-test/Data/systems/pf2e/packs/feat-effects`).filter(doc => doc.type === "effect")) put({ uuid: `Compendium.pf2e.feat-effects.Item.${doc._id}`, toObject: () => structuredClone(doc) });
const source = name => put({ ...structuredClone(impulses.find(x => x.name === name)), uuid: `Item.${name}` });

Object.assign(globalThis, {
    game: { time: { worldTime: 100 }, user: gm, users: { activeGM: gm, get: id => users.get(id), filter: () => [gm, gm2] }, messages, settings: { get: () => false }, modules: new Map(), scenes: { get: id => ({ scene, elsewhere })[id] ?? null, [Symbol.iterator]: function* () { yield scene; } }, actors: [], socket: { emit() {} } },
    ui: { notifications: { warn() {}, error() {}, info() {} } },
    ChatMessage: {
        getWhisperRecipients: () => [gm, gm2], getSpeaker: () => ({}),
        create: async o => {
            const m = { ...structuredClone(o), id: `m${++n}`, timestamp: Date.now(), async update(d) { if (this.veto?.()) return null; for (const [k, v] of Object.entries(d)) patch(this, k, v); return this; }, getFlag(mod, k) { return this.flags?.[mod]?.[k]; },
                updateSource(d) { Object.assign(this, structuredClone(d)); } };
            hooks.preCreate?.(m, o, {}, game.user.id);
            messages.set(m.id, m);
            return m;
        }
    },
    canvas: { scene, grid: { size: 100, distance: 5, measurePath([a, b]) { const dx = Math.round(Math.abs(a.x - b.x) / 100), dy = Math.round(Math.abs(a.y - b.y) / 100); return { distance: (Math.max(dx, dy) + Math.floor(Math.min(dx, dy) / 2)) * 5 }; } } }, CONFIG: { Dice: { rolls: [class DamageRoll { constructor(formula) { this.formula = formula; } async evaluate() { this.total = Number(/^(\d+)/.exec(this.formula)?.[1] ?? 0); return this; } async toMessage() {} static fromData(data) { return data; } }] }, Item: { documentClass: class { constructor(source) { Object.assign(this, source); } } } },
    foundry: { utils: { randomID: () => String(++n), deepClone: structuredClone, mergeObject: Object.assign } },
    fromUuidSync: u => docs.get(u), fromUuid: async u => docs.get(u) ?? (/spells-srd/.test(u) ? { toObject: () => ({ name: u, system: {} }) } : undefined), document: { createElement: () => ({ querySelectorAll: () => [], querySelector: () => null }) }
});
messages.contents = [];
Object.defineProperty(messages, "contents", { get: () => [...messages.values()] });

const card = await import(new URL("scripts/card.js", root));
const { openCard, renderCard, requestOp, onSocket, onRegionCreated, onPreCreateMessage } = card;
hooks.preCreate = onPreCreateMessage;
const { trackerEnded } = await import(new URL("scripts/tracker.js", root));
const { placeCreationsOp } = await import(new URL("scripts/creations.js", root));
const { registerOp } = card;
registerOp("placeCreations", placeCreationsOp);

const open = async (name, targets = []) => messages.get((await openCard({ item: source(name), actor, token: caster, targets })).messageId);
const flag = m => messages.get(m.id).flags[ID].card;
const op = (m, action, extra = {}) => requestOp(action, { messageId: m.id, ...extra });
const as = (user, m, action, extra = {}) => onSocket({ type: "card-op", op: action, payload: { messageId: m.id, ...extra }, userId: user.id });
function html(m, user = gm) { let el; game.user = user; try { renderCard(messages.get(m.id), { querySelector: () => null, appendChild: e => (el = e) }); return el.innerHTML; } finally { game.user = gm; } }
const damage = { json: '{"total":10}', total: 10 };
const ready = (m, degree = "failure") => { const s = flag(m); s.targets.forEach(e => (e.degree = degree)); s.damage = damage; };
const out = {};
const { readImpulse } = await import(new URL("src/reader/impulse-reader.js", root));
const roller = m => (html(m, gm).match(/data-kin="roll-save"/g) ?? []).length;
const openAt = async (name, level, targets = []) => { const was = actor.level; actor.level = level; try { return await open(name, targets); } finally { actor.level = was; } };

// Spec 6: a movement with no printed steps (Swim Through Earth, every level) and one with steps.
{
    const levels = {};
    for (let level = 8; level <= 20; level++) {
        try { const m = await openAt("Swim Through Earth", level); levels[level] = [html(m, gm), html(m, player)].every(text => /Burrow once now/.test(text)); }
        catch (error) { levels[level] = error.message; }
    }
    const stepped = impulses.find(x => readImpulse(x).movement?.steps?.length);
    const m = await open(stepped.name, []);
    out["movement"] = { swim: levels, stepped: stepped.name, steppedRenders: html(m, gm).includes("Movement (the owner moves the token):") && html(m, gm).includes(readImpulse(stepped).movement.steps[0].slice(0, 20)) };
}

// Spec 7: Turn the Wheel of Seasons — its season's save on the card, Spring for allies only, four seasons one after another, stale rolls cleared.
const wheelTargets = () => { const ally = person(`Ally ${n}`), foe = person(`Foe ${n}`); return { ally, foe }; };
{
    const { ally, foe } = wheelTargets();
    const m = await openAt("Turn the Wheel of Seasons", 18, [ally, foe]);
    flag(m).targets.forEach(row => (row.ally = row.name.startsWith("Ally")));
    const noSeason = (await op(m, "apply")).missing?.map(e => e.text) ?? [];
    await as(player, m, "update", { patch: { mode: "Summer" } });
    const summerButtons = roller(m);
    for (const row of flag(m).targets) await op(m, "target", { targetId: row.id, patch: { degree: "failure" } });
    await as(player, m, "update", { patch: { mode: "Autumn" } });
    const staleCleared = flag(m).targets.every(row => !row.degree);
    await as(player, m, "update", { patch: { mode: "Spring" } });
    const springButtons = roller(m);
    const spring = await op(m, "apply");
    out["wheel:card"] = { noSeason, summerButtons, staleCleared, springButtons, spring: spring.status, temp: [ally.actor.system.attributes.hp.temp ?? 0, foe.actor.system.attributes.hp.temp ?? 0], log: flag(m).log.filter(line => /Spring/.test(line)) };
    // (Four seasons from Spring: Summer, Autumn, Winter — each its own card and rolls; no fifth; one next card per card.)
    const chain = [m];
    const seasons = [flag(m).mode];
    let card = m;
    const statuses = [];
    for (let i = 0; i < 4; i++) {
        const next = await as(player, card, "nextSeason");
        statuses.push(next.status);
        if (next.status !== "opened") break;
        const again = await as(player, card, "nextSeason");
        statuses.push(`again:${again.status}`);
        card = messages.get(next.messageId);
        if (i === 0) {
            const t0 = person("Fixed season foe"); await op(card, "addTargets", { tokenUuids: [t0.uuid] }); await op(card, "target", { targetId: flag(card).targets[0].id, patch: { degree: "success" } });
            out["wheel:fixed"] = { mode: (await as(player, card, "update", { patch: { mode: "Spring" } })).status, modes: (await as(gm, card, "update", { patch: { modes: ["Spring"] } })).status, season: flag(card).mode, kept: flag(card).targets[0].degree };
            flag(card).targets.length = 0;
        }
        chain.push(card);
        seasons.push(`${flag(card).mode}:${flag(card).wheel.step}`);
        const s = flag(card);
        const t = person(`Season foe ${i}`);
        await op(card, "addTargets", { tokenUuids: [t.uuid] });
        for (const row of flag(card).targets) await op(card, "target", { targetId: row.id, patch: { degree: "failure" } });
        if (flag(card).mode === "Winter") flag(card).damage = { json: '{"total":10}', total: 10 };
        const r = await op(card, "apply");
        statuses.push(`${flag(card).mode}:${r.status}`);
    }
    out["wheel:seasons"] = { seasons, statuses, trackers: chain.map(c => Boolean(flag(c).receipts?.tracker)), offers: chain.map(c => flag(c).junctions.offers.length) };
}

// Spec 7: Usurp the Lunar Reins — two different options in the printed order; Slow's save; a third refused.
{
    const water = person("Water One"); water.actor.traits = new Set(["water"]);
    const m = await openAt("Usurp the Lunar Reins", 18, [water]);
    const labels = flag(m).plan.resolution.modes.map(mode => mode.label);
    await as(player, m, "update", { patch: { modes: ["Slow"] } });
    const one = (await op(m, "apply")).missing?.map(e => e.text) ?? [];
    await as(player, m, "update", { patch: { modes: ["Slow", "Flood"] } });
    const order = [...flag(m).modes], mode = flag(m).mode, buttons = roller(m);
    await as(player, m, "update", { patch: { modes: ["Slow", "Flood", "Control"] } });
    const third = [...flag(m).modes];
    await op(m, "target", { targetId: flag(m).targets[0].id, patch: { degree: "criticalFailure" } });
    const r = await op(m, "apply");
    out["lunar"] = { labels, one, order, mode, buttons, third, status: r.status, slowed: water.actor.itemTypes.effect.concat(water.actor.itemTypes.condition).map(e => e.name ?? e.slug).filter(Boolean), notes: flag(m).log.filter(line => /^(Flood|Control|Modulate):/.test(line)) };
}

// Spec 8: Extract Element's matter — only this kineticist's, still there: resistance ignored, immunity a resistance, weaknesses kept.
{
    const run = async (label, setup, json) => {
        const t = person(`Extract ${label}`);
        setup(t.actor);
        let got = null;
        t.actor.applyDamage = async ({ damage, skipIWR, rollOptions }) => { got = { total: damage.total ?? damage, skipIWR: Boolean(skipIWR) }; t.actor.hp -= got.total; };
        const m = await open("Flying Flame", [t]);
        flag(m).targets[0].degree = "failure";
        flag(m).damage = { json, total: JSON.parse(json).total };
        const before = messages.size;
        await op(m, "apply");
        const notes = [...messages.values()].slice(before).filter(msg => /Extract Element/.test(msg.content ?? "")).map(msg => msg.content.replace(/<[^>]+>/g, ""));
        return { ...got, notes };
    };
    const extracted = (a, by = actor) => a.itemTypes.effect.push({ type: "effect", name: "Elemental Matter Extracted", flags: { [ID]: { sourceActor: by.uuid, extracted: true } } });
    const fire = '{"total":10,"instances":[{"type":"fire","total":10}]}';
    out["extract:resisted"] = await run("resisted", a => { extracted(a); a.attributes = { resistances: [{ type: "fire", value: 5 }], weaknesses: [{ type: "fire", value: 3 }], immunities: [] }; }, fire);
    out["extract:immune"] = await run("immune", a => { extracted(a); a.attributes = { resistances: [], weaknesses: [], immunities: [{ type: "fire" }] }; }, '{"total":20,"instances":[{"type":"fire","total":20}]}');
    out["extract:other kineticist"] = await run("other", a => { extracted(a, { uuid: "Actor.Someone" }); a.attributes = { resistances: [{ type: "fire", value: 5 }], weaknesses: [], immunities: [] }; }, fire);
    out["extract:expired"] = await run("expired", a => { extracted(a); a.itemTypes.effect.at(-1).isExpired = true; a.attributes = { resistances: [{ type: "fire", value: 5 }], weaknesses: [], immunities: [] }; }, fire);
    out["extract:area weakness only"] = await run("area", a => { extracted(a); a.attributes = { resistances: [], weaknesses: [{ type: "area-damage", value: 5 }], immunities: [] }; }, fire);
    const tremor = async (label, setup) => {
        const t = person(`Extract ${label}`); setup(t.actor);
        let got = null;
        t.actor.applyDamage = async ({ damage, skipIWR }) => { got = { total: damage.total ?? damage, skipIWR: Boolean(skipIWR) }; };
        const m = await open("Tremor", [t]);
        flag(m).targets[0].degree = "failure"; flag(m).damage = { json: '{"total":10,"instances":[{"type":"bludgeoning","total":10}]}', total: 10 };
        await op(m, "apply");
        return got;
    };
    out["extract:area resisted+weak"] = await tremor("mixed", a => { extracted(a); a.attributes = { resistances: [{ type: "bludgeoning", value: 5 }], weaknesses: [{ type: "area-damage", value: 5 }], immunities: [] }; });
    out["extract:weakness exception"] = await tremor("except", a => { extracted(a); a.attributes = { resistances: [{ type: "physical", value: 5 }], weaknesses: [{ type: "bludgeoning", value: 4, exceptions: ["area-damage"] }], immunities: [] }; });
    // (A wood impulse: bludgeoning resistance ignored; only the highest weakness (wood 5 over bludgeoning 3), once for the roll — in either order.)
    const wood = async (label, json, { resist = true, extract = true, full = false } = {}) => {
        const t = person(`Extract ${label}`);
        if (extract) extracted(t.actor);
        t.actor.attributes = { resistances: resist ? [{ type: "bludgeoning", value: 5 }] : [], weaknesses: [{ type: "bludgeoning", value: 3 }, { type: "wood", value: 5, applyOnce: true }], immunities: [] };
        let got = null;
        t.actor.applyDamage = async ({ damage, skipIWR }) => { got = { total: damage.total ?? damage, skipIWR: Boolean(skipIWR) }; };
        const m = await open("Flying Flame", [t]);
        flag(m).plan.traits = [...flag(m).plan.traits.filter(trait => trait !== "fire"), "wood"];
        flag(m).targets[0].degree = "failure"; flag(m).damage = { json, total: JSON.parse(json).total };
        await op(m, "apply");
        return full ? got : got.total;
    };
    out["extract:wood once"] = [
        await wood("wood one", '{"total":10,"instances":[{"type":"bludgeoning","total":10}]}'),
        await wood("wood b+p", '{"total":20,"instances":[{"type":"bludgeoning","total":10},{"type":"piercing","total":10}]}'),
        await wood("wood p+b", '{"total":20,"instances":[{"type":"piercing","total":10},{"type":"bludgeoning","total":10}]}')
    ];
    // (Cole, 2026-12-20: the same with no resistance — still only the highest weakness, once; not extracted, PF2e's own handling.)
    const b = '{"total":10,"instances":[{"type":"bludgeoning","total":10}]}', bp = '{"total":20,"instances":[{"type":"bludgeoning","total":10},{"type":"piercing","total":10}]}', pb = '{"total":20,"instances":[{"type":"piercing","total":10},{"type":"bludgeoning","total":10}]}';
    out["extract:wood once, no resistance"] = [await wood("nores one", b, { resist: false }), await wood("nores b+p", bp, { resist: false }), await wood("nores p+b", pb, { resist: false })];
    out["extract:not extracted"] = [await wood("plain one", b, { resist: false, extract: false, full: true }), await wood("plain res", bp, { extract: false, full: true })];
    out["extract:one weakness, no resistance"] = await run("one weak", a => { extracted(a); a.attributes = { resistances: [], weaknesses: [{ type: "fire", value: 3 }], immunities: [] }; }, fire);
    out["extract:none"] = await run("none", a => { a.attributes = { resistances: [{ type: "fire", value: 5 }], weaknesses: [], immunities: [] }; }, fire);
}

// Spec 8: Pacifying Infusion — the next impulse nonlethal, Safe Elements creatures left out of its area; the one after it ordinary.
{
    const near = person("Pacified"), friend = person("Safe Friend");
    actor.flags[ID] = { nextBlast: { pacifying: true }, safeElements: { damage: [friend.actor.uuid] } };
    const seen = [];
    for (const t of [near, friend]) t.actor.applyDamage = async ({ damage, rollOptions }) => { seen.push([t.name, [...rollOptions].includes("item:trait:nonlethal")]); };
    const m = await open("Tremor", [near, friend]);
    const offered = flag(m).pacifying, consumed = actor.flags[ID].nextBlast?.pacifying ?? null;
    actor.isOwner = true;
    const button = html(m, player).includes('data-kin="exclude-safe"');
    actor.isOwner = false;
    const excluded = await as(player, m, "excludeSafe");
    for (const row of flag(m).targets.filter(row => !row.excluded)) row.degree = "failure";
    flag(m).damage = { json: '{"total":8}', total: 8 };
    await op(m, "apply");
    const first = [...seen]; seen.length = 0;
    const m2 = await open("Tremor", [near]);
    flag(m2).targets[0].degree = "failure"; flag(m2).damage = { json: '{"total":8}', total: 8 };
    await op(m2, "apply");
    // (Two impulses opened together: one gets it. A refused removal: neither this one nor, later, a second. Other infusions kept.)
    actor.flags[ID] = { nextBlast: { pacifying: true, twoElement: ["fire", "water"] } };
    const unset = actor.unsetFlag;
    actor.unsetFlag = async function (...args) { await new Promise(r => setTimeout(r, 10)); return unset.apply(this, args); };
    const pair = await Promise.all([open("Tremor", [near]), open("Tremor", [near])]);
    const parallel = pair.map(c => Boolean(flag(c).pacifying)), kept = actor.flags[ID].nextBlast ?? null;
    actor.flags[ID] = { nextBlast: { pacifying: true } };
    actor.unsetFlag = async () => null;
    const vetoed = Boolean(flag(await open("Tremor", [near])).pacifying), stillArmed = Boolean(actor.flags[ID].nextBlast?.pacifying);
    actor.unsetFlag = unset;
    const afterVeto = [await open("Tremor", [near]), await open("Tremor", [near])].map(c => Boolean(flag(c).pacifying));
    out["pacifying:race"] = { parallel, kept, vetoed, stillArmed, afterVeto };
    out["pacifying"] = { offered, consumed, button, excluded: excluded.status, count: excluded.count, rows: flag(m).targets.map(row => [row.name, Boolean(row.excluded)]), first, note: flag(m).log.some(line => /Pacifying/.test(line)), second: [...seen], secondPacifying: Boolean(flag(m2).pacifying) };
    actor.flags[ID] = {};
}

console.log(JSON.stringify(out));
