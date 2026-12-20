// Suite review 12-20, Kineticist batch 2 (Standards 5–6, Spec 3–5): spells, junctions, aura entry, stance triggers and overflow against Foundry
// doubles, printed as one JSON line.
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
    canvas: { scene, grid: { size: 100, distance: 5, measurePath([a, b]) { const dx = Math.round(Math.abs(a.x - b.x) / 100), dy = Math.round(Math.abs(a.y - b.y) / 100); return { distance: (Math.max(dx, dy) + Math.floor(Math.min(dx, dy) / 2)) * 5 }; } } }, CONFIG: { Dice: { rolls: [class DamageRoll { static fromData(data) { return data; } }] }, Item: { documentClass: class { constructor(source) { Object.assign(this, source); } } } },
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
const aura = await import(new URL("scripts/aura.js", root));
const { readImpulse } = await import(new URL("src/reader/impulse-reader.js", root));
const { castElementalSpell } = await import(new URL("scripts/items.js", root));

// Standards 5: the spell checked at dispatch, its outcome typed on both paths.
{
    const results = [];
    const api = { calls: 0, diagnose: async () => ({ route: "effect", plan: null }), execute: async () => (api.calls++, results.shift() ?? { status: "applied" }), saves: { start: async () => (api.calls++, results.shift() ?? {}) } };
    game.modules.set("pf2e-automatic-resolution", { active: true, api });
    const run = async (setup, presses) => {
        const m = await open("Timber Sentinel", []);
        await setup?.(m);
        const before = api.calls, statuses = [];
        for (const result of presses) { results.push(result); statuses.push((await op(m, "spell")).status); }
        results.length = 0;
        const s = flag(m);
        return { statuses, calls: api.calls - before, outcome: s.spellOutcome ?? null, resolved: s.spellResolved, button: html(m, gm).includes('data-kin="resolve-spell"') };
    };
    out["spell:cancelled card"] = await run(m => op(m, "cancel"), [{ status: "applied" }]);
    out["spell:api cancel then apply"] = await run(null, [{ status: "cancelled" }, { status: "applied" }, { status: "applied" }]);
    out["spell:disrupted"] = await run(m => { flag(m).disrupted = { total: 3, dc: 6 }; }, [{ status: "applied" }]);
    out["spell:countered"] = await run(m => { flag(m).countsAs = "spell"; messages.get(m.id).flags["pf2e-automatic-resolution"] = { spellLost: { reason: "counterspelled" } }; }, [{ status: "applied" }]);
    out["spell:failed then apply"] = await run(null, [{ status: "failed" }, { status: "applied" }]);
    game.modules.delete("pf2e-automatic-resolution");
    out["spell:manual"] = await run(null, [{}, {}]);
    game.modules.set("pf2e-automatic-resolution", { active: true, api });
    // (The gate attenuator's day: spent by a cast that went through, not by one backed out of.)
    const gate = readDocuments(`${process.env.HOME}/foundry-feat-test/Data/systems/pf2e/packs/equipment`).find(doc => /^Gate Attenuator/.test(doc.name) && /Elemental Spell|casts an?/.test(doc.system?.description?.value ?? ""));
    const item = { ...structuredClone(gate), actor, flags: { [ID]: {} }, async update(d) { for (const [k, v] of Object.entries(d)) patch(this, k, v); } };
    actor.getStatistic = () => ({ check: { mod: 20 }, dc: { value: 30 } });
    const day = () => item.flags[ID].elementalSpellDay ?? null;
    results.push({ status: "cancelled" });
    const c = await castElementalSpell(item, undefined, { element: "fire", force: true });
    const afterCancel = day();
    results.push({ status: "applied" });
    const a = await castElementalSpell(item, undefined, { element: "fire", force: true });
    out["spell:gate attenuator"] = { found: Boolean(gate), cancelled: c?.outcome ?? null, dayAfterCancel: afterCancel, applied: a?.outcome ?? null, dayAfterApplied: day() };
    delete actor.getStatistic;
}

