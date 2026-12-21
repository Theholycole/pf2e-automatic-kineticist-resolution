// Suite review 12-20, Kineticist batch 1 (Standards 1–4, Spec 1–2): the card's real operations against Foundry doubles, printed as one JSON line.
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
const scene = { id: "scene", regions: [], tokens: [], grid: { size: 100, distance: 5 }, async createEmbeddedDocuments(type, list) { const made = list.map(d => ({ ...d, id: `${type}${++n}`, uuid: `Scene.scene.${type}.${n}`, parent: scene })); (type === "Region" ? scene.regions : type === "Token" ? scene.tokens : []).push(...made); scene.made.push(...made.map(m => type)); return made; }, made: [] };
const elsewhere = { id: "elsewhere", regions: [], tokens: [], grid: { size: 100, distance: 5 }, made: [], async createEmbeddedDocuments(type, list) { elsewhere.made.push(...list.map(() => type)); return list; } };

function person(name, { owners = [], parent = scene } = {}) {
    const actor = put({ id: name, uuid: `Actor.${name}`, owners, level: 12, type: "character", name, flags: { [ID]: {} }, itemTypes: { effect: [], feat: [], condition: [] }, system: { attributes: { hp: { temp: 0 } } }, hp: 50, traits: new Set(),
        getRollOptions: () => [], classDC: { dc: { value: 31 } }, testUserPermission(user) { return user.isGM || this.owners.includes(user.id); },
        async setFlag(mod, k, v) { (this.flags[mod] ??= {})[k] = v; },
        async applyDamage({ damage }) {
            if (this.fails) throw new Error(`${name} refused the damage`);
            this.hp -= damage.total ?? damage;
            await ChatMessage.create({ content: `${name} takes damage`, flags: { pf2e: { damageTaken: true } } });
        },
        async createEmbeddedDocuments(_, items) { const made = items.map(item => ({ ...item, id: `i${++n}`, async setFlag(mod, k, v) { (this.flags[mod] ??= {})[k] = v; }, async update() { return this; } })); this.itemTypes.effect.push(...made); return made; } });
    const token = put({ name, id: name, uuid: `Token.${name}`, actor, object: { id: name }, parent, hidden: false, x: 0, y: 0, width: 1, height: 1 });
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
    canvas: { scene, grid: { size: 100 } }, CONFIG: { Dice: { rolls: [class DamageRoll { static fromData(data) { return data; } }] } },
    foundry: { utils: { randomID: () => String(++n), deepClone: structuredClone, mergeObject: Object.assign } },
    fromUuidSync: u => docs.get(u), fromUuid: async u => docs.get(u), document: { createElement: () => ({ querySelectorAll: () => [] }) }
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

// Spec 1 and Standards 2/4: the creatures on the card and their rolls checked before anything; one Apply however many presses.
for (const kind of ["normal", "unrolled", "missing damage", "overlap", "deleted", "changed", "same actor", "max", "two saves"]) {
    const t = person(`${kind} T`), o = person(`${kind} O`), list = [t];
    if (kind === "same actor") { const twin = put({ ...t, id: "twin", uuid: `Token.twin-${n}` }); list.push(twin); }
    if (kind === "two saves") list.push(o);
    if (kind === "max") list.push(o, person(`${kind} 3`), person(`${kind} 4`));
    const m = await open(kind === "max" ? "Magnetic Pinions" : "Flying Flame", list);
    if (kind === "two saves") {
        const update = m.update.bind(m);
        m.update = async d => { await new Promise(resolve => setTimeout(resolve, 10)); return update(d); };
        await Promise.all(flag(m).targets.map(({ id }) => op(m, "target", { targetId: id, patch: { degree: "failure" } })));
        out[kind] = flag(m).targets.map(row => row.degree);
        continue;
    }
    const s = flag(m);
    if (kind !== "unrolled") s.targets.forEach(e => (e.degree = kind === "max" ? "success" : "failure"));
    if (kind !== "missing damage") s.damage = damage;
    if (kind === "deleted") docs.delete(t.uuid);
    if (kind === "changed") docs.set(t.uuid, o);
    const results = await Promise.all(Array.from({ length: kind === "overlap" ? 2 : 1 }, () => op(m, "apply")));
    const now = flag(m);
    out[kind] = { hp: [t.actor.hp, o.actor.hp], status: now.status, results: results.map(r => r.status), missing: (now.missing ?? []).map(e => e.text), excluded: now.targets.map(row => row.excluded) };
}

// Standards 2: a write that doesn't land — the reservation, a step's record, the last word — and a retry; two actors, one failing.
{
    const run = async (vetoAt, choice = null) => {
        const t = person(`veto ${vetoAt} ${choice}`);
        const m = await open("Flying Flame", [t]);
        ready(m);
        let writes = 0;
        const target = messages.get(m.id);
        target.veto = () => ++writes === vetoAt;
        const first = await op(m, "apply");
        target.veto = null;
        const second = await op(m, "apply");
        const third = choice ? await op(m, "reconcile", { choice, key: second.steps?.[0] }) : null;
        return { hp: t.actor.hp, first: first.status, second: second.status, third: third?.status ?? null, status: flag(m).status };
    };
    // (Writes: 1 reservation, 2 the damage step started, 3 its record, 4 the tracker started… the last one the status.)
    out.vetoReserve = await run(1);
    out.vetoRecordDone = await run(3, "done");
    out.vetoRecordAgain = await run(3, "again");
    const t = person("Ok"), bad = person("Refuses");
    bad.actor.fails = true;
    const m = await open("Flying Flame", [t, bad]);
    ready(m);
    const first = await op(m, "apply");
    const mid = { hp: [t.actor.hp, bad.actor.hp], status: flag(m).status, failures: flag(m).failures.length, applied: flag(m).targets.map(row => row.applied) };
    bad.actor.fails = false;
    const second = await op(m, "apply");
    out.partial = { first: first.status, mid, second: second.status, hp: [t.actor.hp, bad.actor.hp], status: flag(m).status };
    // (The last word refused: everything applied, Apply again only finishes.)
    const u = person("Last");
    const l = await open("Flying Flame", [u]);
    ready(l);
    const writesNeeded = { count: 0 };
    const probe = messages.get(l.id);
    const real = probe.update.bind(probe);
    probe.update = async d => (d[`flags.${ID}.card`]?.status === "applied" && !writesNeeded.count++ ? null : real(d));
    const a = await op(l, "apply"), b = await op(l, "apply");
    out.lastWord = { first: a.status, second: b.status, hp: u.actor.hp, status: flag(l).status };
}

// Standards 3: a hidden creature's row, its save, its damage message and what was applied to it — the GMs only; owners' and others' controls.
{
    const t = person("Secret Sentinel"), seen = person("Seen One");
    t.hidden = true;
    const m = await open("Flying Flame", [t, seen]);
    const s = flag(m);
    const ledger = messages.get(s.ledgerId);
    const publicData = JSON.stringify(messages.get(m.id).flags);
    const playerView = html(m, player), gmView = html(m, gm);
    const rows = [...s.targets, ...ledger.flags[ID].ledger.targets];
    for (const row of rows) await op(m, "target", { targetId: row.id, patch: { degree: "failure" } });
    flag(m).damage = damage;
    const before = messages.size;
    await op(m, "apply");
    const made = [...messages.values()].slice(before).filter(msg => msg.flags?.pf2e?.damageTaken);
    out.privacy = {
        publicHasName: publicData.includes("Secret Sentinel"), ledgerWhisper: ledger.whisper, playerSees: playerView.includes("Secret Sentinel"), gmSees: gmView.includes("Secret Sentinel"),
        hp: [t.actor.hp, seen.actor.hp], damageWhispers: made.map(msg => msg.whisper ?? null), publicLog: flag(m).log.some(line => line.includes("Secret Sentinel")),
        ledgerLog: messages.get(flag(m).ledgerId).flags[ID].ledger.log.some(line => line.includes("Secret Sentinel")), afterApplyPublic: JSON.stringify(messages.get(m.id).flags).includes("Secret Sentinel")
    };
    // (Hidden between rolls: moved to the ledger at the next write.)
    const later = person("Later Hidden");
    const h = await open("Flying Flame", [later]);
    later.hidden = true;
    await op(h, "target", { targetId: flag(h).targets[0].id, patch: { degree: "success" } });
    out.hiddenLater = { publicRows: flag(h).targets.length, ledgerRows: messages.get(flag(h).ledgerId)?.flags[ID].ledger.targets.length ?? 0, publicHasName: JSON.stringify(messages.get(h.id).flags).includes("Later Hidden") };
    // (Roles: a stranger, the kineticist's owner, a target's owner.)
    const mine = person("Owned Target", { owners: ["o"] }), theirs = person("Not Theirs");
    const r = await open("Flying Flame", [mine, theirs]);
    const [rowMine, rowTheirs] = flag(r).targets;
    out.roles = {
        strangerMode: (await as(other, r, "update", { patch: { mode: "x" } })).status,
        ownerMode: (await as(player, r, "update", { patch: { areaChoice: 0 } })).status,
        ownerGmQuestion: (await as(player, r, "update", { patch: { answers: { [`metal:${rowMine.id}`]: true } } })).status,
        targetOwnSave: (await as(other, r, "target", { targetId: rowMine.id, patch: { degree: "failure" } })).status,
        targetOthersSave: (await as(other, r, "target", { targetId: rowTheirs.id, patch: { degree: "failure" } })).status,
        ownerExclude: (await as(player, r, "target", { targetId: rowTheirs.id, patch: { excluded: true } })).status,
        playerApply: (await as(player, r, "apply")).status,
        strangerAddTargets: (await as(other, r, "addTargets", { tokenUuids: [] })).status,
        strangerCancel: (await as(other, r, "cancel")).status,
        observerButtons: (html(r, other).match(/data-kin="(add-targets|mode|area-choice|caster-choice|cancel)"/g) ?? []).length,
        rerollRefused: (await as(other, r, "target", { targetId: rowMine.id, patch: { degree: "success" } })).status
    };
}

// Spec 2: Ocean's Balm heals the creature chosen — the kineticist only when chosen —, never by default.
for (const mode of ["normal", "immune", "excluded", "empty", "self", "immune before"]) {
    actor.hp = 50; actor.itemTypes.effect = [];
    const t = person(`Patient ${mode}`);
    const slug = impulses.find(x => x.name === "Ocean's Balm").system.slug;
    if (mode === "immune before") t.actor.itemTypes.effect.push({ flags: { [ID]: { immunity: { source: slug } } } });
    const m = await open("Ocean's Balm", mode === "self" ? [caster] : mode === "empty" ? [] : [t]);
    const s = flag(m);
    if (mode === "immune") t.actor.itemTypes.effect.push({ flags: { [ID]: { immunity: { source: slug } } } });
    if (mode === "excluded") s.targets[0].excluded = true;
    s.healing = { total: 6 };
    const result = await op(m, "apply");
    out[`balm:${mode}`] = { status: result.status, caster: actor.hp, patient: t.actor.hp };
}

// Standards 1: the placed area — the user's own, on the card's scene, after the card, nobody else's — and cleanup that never deletes another's.
{
    const m = await open("Scorching Column", []);
    const region = (id, { by = "gm", at = Date.now() + 5, parent = scene, flags = {} } = {}) => {
        const r = put({ id, uuid: `Scene.${parent.id}.Region.${id}`, parent, flags, shapes: [{ x: 1, y: 2 }], testPoint: () => false });
        onRegionCreated(r, {}, by);
        globalThis[Symbol.for(`${ID}.regionsMade`)].get(r.uuid).at = at;
        return r;
    };
    const borrowed = region("borrowed", { by: "gm2" });
    const old = region("old", { at: 0 });
    const away = region("away", { parent: elsewhere });
    const theirs = region("theirs", { flags: { [ID]: { instance: "another" } } });
    const fresh = region("fresh");
    const unknown = put({ id: "unknown", uuid: "Scene.scene.Region.unknown", parent: scene, flags: {}, shapes: [] });
    const tried = {};
    for (const r of [borrowed, old, away, theirs, unknown, fresh]) tried[r.id] = (await op(m, "useRegion", { regionUuid: r.uuid })).status;
    const second = await open("Scorching Column", []);
    tried.alreadyUsed = (await op(second, "useRegion", { regionUuid: fresh.uuid })).status;
    // (Cleanup: an impulse's tracker ends — only a Region it made or was bound to goes.)
    const deleted = [];
    const sceneDoc = { regions: [{ id: "bound", flags: { [ID]: { instance: "inst", bound: true } } }, { id: "tagged-old", flags: { [ID]: { instance: "inst" } } }, { id: "made", flags: { [ID]: { instance: "inst", made: true } } }],
        tokens: [], walls: [], async deleteEmbeddedDocuments(type, ids) { if (type === "Region") deleted.push(...ids); } };
    sceneDoc.tokens.filter = () => [];
    sceneDoc.walls.filter = () => [];
    const saved = game.scenes;
    game.scenes = [sceneDoc];
    game.actors = [];
    await trackerEnded({ type: "effect", id: "tr", actor: null, flags: { [ID]: { kind: "tracker", instance: "inst" } } });
    game.scenes = saved;
    out.regions = { tried, bound: flag(m).regionUuid, deleted };
}

// Standards 1: creations staged by the owner, made only when the GM applies, on the card's scene; Cancel makes nothing.
{
    scene.made = []; elsewhere.made = [];
    game.actors = Object.assign([], { find: () => ({ getTokenDocument: async d => ({ toObject: () => d }), update: async () => null }) });
    game.folders = { find: () => ({ id: "f" }) };
    const placements = [{ entry: { name: "Hedge", length: 10, width: 5, difficult: true }, kind: "region", point: { x: 0, y: 0 } }];
    const m = await open("Crawling Fire", []);
    const wrongScene = (await as(player, m, "stageCreations", { placements, sceneId: "elsewhere" })).status;
    const staged = (await as(player, m, "stageCreations", { placements, sceneId: "scene" })).status;
    const beforeApply = scene.made.length;
    canvas.scene = elsewhere;
    const applied = await op(m, "apply");
    canvas.scene = scene;
    const c = await open("Crawling Fire", []);
    await as(player, c, "stageCreations", { placements, sceneId: "scene" });
    await op(c, "cancel");
    const afterCancel = (await as(player, c, "stageCreations", { placements, sceneId: "scene" })).status;
    out.creations = { wrongScene, staged, beforeApply, applied: applied.status, onCardScene: scene.made.length, onViewedScene: elsewhere.made.length, placed: flag(m).creationsPlaced, afterCancel };
}

// Astra's hold on 480d4f1: hidden after the rolls; the ledger gone; damage that lands then throws; a token swapped mid-Apply; Ocean's Balm's
// single target; healing that fails before its Effect and immunity; two cards claiming one Region at once; a creation the scene refuses; a
// step with nothing to read back.
{
    for (const kind of ["hide", "lost", "lateThrow", "swap"]) {
        const t = person(`${kind} Secret`), b = person(`${kind} Other`);
        t.hidden = kind === "lost";
        const m = await open("Flying Flame", [t, b]);
        ready(m);
        if (kind === "lost") messages.delete(flag(m).ledgerId);
        if (kind === "hide") t.hidden = true;
        if (kind === "lateThrow") { const orig = t.actor.applyDamage.bind(t.actor); t.actor.applyDamage = async c => { await orig(c); t.actor.applyDamage = orig; throw Error("after"); }; }
        if (kind === "swap") { const orig = messages.get(m.id).update.bind(messages.get(m.id)); messages.get(m.id).update = async d => { docs.set(t.uuid, b); return orig(d); }; }
        const k = messages.size, r = await op(m, "apply"), r2 = await op(m, "apply");
        out[`hold:${kind}`] = { first: r.status, second: r2.status, hp: [t.actor.hp, b.actor.hp], publicName: kind === "hide" || kind === "lost" ? JSON.stringify(messages.get(m.id).flags).includes(t.name) : null,
            damageWhispers: [...messages.values()].slice(k).filter(x => x.flags?.pf2e?.damageTaken).map(x => x.whisper?.length ?? 0), gmNote: [...messages.values()].slice(k).some(x => /ledger message is gone/.test(x.content ?? "")) };
    }
    // (UI sweep 12-21: Flying Flame's second target refuses its damage — the partly applied card lets the GM exclude that untouched row, not the
    // one already hit; Apply then finishes.)
    {
        const t = person("partial Hit"), b = person("partial Refused");
        const m = await open("Flying Flame", [t, b]);
        ready(m);
        const orig = b.actor.applyDamage.bind(b.actor);
        b.actor.applyDamage = async () => { throw new Error("refused"); };
        const first = await op(m, "apply");
        const rows = flag(m).targets;
        const touched = (await op(m, "target", { targetId: rows[0].id, patch: { excluded: true } })).status;
        const fresh = (await op(m, "target", { targetId: rows[1].id, patch: { excluded: true } })).status;
        b.actor.applyDamage = orig;
        const second = await op(m, "apply");
        out["ui:partialExclude"] = { first: first.status, touched, fresh, second: second.status, hp: [t.actor.hp, b.actor.hp], excluded: flag(m).targets.map(row => Boolean(row.excluded)) };
    }
    for (const kind of ["pair", "failed"]) {
        const t = person(`${kind} Patient`), b = person(`${kind} Extra`);
        const m = await open("Ocean's Balm", kind === "pair" ? [t, b] : [t]);
        flag(m).healing = { total: 6 };
        t.actor.fails = kind === "failed";
        const heal = t.actor.applyDamage.bind(t.actor);
        if (kind === "failed") t.actor.applyDamage = async c => { if (t.actor.fails) throw new Error("no"); return heal(c); };
        const r = await op(m, "apply");
        t.actor.fails = false;
        const r2 = await op(m, "apply");
        out[`hold:${kind}`] = { first: r.status, second: r2.status, hp: [t.actor.hp, b.actor.hp], immunities: t.actor.itemTypes.effect.filter(e => e.flags?.[ID]?.immunity).length, excluded: flag(m).targets.map(row => row.excluded) };
    }
    const region = put({ id: "simultaneous", uuid: "Scene.scene.Region.simultaneous", parent: scene, flags: {}, shapes: [{ x: 1, y: 2 }], testPoint: () => false });
    onRegionCreated(region, {}, "gm");
    globalThis[Symbol.for(`${ID}.regionsMade`)].get(region.uuid).at = Date.now() + 5;
    const c1 = await open("Scorching Column", []), c2 = await open("Scorching Column", []);
    const write = messages.get(c1.id).update.bind(messages.get(c1.id));
    messages.get(c1.id).update = async d => { await new Promise(resolve => setTimeout(resolve, 20)); return write(d); };
    const race = await Promise.all([c1, c2].map(x => op(x, "useRegion", { regionUuid: region.uuid })));
    out["hold:race"] = { results: race.map(x => x.status), bound: [flag(c1).regionUuid, flag(c2).regionUuid] };
    scene.made = [];
    const placements = [{ entry: { name: "Hedge", length: 10, width: 5, difficult: true }, kind: "region", point: { x: 0, y: 0 } }, { entry: { name: "Hedge", length: 10, width: 5, difficult: true }, kind: "region", point: { x: 100, y: 0 } }];
    const cm = await open("Crawling Fire", []);
    await as(player, cm, "stageCreations", { placements, sceneId: "scene" });
    const create = scene.createEmbeddedDocuments;
    let calls = 0;
    scene.createEmbeddedDocuments = async (...args) => (++calls === 2 ? [] : create.apply(scene, args));
    const v1 = await op(cm, "apply");
    const mid = { placed: flag(cm).creationsPlaced, made: scene.made.length, log: flag(cm).log.some(line => /Placed/.test(line)) };
    scene.createEmbeddedDocuments = create;
    const v2 = await op(cm, "apply");
    out["hold:creations"] = { first: v1.status, mid, second: v2.status, made: scene.made.length, placed: flag(cm).creationsPlaced };
    // (A step with nothing to read back — the tracker — throws: the GM says whether it happened.)
    const sc = await open("Scorching Column", []);
    const makeItems = actor.createEmbeddedDocuments;
    actor.createEmbeddedDocuments = async () => { actor.createEmbeddedDocuments = makeItems; throw new Error("lost connection"); };
    const u1 = await op(sc, "apply");
    const u2 = await op(sc, "apply");
    const u3 = await op(sc, "reconcile", { choice: "again", key: u2.steps?.[0] });
    out["hold:unknown"] = { first: u1.status, second: u2.status, steps: u2.steps, third: u3.status, status: flag(sc).status };
}

// Astra's recheck on e36a3dc: the area and its creatures in one write; a creation made then an error; the card's scene gone; the confirmation's
// record refused; healing that errors while something else changes the creature.
{
    const region = put({ id: "veto-r", uuid: "Scene.scene.Region.veto-r", parent: scene, flags: {}, shapes: [{ x: 1, y: 2 }], testPoint: () => false });
    onRegionCreated(region, {}, "gm");
    globalThis[Symbol.for(`${ID}.regionsMade`)].get(region.uuid).at = Date.now() + 5;
    const inside = person("Inside");
    const m = await open("Scorching Column", []);
    messages.get(m.id).veto = () => true;
    const first = await op(m, "useRegion", { regionUuid: region.uuid, tokenUuids: [inside.uuid] });
    const mid = { bound: flag(m).regionUuid, rows: flag(m).targets.length };
    messages.get(m.id).veto = null;
    const second = await op(m, "useRegion", { regionUuid: region.uuid, tokenUuids: [inside.uuid] });
    out["recheck:region"] = { first: first.status, mid, second: second.status, bound: flag(m).regionUuid, rows: flag(m).targets.length };
    const create = scene.createEmbeddedDocuments, scenes = game.scenes.get;
    for (const mode of ["late", "gone", "record"]) {
        scene.made = []; elsewhere.made = []; scene.regions = [];
        const placements = [{ entry: { name: "Hedge", length: 10, width: 5, difficult: true }, kind: "region", point: { x: 0, y: 0 } }];
        const c = await open("Crawling Fire", []);
        if (mode === "record") await op(c, "apply");
        await as(player, c, "stageCreations", { placements, sceneId: "scene" });
        if (mode === "late") scene.createEmbeddedDocuments = async (...args) => { await create.apply(scene, args); throw Error("after create"); };
        if (mode === "gone") { game.scenes.get = () => null; canvas.scene = elsewhere; }
        let writes = 0;
        if (mode === "record") messages.get(c.id).veto = () => ++writes === 2;
        const action = mode === "record" ? "placeCreations" : "apply";
        const r1 = await op(c, action);
        scene.createEmbeddedDocuments = create; game.scenes.get = scenes; canvas.scene = scene; messages.get(c.id).veto = null;
        const r2 = await op(c, action);
        out[`recheck:${mode}`] = { first: r1.status, second: r2.status, onCardScene: scene.made.length, elsewhere: elsewhere.made.length, placed: flag(c).creationsPlaced };
    }
    const t = person("Injured");
    const b = await open("Ocean's Balm", [t]);
    flag(b).healing = { total: 6 };
    const heal = t.actor.applyDamage.bind(t.actor);
    t.actor.applyDamage = async () => { t.actor.hp -= 1; throw Error("concurrent injury"); };
    const i1 = await op(b, "apply");
    const hurt = { hp: t.actor.hp, effects: t.actor.itemTypes.effect.length };
    t.actor.applyDamage = heal;
    const i2 = await op(b, "reconcile", { key: i1.steps?.[0] ?? flag(b).uncertain?.[0], choice: "again" });
    out["recheck:injury"] = { first: i1.status, mid: hurt, second: i2.status, hp: t.actor.hp, immunities: t.actor.itemTypes.effect.filter(e => e.flags?.[ID]?.immunity).length };
}

// Astra's second recheck: a hidden occupant whose ledger write landed while the card's didn't counts for nothing — retried with another area
// or the same one (once); staging is locked once making creations has begun.
{
    const mkRegion = id => { const r = put({ id, uuid: `Scene.scene.Region.${id}`, parent: scene, flags: {}, shapes: [{ x: 1, y: 2 }], testPoint: () => false }); onRegionCreated(r, {}, "gm"); globalThis[Symbol.for(`${ID}.regionsMade`)].get(r.uuid).at = Date.now() + 5; return r; };
    for (const mode of ["alternative", "same"]) {
        const a = person(`${mode} HiddenA`); a.hidden = true;
        const m = await open("Scorching Column", [a]);
        const inside = person(`${mode} Inside`); inside.hidden = true;
        const first = mkRegion(`${mode}-first`);
        let w = 0;
        messages.get(m.id).veto = () => ++w === 1;
        const r1 = await op(m, "useRegion", { regionUuid: first.uuid, tokenUuids: [inside.uuid] });
        messages.get(m.id).veto = null;
        const counted = () => { const s = flag(m); const raw = messages.get(s.ledgerId).flags[ID].ledger.targets; return raw.filter(row => s.secretIds.includes(row.id)).map(row => row.name); };
        const afterFail = counted();
        const r2 = mode === "same" ? await op(m, "useRegion", { regionUuid: first.uuid, tokenUuids: [inside.uuid] }) : await op(m, "useRegion", { regionUuid: mkRegion(`${mode}-alt`).uuid, tokenUuids: [person(`${mode} Other`).uuid] });
        out[`recheck2:${mode}`] = { first: r1.status, afterFail, second: r2.status, counted: counted(), public: flag(m).targets.map(row => row.name) };
    }
    scene.made = []; scene.regions = [];
    const placements = [{ entry: { name: "Hedge", length: 10, width: 5, difficult: true }, kind: "region", point: { x: 0, y: 0 } }];
    const c = await open("Crawling Fire", []);
    await op(c, "apply");
    await as(player, c, "stageCreations", { placements, sceneId: "scene" });
    let writes = 0;
    messages.get(c.id).veto = () => ++writes === 2;
    const p1 = await op(c, "placeCreations");
    messages.get(c.id).veto = null;
    const restage = await as(player, c, "stageCreations", { placements: [{ ...placements[0], point: { x: 900, y: 0 } }], sceneId: "scene" });
    const p2 = await op(c, "placeCreations");
    out["recheck2:restage"] = { first: p1.status, restage: restage.status, second: p2.status, made: scene.made.length, staged: flag(c).stagedCreations[0].point.x, real: scene.regions.at(-1)?.shapes?.[0]?.x };
}

// Astra's pass on 3ab4a36, legacy cards (no listed ids): the ledger's rows as they stand are listed first; a new hidden row from a half-landed
// write still counts for nothing (the veto on the listing itself, or on the card after it).
{
    for (const at of [1, 2]) {
        const a = person(`legacy${at} HiddenA`); a.hidden = true;
        const m = await open("Scorching Column", [a]);
        delete messages.get(m.id).flags[ID].card.secretIds;
        const r = put({ id: `legacy${at}`, uuid: `Scene.scene.Region.legacy${at}`, parent: scene, flags: {}, shapes: [{ x: 1, y: 2 }], testPoint: () => false });
        onRegionCreated(r, {}, "gm"); globalThis[Symbol.for(`${ID}.regionsMade`)].get(r.uuid).at = Date.now() + 5;
        const alt = put({ id: `legacy${at}alt`, uuid: `Scene.scene.Region.legacy${at}alt`, parent: scene, flags: {}, shapes: [{ x: 1, y: 2 }], testPoint: () => false });
        onRegionCreated(alt, {}, "gm"); globalThis[Symbol.for(`${ID}.regionsMade`)].get(alt.uuid).at = Date.now() + 5;
        const inside = person(`legacy${at} Inside`); inside.hidden = true;
        let w = 0;
        messages.get(m.id).veto = () => ++w === at;
        const r1 = await op(m, "useRegion", { regionUuid: r.uuid, tokenUuids: [inside.uuid] });
        messages.get(m.id).veto = null;
        const r2 = await op(m, "useRegion", { regionUuid: alt.uuid, tokenUuids: [person(`legacy${at} Other`).uuid] });
        const s = flag(m);
        out[`legacy:${at}`] = { first: r1.status, second: r2.status, counted: messages.get(s.ledgerId).flags[ID].ledger.targets.filter(row => s.secretIds.includes(row.id)).map(row => row.name) };
    }
}

console.log(JSON.stringify(out));