// Standards 6: one impulse junction per round across cards, reserved when a card settles.
{
    actor.getRollOptions = () => ["junction:earth:impulse", "junction:wood:impulse", "junction:metal:impulse"];
    game.combat = { started: true, id: "c1", round: 1, scene, combatants: [{ token: caster }] };
    const settle = async (name, accept) => { const m = await open(name, []); if (accept) await as(player, m, "update", { patch: { junctions: { accepted: accept } } }); return m; };
    const earth = () => actor.itemTypes.effect.filter(e => /Earth Impulse Junction/.test(e.name ?? "")).length;
    actor.itemTypes.effect = []; actor.flags[ID] = {};
    const a = await settle("Tremor", ["earth"]), b = await settle("Tremor", ["earth"]);
    const offered = [flag(a).junctions.offers.length, flag(b).junctions.offers.length];
    const ra = await op(a, "apply"), rb = await op(b, "apply");
    out["junction:two cards"] = { offered, statuses: [ra.status, rb.status], earthEffects: earth(), secondLog: flag(b).log.filter(line => /junction/i.test(line)) };
    // (A composite impulse offers two: both chosen is refused until one is; the UI keeps one.)
    actor.flags[ID] = {};
    const comp = await settle("Jagged Berms", ["earth", "wood"]);
    const c1 = await op(comp, "apply");
    await as(player, comp, "update", { patch: { junctions: { accepted: ["wood"] } } });
    const c2 = await op(comp, "apply");
    out["junction:composite"] = { offers: flag(comp).junctions.offers.map(o => o.element), first: c1.status, missing: c1.missing?.map(e => e.text) ?? [], second: c2.status, grant: actor.flags[ID].junctionGrants?.c1?.card === flag(comp).id };
    // (Declined, cancelled: nothing reserved. The next round: gained again.)
    actor.flags[ID] = {};
    const d = await settle("Tremor", null);
    await op(d, "apply");
    const declined = actor.flags[ID].junctionGrants ?? null;
    const x = await settle("Tremor", ["earth"]);
    await op(x, "cancel");
    const cancelled = actor.flags[ID].junctionGrants ?? null;
    actor.itemTypes.effect = [];
    const y = await settle("Tremor", ["earth"]);
    await op(y, "apply");
    game.combat.round = 2;
    const z = await settle("Tremor", ["earth"]);
    const zOffers = flag(z).junctions.offers.length;
    await op(z, "apply");
    out["junction:decline cancel next round"] = { declined, cancelled, firstRound: earth() >= 1, nextRoundOffers: zOffers, nextRoundEffects: earth(), grantRound: actor.flags[ID].junctionGrants?.c1?.round };
    game.combat = null;
    actor.getRollOptions = () => [];
}

// Spec 3–4: aura entry by footprints on the event's scene, level and elevation; Winter Sleet's moves; Drifting Pollen's occupants and "affected".
const holderOf = (name, stance, { parent = scene, x = 0, y = 0 } = {}) => {
    const token = person(name, { parent });
    Object.assign(token, { x, y });
    const plan = readImpulse(impulses.find(i => i.name === stance));
    const effect = put({ type: "effect", id: `${name}-stance`, uuid: `Actor.${name}.Item.stance`, name: `Stance: ${stance}`, actor: token.actor, flags: { [ID]: { stance: true, kind: "stance", triggers: plan.resolution.aura.triggers } }, async setFlag(mod, k, v) { patch(this.flags[mod] ??= {}, k, v); } });
    token.actor.itemTypes.effect.push({ type: "effect", id: `${name}-aura`, slug: "effect-kinetic-aura", name: "Effect: Kinetic Aura", actor: token.actor }, effect);
    return { token, effect };
};
const prompts = () => [...messages.values()].filter(m => m.flags?.[ID]?.trigger);
const move = async (token, to, extra = {}) => {
    const from = { x: token.x, y: token.y, elevation: token.elevation, level: token.level ?? null };
    const changes = { ...to };
    Object.assign(token, to);
    const before = prompts().length;
    await aura.onTokenMove(token, changes, { [ID]: { from }, ...extra });
    return prompts().length - before;
};
{
    const { token: kin } = holderOf("Nimbus Kin", "Thermal Nimbus", { x: 0, y: 0 });
    const mover = person("Walker"); Object.assign(mover, { x: 1000, y: 0 });
    const r = {};
    r.entry = await move(mover, { x: 100, y: 0 });
    r.insideOnly = await move(mover, { x: 200, y: 0 });
    r.leave = await move(mover, { x: 1000, y: 0 });
    Object.assign(kin, { x: 2000, y: 0 });
    r.reentryAfterHolderMoved = await move(mover, { x: 1900, y: 0 });
    r.upstairs = await move(mover, { x: 2000, y: 0, elevation: 80 }) + await move(mover, { x: 1000, y: 0, elevation: 80 }) + await move(mover, { x: 2100, y: 0, elevation: 80 });
    r.downToFloor = await move(mover, { elevation: 0 });
    const far = person("Other Scene Walker", { parent: elsewhere }); Object.assign(far, { x: 1000, y: 0 });
    r.otherScene = await move(far, { x: 2100, y: 0 });
    // (A turn in another scene's encounter: no aura on this scene acts.)
    const before = prompts().length;
    await aura.onTurnChange({ scene: elsewhere, combatant: { token: far, actor: far.actor }, previous: null, round: 1 }, { turn: 1 });
    r.otherSceneTurn = prompts().length - before;
    const b2 = prompts().length;
    await aura.onTurnChange({ scene, combatant: { token: mover, actor: mover.actor }, previous: null, round: 1 }, { turn: 1 });
    r.ownSceneTurnInside = prompts().length - b2;
    out["aura:geometry"] = r;
}
{
    const { token: kin } = holderOf("Sleet Kin", "Winter Sleet", { x: 0, y: 5000 });
    const w = person("Skater"); Object.assign(w, { x: 1000, y: 5000 });
    const r = {};
    r.entry = await move(w, { x: 100, y: 5000 });
    r.inside = await move(w, { x: 200, y: 5000 });
    w.movementAction = "crawl";
    r.crawl = await move(w, { x: 100, y: 5000 });
    w.movementAction = "walk";
    r.self = await move(kin, { x: 100, y: 5100 });
    r.outside = await move(person("Far Skater"), { x: 3000, y: 5000 });
    const card = prompts().at(-1);
    let rendered;
    game.user = gm;
    aura.renderTriggerCard(card, { querySelector: () => null, appendChild: e => (rendered = e) });
    r.buttons = [...(rendered?.innerHTML ?? "").matchAll(/Roll ([A-Za-z]+) and apply/g)].map(m => m[1]);
    // (Its Acrobatics: against the DC − 2, prone on a failure.)
    const rolled = [];
    w.actor.saves = { reflex: { roll: async o => (rolled.push(["reflex", o.dc.value]), { degreeOfSuccess: 2 }) } };
    w.actor.skills = { acrobatics: { roll: async o => (rolled.push(["acrobatics", o.dc.value]), { degreeOfSuccess: 1 }) } };
    globalThis.game.pf2e = { ConditionManager: { getCondition: slug => ({ toObject: () => ({ type: "condition", slug, name: slug, system: { value: { value: null } }, flags: {} }) }) } };
    await aura.runTrigger(card, { save: true, statistic: "acrobatics" });
    r.rolled = rolled;
    r.prone = w.actor.itemTypes.condition.some(c => c.slug === "prone");
    out["aura:winter sleet"] = r;
}
{
    globalThis.game.settings = { get: (mod, key) => key === "auraTriggers" };
    const { token: kin, effect } = holderOf("Pollen Kin", "Drifting Pollen", { x: 0, y: 9000 });
    const near = person("Pollen Near"); Object.assign(near, { x: 100, y: 9000 });
    const away = person("Pollen Away"); Object.assign(away, { x: 3000, y: 9000 });
    const before = prompts().length;
    await aura.onCreateItem(effect);
    const atActivation = prompts().slice(before).map(m => fromUuidSync(m.flags[ID].trigger.targetTokenUuid)?.name);
    near.actor.saves = { fortitude: { roll: async () => ({ degreeOfSuccess: 1 }) } };
    await aura.runTrigger(prompts().at(-1), { save: true });
    const tagged = near.actor.itemTypes.condition.filter(c => c.flags?.[ID]?.trigger === effect.id).map(c => c.slug);
    game.combat = { started: true, id: "c2", round: 5, scene, combatants: [] };
    const b1 = prompts().length;
    await aura.onTurnChange({ scene, combatant: { token: kin, actor: kin.actor }, previous: { tokenId: near.id }, round: 5 }, { turn: 1 });
    const whileAffected = prompts().length - b1;
    // (Recovered: the sickened condition gone, and the dazzled linked to it with it.)
    near.actor.itemTypes.condition = [];
    near.actor.itemTypes.effect = near.actor.itemTypes.effect.filter(e => e.flags?.[ID]?.trigger !== effect.id);
    game.combat.round = 6;
    const b2 = prompts().length;
    await aura.onTurnChange({ scene, combatant: { token: kin, actor: kin.actor }, previous: { tokenId: near.id }, round: 6 }, { turn: 1 });
    out["aura:drifting pollen"] = { atActivation, tagged, whileAffected, afterRecovery: prompts().length - b2 };
    game.combat = null;
    globalThis.game.settings = { get: () => false };
}

// Spec 5: the aura's end takes only what hangs on it — impulse stances — never another class's stance.
{
    const setup = name => {
        const k = person(name);
        const a = k.actor;
        a.itemTypes.feat = [{ name: "Winter Sleet", system: { traits: { value: ["impulse", "stance"] } } }, { name: "Mountain Stance", system: { traits: { value: ["monk", "stance"] } } }];
        const auraItem = { type: "effect", id: `${name}-aura`, slug: "effect-kinetic-aura", name: "Effect: Kinetic Aura", actor: a, async delete() { a.itemTypes.effect = a.itemTypes.effect.filter(e => e !== this); await aura.onDeleteItem(this); } };
        a.itemTypes.effect.push(auraItem,
            { type: "effect", id: "nimbus", name: "Stance: Thermal Nimbus", actor: a, flags: { [ID]: { stance: true } } },
            { type: "effect", id: "sleet", name: "Stance: Winter Sleet", actor: a, flags: {} },
            { type: "effect", id: "mountain", name: "Stance: Mountain Stance", actor: a, flags: {} });
        return { k, a, auraItem };
    };
    const voluntary = setup("Voluntary Kin");
    await voluntary.auraItem.delete();
    // (Overflow through the card: the kineticist's Tremor, cancelled first, then applied.)
    const real = setup("Unused Kin");
    actor.itemTypes.feat = real.a.itemTypes.feat;
    actor.itemTypes.effect = real.a.itemTypes.effect.map(e => ({ ...e, actor }));
    const auraItem = actor.itemTypes.effect[0];
    auraItem.delete = async function () { actor.itemTypes.effect = actor.itemTypes.effect.filter(e => e !== this); await aura.onDeleteItem(this); };
    actor.deleted = [];
    const cancelled = await open("Tremor", []);
    const pending = Boolean(flag(cancelled).overflow?.pending);
    await op(cancelled, "cancel");
    const afterCancel = actor.itemTypes.effect.map(e => e.id);
    game.combat = { started: true, id: "c3", round: 1, scene, combatants: [{ token: caster }] };
    const used = await op(await open("Tremor", []), "apply");
    game.combat = null;
    out["overflow:dependents"] = { voluntary: voluntary.a.deleted, overflowPending: pending, afterCancel, applied: used.status, overflow: actor.deleted, left: actor.itemTypes.effect.map(e => e.id).filter(id => !/^i\d+$/.test(id)) };
}

// Astra's hold on b84b6c5: the spell's attempt reserved before dispatch, an unrecorded outcome settled by the GM; the kineticist's own encounter
// for junctions; Scene Levels and nearest squares for the aura.
{
    const results = [];
    const api = { calls: 0, diagnose: async () => ({ route: "effect", plan: null }), execute: async () => (api.calls++, results.shift() ?? { status: "applied" }) };
    game.modules.set("pf2e-automatic-resolution", { active: true, api });
    const press = async m => (await op(m, "spell")).status;
    const pre = await open("Timber Sentinel", []);
    let w = 0; messages.get(pre.id).veto = () => ++w === 1;
    const p1 = await press(pre); messages.get(pre.id).veto = null;
    const p2 = await press(pre);
    out["hold:spell preflight veto"] = { statuses: [p1, p2], calls: api.calls, outcome: flag(pre).spellOutcome };
    for (const choice of ["done", "again"]) {
        api.calls = 0;
        const m = await open("Timber Sentinel", []);
        let v = 0; messages.get(m.id).veto = () => ++v === 2;
        const f1 = await press(m); messages.get(m.id).veto = null;
        const stored = flag(m).spellOutcome;
        const f2 = await press(m);
        const byPlayer = (await as(player, m, "spellSettle", { choice })).status;
        const gmButtons = (html(m, gm).match(/data-kin="spell-settle"/g) ?? []).length;
        const settled = (await op(m, "spellSettle", { choice })).status;
        const f3 = await press(m);
        out[`hold:spell final veto ${choice}`] = { statuses: [f1, f2, f3], stored, byPlayer, gmButtons, settled, calls: api.calls, outcome: flag(m).spellOutcome, resolved: flag(m).spellResolved };
    }
    game.modules.delete("pf2e-automatic-resolution");

    actor.getRollOptions = () => ["junction:earth:impulse"];
    const earth = () => actor.itemTypes.effect.filter(e => /Earth Impulse Junction/.test(e.name ?? "")).length;
    const source = { started: true, id: "src", round: 1, scene, combatants: [{ token: caster }] };
    const unrelated = { started: true, id: "other", round: 1, scene: elsewhere, combatants: [] };
    const settle = async () => { const m = await open("Tremor", []); await as(player, m, "update", { patch: { junctions: { accepted: ["earth"] } } }); return m; };
    for (const view of ["other", "none"]) {
        actor.flags[ID] = {}; actor.itemTypes.effect = [];
        game.combats = [source, unrelated]; game.combat = source;
        const q = await settle(), w2 = await settle();
        await op(q, "apply");
        game.combat = view === "other" ? unrelated : null;
        await op(w2, "apply");
        const sameRound = earth();
        source.round = 2;
        const r = await settle();
        const offers = flag(r).junctions.offers.length;
        await op(r, "apply");
        out[`hold:junction viewing ${view}`] = { sameRound, grantAfter: actor.flags[ID].junctionGrants?.src?.round, nextRoundOffers: offers, total: earth() };
        source.round = 1;
    }
    game.combats = []; game.combat = null;
    actor.getRollOptions = () => [];

    const { token: kin } = holderOf("Level Kin", "Thermal Nimbus", { x: 0, y: 12000 });
    kin.level = "ground";
    const m = person("Level Walker"); Object.assign(m, { x: 1000, y: 12000, level: "upper" });
    const r = {};
    r.otherLevelAdjacent = await move(m, { x: 100, y: 12000 });
    r.levelDownSameSpot = await move(m, { level: "ground" });
    r.levelUpSameSpot = await move(m, { level: "upper" });
    await move(m, { x: 1000, y: 12000, level: "ground" });
    Object.assign(m, { width: 3, height: 3 });
    r.largeNearestWithin = await move(m, { x: 200, y: 12000 });
    r.largeLeaves = await move(m, { x: 400, y: 12000 });
    r.largeFromLeft = (await move(m, { x: -1000, y: 12000 })) + (await move(m, { x: -300, y: 12000 }));
    Object.assign(m, { width: 1, height: 1 });
    // (A large holder: measured from its nearest square too.)
    Object.assign(kin, { width: 2, height: 2 });
    await move(m, { x: 1000, y: 12000 });
    r.largeHolder = await move(m, { x: 300, y: 12000 });
    Object.assign(kin, { width: 1, height: 1 });
    await move(m, { x: 1000, y: 12000 });
    // (Turns: a creature on another Level, in range, doesn't start its turn in the aura.)
    Object.assign(m, { x: 100, y: 12000, level: "upper" });
    const b = prompts().length;
    await aura.onTurnChange({ scene, combatant: { token: m, actor: m.actor }, previous: null, round: 1 }, { turn: 1 });
    r.turnOtherLevel = prompts().length - b;
    m.level = "ground";
    const b2 = prompts().length;
    await aura.onTurnChange({ scene, combatant: { token: m, actor: m.actor }, previous: null, round: 1 }, { turn: 1 });
    r.turnSameLevel = prompts().length - b2;
    // (Activation: Drifting Pollen begun with one creature beside it on its Level and one beside it on another.)
    globalThis.game.settings = { get: (mod, key) => key === "auraTriggers" };
    const { token: pk, effect: pe } = holderOf("Level Pollen Kin", "Drifting Pollen", { x: 0, y: 15000 });
    pk.level = "ground";
    const same = person("Level Pollen Same"); Object.assign(same, { x: 100, y: 15000, level: "ground" });
    const above = person("Level Pollen Above"); Object.assign(above, { x: 0, y: 15100, level: "upper" });
    const b3 = prompts().length;
    await aura.onCreateItem(pe);
    r.activation = prompts().slice(b3).map(msg => fromUuidSync(msg.flags[ID].trigger.targetTokenUuid)?.name);
    globalThis.game.settings = { get: () => false };
    out["hold:aura levels and squares"] = r;
}

// Astra's note on 03573c6: the encounter of the card's own token; a linked twin's encounter first in the list, advanced alone, changes
// nothing; two encounters keep their own grants (A, B, A).
{
    actor.getRollOptions = () => ["junction:earth:impulse"];
    const earth = () => actor.itemTypes.effect.filter(e => /Earth Impulse Junction/.test(e.name ?? "")).length;
    const twin = person("Linked Twin", { parent: elsewhere });
    twin.actor = actor;
    const A = { started: true, id: "A", round: 1, scene, combatants: [{ token: caster }] };
    const B = { started: true, id: "B", round: 1, scene: elsewhere, combatants: [{ token: twin }] };
    const openAt = async token => { const m = messages.get((await openCard({ item: source("Tremor"), actor, token, targets: [] })).messageId); await as(player, m, "update", { patch: { junctions: { accepted: ["earth"] } } }); return m; };
    actor.flags[ID] = {}; actor.itemTypes.effect = [];
    game.combats = [B, A]; game.combat = B;
    const q = await openAt(caster), w = await openAt(caster);
    await op(q, "apply");
    B.round = 2;
    await op(w, "apply");
    out["note:linked twin first"] = { effects: earth(), grants: structuredClone(actor.flags[ID].junctionGrants) };
    actor.flags[ID] = {}; actor.itemTypes.effect = []; B.round = 1;
    const a1 = await openAt(caster), b1 = await openAt(twin), a2 = await openAt(caster);
    const r = [];
    for (const m of [a1, b1, a2]) { await op(m, "apply"); r.push(flag(m).log.some(line => /not gained/.test(line)) ? "not gained" : "gained"); }
    out["note:A B A"] = { results: r, effects: earth(), grants: structuredClone(actor.flags[ID].junctionGrants) };
    game.combats = []; game.combat = null;
    actor.getRollOptions = () => [];
}

console.log(JSON.stringify(out));
