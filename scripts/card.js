// The impulse resolution card: one chat message per use of an impulse, holding the plan and what has happened (targets, saves, attack results,
// the damage or healing roll, the answers to its questions). Anyone can roll what they own; the active GM confirms and applies. Every write to the
// card and to other actors goes through the active GM (socket "card-op").
import { MODULE_ID, SOCKET, isActiveGM, escapeHTML, clone, randomID, notifyError, classDC, degreeKey, tokenOf, DamageRollClass, componentsFormula } from "./utils.js";
import { readImpulse } from "../src/reader/impulse-reader.js";
import { resolveSave, resolveAttack, resolveHealing, targetDecisions, saveAdjustment, impulseLifecycle, modePlan, counteracts, DEGREES } from "../src/core/resolve.js";
import { impulseJunctionsFor, overflowEndsAura, roundKey } from "../src/core/kineticist.js";
import { impulseCountsAs, countsAsDomains, nextAttackNumber } from "../src/core/impulse-as.js";
import { applyChange, createEffect, storedRoll } from "./apply.js";
import { startTracker } from "./tracker.js";
import { endKineticAura, applyStance, kineticAuraOf } from "./aura.js";
import { rollImpulseDamage } from "./rolls.js";
import { placeCreations, commitCreations } from "./creations.js";
import { resolveSpellEquivalent, RESOLVED } from "./spells.js";
import { applyArmor } from "./armor.js";
import { blastFamily, renderBlast, blastOps, matterAttack } from "./blast.js";
import { castAsSpell, spellLost, shapedComponents, shapedRaw, attackDefense, spellLikeView } from "./spell-like.js";

import { noticeImmunity } from "./immunity-notice.js";
const DEGREE_LABEL = { criticalSuccess: "Critical Success", success: "Success", failure: "Failure", criticalFailure: "Critical Failure" };
const ATTACK_LABEL = { criticalSuccess: "Critical Hit", success: "Hit", failure: "Miss", criticalFailure: "Critical Miss" };

// ---------------------------------------------------------------- reading an impulse for an actor

/** Extra roll data the impulse texts read from the actor ("@actor.flags.system.kineticist.thermalNimbus"). */
function rollDataPaths(actor) {
    const nimbus = actor?.flags?.system?.kineticist?.thermalNimbus;
    return nimbus ? { "@actor.flags.system.kineticist.thermalNimbus": nimbus } : {};
}

export function planFor(item, actor) {
    const plan = readImpulse(item.toObject ? item.toObject() : item, { level: Number(actor?.level ?? item?.level ?? 1), data: rollDataPaths(actor) });
    plan.source.uuid = item.uuid ?? plan.source.uuid;
    // (Thermal Nimbus: the damage type the stance chose.)
    for (const component of plan.resolution.aura?.triggers?.flatMap(trigger => trigger.damage ?? []) ?? []) {
        if (!component.type && component.typeFrom) component.type = actor?.flags?.system?.kineticist?.thermalNimbus ?? null;
    }
    return plan;
}

/** Is this item an impulse the module resolves (PF2e's or a "+" module's)? Elemental Blast itself is PF2e's. */
export function isImpulse(item) {
    const traits = item?.system?.traits?.value ?? [];
    if (item?.system?.slug === "elemental-blast" || item?.name === "Elemental Blast") return false;
    // (Active Kineticist feats that aren't impulses — Elemental Transformation's Elemental Form — resolve the same way; infusions arm the next blast instead.)
    const active = ["action", "reaction", "free"].includes(item?.system?.actionType?.value);
    return traits.includes("impulse") || (traits.includes("kineticist") && active && !traits.includes("infusion") && item?.type === "feat");
}

// ---------------------------------------------------------------- card state

const stateOf = message => clone(message?.flags?.[MODULE_ID]?.card ?? null);

function targetEntry(token) {
    const document = token.document ?? token;
    const actor = document.actor;
    return { id: randomID(), tokenUuid: document.uuid, actorUuid: actor?.uuid ?? null, name: document.name ?? actor?.name ?? "?", img: document.texture?.src ?? actor?.img ?? "",
        degree: null, total: null, natural: null, excluded: false, applied: false, traits: [...(actor?.traits ?? actor?.system?.traits?.value ?? [])], level: Number(actor?.level ?? 0),
        secret: Boolean(document.hidden), wearsMetalArmor: Boolean(actor?.wornArmor?.material?.type && ["iron", "steel", "cold-iron", "silver", "mithral", "adamantine", "orichalcum", "dawnsilver", "duskwood"].includes(actor.wornArmor.material.type))
            || Boolean(actor?.wornArmor && ["plate", "chain"].includes(actor.wornArmor.group)), ally: false };
}

/**
 * Open a resolution card for a use of an impulse.
 * @param {object} args { item, actor, token, message (the impulse's own chat card), targets (tokens) }
 */
export async function openCard({ item, actor, token = null, message = null, targets = null, repeat = null, season = null }) {
    const plan = repeat ? repeatPlan(planFor(item, actor), repeat) : planFor(item, actor);
    const tokens = [...(targets ?? game.user.targets ?? [])];
    const state = {
        version: 1,
        id: randomID(),
        status: "open",
        itemUuid: item.uuid,
        itemName: item.name,
        sourceActorUuid: actor.uuid,
        sourceTokenUuid: token?.uuid ?? tokenOf(actor)?.uuid ?? null,
        sceneId: (token?.document ?? token)?.parent?.id ?? tokenOf(actor)?.parent?.id ?? canvas.scene?.id ?? null,
        impulseMessageId: message?.id ?? null,
        level: plan.level,
        countsAs: impulseCountsAs(plan.activation.time, countsAsEnabled()),
        dc: null,
        plan,
        mode: null,
        areaChoice: plan.targeting.areaChoices ? 0 : null,
        // (A creature temporarily immune to this impulse starts excluded; the GM can include it.)
        targets: tokens.filter(t => (t.document ?? t).actor).map(targetEntry).map(entry => ({ ...entry, ally: entry.actorUuid === actor.uuid || isAlly(actor, entry), excluded: immuneTo(entry, { plan }, true) })),
        answers: {},
        damage: null,
        healing: null,
        junctions: { offers: repeat ? [] : impulseJunctionsFor(plan, actor.getRollOptions?.() ?? [], { usedThisRound: junctionUsed(actor, token?.uuid ?? tokenOf(actor)?.uuid ?? null) }), accepted: [], choices: {} },
        overflow: !repeat && overflowEndsAura(plan) ? { pending: hasKineticAura(actor) } : null,
        repeat: Boolean(repeat),
        rage: rageTrait(actor, plan),
        log: [],
        user: game.user.id
    };
    if (plan.resolution.modes?.length && plan.resolution.modes.some(mode => mode.sharedDamage || mode.save)) state.mode = null;
    if (plan.resolution.modeChoice?.count > 1) state.modes = [];
    // (Turn the Wheel of Seasons' next season: its own card — its own creatures and rolls — with the season set, no new junction or duration.)
    if (season) Object.assign(state, { mode: season.mode, wheel: { start: season.start, step: season.step, previous: season.previous ?? null }, junctions: { offers: [], accepted: [], choices: {} }, overflow: null });
    // (Counting as a spell: the DC takes spell-DC modifiers too.)
    state.dc = impulseDC(actor, state.countsAs) ?? classDC(actor);
    // (Counting as a Strike or with an attack roll: this turn's multiple attack penalty.)
    state.attackNumber = nextAttackNumber(mapCount(actor));
    // (Counting as a spell: casting rules — a stupefied kineticist's flat check, DC 5 + the value.)
    if (state.countsAs === "spell" && !repeat) state.disrupted = await stupefiedCheck(actor, item.name);
    return requestOp("create", { state });
}

/** A Sustain's repeat: the impulse's own plan once more, or the repeat's stated damage and save (Hell of 1,000,000 Needles, the weeping willow). */
export function repeatPlan(plan, repeat) {
    const out = clone(plan);
    out.kineticist.overflow = false;
    out.kineticist.impulseJunction = false;
    out.lifecycle = { ...out.lifecycle, duration: null, sustained: null, stance: false, replacesPrevious: false };
    out.resolution.terrain = null;
    out.resolution.creations = [];
    out.resolution.effects = (out.resolution.effects ?? []).filter(effect => effect.recipient !== "self");
    out.resolution.sustainRepeat = null;
    out.source.name = `${plan.source.name} (Sustained)`;
    if (repeat.damage) {
        out.resolution.kind = "save";
        out.resolution.sharedDamage = { mode: "text", rollOnce: true, components: repeat.damage, options: [], raw: null };
        out.resolution.check = { roll: "save", statistic: repeat.save?.statistic ?? "reflex", basic: repeat.save?.basic ?? true, against: { dc: "source", statistic: "class" }, adjustment: 0, options: ["area-effect"], traits: [] };
        out.resolution.outcomes = Object.fromEntries(DEGREES.map((degree, index) => [degree, { damage: { multiplier: [0, 0.5, 1, 2][index] }, conditions: [], effects: [], persistent: [], forcedMovement: null, notes: [], unaffected: false }]));
        out.targeting.who = "area";
        if (repeat.enemiesOnly) out.targeting.actorConstraints.predicates.push({ kind: "enemy" });
    }
    return out;
}

/** The world option: 1-action impulses count as Strikes and 2-action impulses as spells. */
export function countsAsEnabled() {
    try { return Boolean(game.settings.get(MODULE_ID, "impulsesAsStrikesAndSpells")); } catch (_) { return false; }
}

/** The impulse statistic, with the extra domains of a Strike or a spell (PF2e's Statistic.extend: modifiers on those selectors apply). */
export function impulseStatistic(actor, countsAs) {
    const statistic = actor?.getStatistic?.("impulse");
    if (!statistic || !countsAs) return statistic ?? null;
    const domains = countsAsDomains(countsAs);
    try { return statistic.extend({ check: { domains: domains.attack }, dc: { domains: domains.dc } }); } catch (_) { return statistic; }
}

function impulseDC(actor, countsAs) {
    const value = Number(impulseStatistic(actor, countsAs)?.dc?.value);
    return Number.isFinite(value) && value > 0 ? value : null;
}

/** Attacks the kineticist made this turn with the module's impulses (and PF2e's blasts), for the multiple attack penalty. */
export function mapCount(actor) {
    const record = actor?.flags?.[MODULE_ID]?.map;
    return record && record.turn === turnKey(actor) ? Number(record.count ?? 0) : 0;
}
function turnKey(actor) {
    const combat = game.combat;
    return combat?.started && combat.combatant?.actor?.id === actor?.id ? `${combat.id}:${combat.round}:${combat.turn}` : null;
}
export async function countAttack(actor, howMany = 1) {
    const key = turnKey(actor);
    if (!key) return;
    await actor.setFlag(MODULE_ID, "map", { turn: key, count: mapCount(actor) + howMany }).catch(() => null);
}

/** A stupefied spellcaster's flat check (DC 5 + the value): on a failure the spell — here the impulse — is lost. */
async function stupefiedCheck(actor, name) {
    const value = Number(actor?.getCondition?.("stupefied")?.value ?? actor?.itemTypes?.condition?.find(c => c.slug === "stupefied")?.value ?? 0);
    if (!value) return null;
    const roll = await new Roll("1d20").evaluate();
    const dc = 5 + value;
    await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor }), flavor: `${escapeHTML(name)}: stupefied flat check (DC ${dc}) — the impulse counts as a spell` });
    return roll.total >= dc ? null : { dc, total: roll.total };
}

function isAlly(actor, entry) {
    const target = fromUuidSync(entry.actorUuid);
    if (!target) return false;
    try { return actor.isAllyOf?.(target) ?? (actor.alliance && actor.alliance === target.alliance); } catch (_) { return false; }
}

function hasKineticAura(actor) {
    return Boolean(kineticAuraOf(actor));
}

/** Barbarians+ Elemental Instinct: while raging, impulses of the instinct's element gain the rage trait (and so does Sustaining them). */
function rageTrait(actor, plan) {
    const options = new Set(actor?.getRollOptions?.() ?? []);
    const raging = options.has("self:effect:rage") || Boolean(actor?.itemTypes?.effect?.some(effect => effect.slug === "effect-rage"));
    return raging && (plan.kineticist?.elements ?? []).some(element => options.has(`elemental-instinct:${element}`));
}

/**
 * The started encounter of the kineticist's own token (not the one the GM is viewing, nor a linked twin's): matched by the token's UUID —
 * scene and token —; with no token named, by the actor's full UUID, only when exactly one encounter has it. Null outside one.
 */
function encounterOf(actor, tokenUuid) {
    const combats = [...(game.combats?.contents ?? game.combats ?? [])];
    if (game.combat && !combats.includes(game.combat)) combats.push(game.combat);
    const started = combats.filter(combat => combat?.started);
    const tokenOfCombatant = c => c.token?.uuid ?? (c.sceneId && c.tokenId ? `Scene.${c.sceneId}.Token.${c.tokenId}` : null);
    if (tokenUuid) return started.find(combat => [...(combat.combatants ?? [])].some(c => tokenOfCombatant(c) === tokenUuid)) ?? null;
    const actorUuid = actor?.uuid ?? null;
    const found = started.filter(combat => actorUuid && [...(combat.combatants ?? [])].some(c => (c.actor?.uuid ?? c.token?.actor?.uuid) === actorUuid));
    return found.length === 1 ? found[0] : null;
}

/** The round's grant in one encounter (each encounter its own: a linked actor in two never overwrites the other's). */
const grantIn = (actor, combat) => actor?.flags?.[MODULE_ID]?.junctionGrants?.[combat.id] ?? null;

function junctionUsed(actor, tokenUuid) {
    // ("You can gain only one impulse junction per round": rounds exist in the kineticist's encounter; outside one there's no limit to track.)
    const combat = encounterOf(actor, tokenUuid);
    if (!combat) return false;
    const key = roundKey(combat, game.time.worldTime);
    return grantIn(actor, combat)?.round === key || actor?.flags?.[MODULE_ID]?.junctionGrant?.round === key || actor?.flags?.[MODULE_ID]?.junctionRound === key;
}

/**
 * At settlement, the round's one impulse junction reserved on the kineticist for this card, in its token's encounter (one per actor at a time):
 * false — and why — when another card already gained it this round there. Outside an encounter there's no round to limit.
 */
async function reserveJunction(actor, state) {
    const combat = encounterOf(actor, state.sourceTokenUuid ?? null);
    if (!combat) return { granted: true };
    const round = roundKey(combat, game.time.worldTime);
    return inCardTurn(`junction:${actor.uuid}`, async () => {
        const flags = actor.flags?.[MODULE_ID] ?? {};
        const grant = grantIn(actor, combat) ?? (flags.junctionGrant?.round === round ? flags.junctionGrant : null);
        if ((grant?.round === round && grant.card !== state.id) || (!grant && flags.junctionRound === round)) return { granted: false, why: "another impulse already gained this round's impulse junction" };
        await actor.setFlag(MODULE_ID, "junctionGrants", { ...(flags.junctionGrants ?? {}), [combat.id]: { round, card: state.id } });
        const stored = grantIn(actor, combat);
        if (stored?.round !== round || stored.card !== state.id) throw new Error("the impulse junction couldn't be reserved");
        return { granted: true };
    });
}

// ---------------------------------------------------------------- the GM's operations

/** Run an operation on the active GM (locally, or over the socket). */
export async function requestOp(op, payload) {
    if (isActiveGM()) return runOp(op, payload, game.user.id);
    if (!game.users.activeGM) throw new Error("An active GM is needed to resolve impulses.");
    game.socket.emit(SOCKET, { type: "card-op", op, payload, userId: game.user.id });
    return { status: "requested" };
}

export async function onSocket(data) {
    if (data?.type !== "card-op" || !isActiveGM()) return;
    try { return await runOp(data.op, data.payload, data.userId); }
    catch (error) { console.error(`${MODULE_ID} | ${data.op} failed`, error); }
}

// (Every edit of one card runs after the one before it, on fresh state: two Apply presses, two saves at once. Shared by duplicate copies of
// the script. Suite review 12-20.)
const CARD_QUEUES = Symbol.for(`${MODULE_ID}.cardQueues`);
function inCardTurn(key, fn) {
    const queues = (globalThis[CARD_QUEUES] ??= new Map());
    const run = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
    const tail = run.catch(() => null);
    queues.set(key, tail);
    tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
    return run;
}

/** Pacifying Infusion's flag taken off the kineticist (its other infusions kept); { safe } once it's seen gone, null when not armed or not removed. */
async function consumePacifying(actor, state, userId) {
    const armed = () => Boolean((fromUuidSync(actor.uuid) ?? actor).flags?.[MODULE_ID]?.nextBlast?.pacifying);
    if (!armed()) return null;
    const others = Object.keys(actor.flags[MODULE_ID].nextBlast).filter(key => key !== "pacifying");
    try { await actor.unsetFlag(MODULE_ID, others.length ? "nextBlast.pacifying" : "nextBlast"); } catch (error) { console.warn(`${MODULE_ID} | Pacifying Infusion`, error); }
    if (armed()) {
        tellUser(userId, `${state.itemName}: Pacifying Infusion couldn't be used up, so this impulse isn't nonlethal; it stays armed.`);
        return null;
    }
    const safe = [...new Set(Object.values(actor.flags?.[MODULE_ID]?.safeElements ?? {}).flat())];
    return { safe: state.plan.targeting?.area ? safe : [] };
}

// ---------------------------------------------------------------- who may do what (checked on the GM's side)

const userOf = userId => (userId === game.user?.id ? game.user : game.users?.get?.(userId) ?? null);
function owns(actor, user) {
    if (!actor || !user) return false;
    if (user.isGM) return true;
    if (typeof actor.testUserPermission === "function") return actor.testUserPermission(user, "OWNER");
    return user.id === game.user?.id && Boolean(actor.isOwner);
}
// (What a kineticist's owner may change on the card: their own choices and rolls. The GM's questions, exclusions and set degrees are the GM's.)
const OWNER_PATCH = new Set(["mode", "modes", "damage", "healing", "healingVariant", "areaChoice", "answers", "junctions", "counteract"]);
const OWNER_ANSWERS = new Set(["element", "actions", "blastMode", "damageType", "casterChoice"]);
const ROLL_PATCH = new Set(["degree", "total", "natural"]);
// (Once applied, only these go on: a spell resolved, creations staged and confirmed.)
const AFTER_APPLY = new Set(["spell", "spellSettle", "stageCreations", "placeCreations", "nextSeason"]);

function refusal(op, payload, userId, card) {
    const user = userOf(userId);
    if (!user) return "an unknown user asked";
    if (op === "create") return owns(fromUuidSync(payload?.state?.sourceActorUuid), user) ? null : "only the kineticist's owner can use its impulses";
    if (!card) return "the card is gone";
    const { state } = card;
    const status = state.status;
    if (status === "cancelled") return "the card was cancelled";
    if (status === "applied" && !AFTER_APPLY.has(op)) return "the card is already applied";
    if (["applying", "partial"].includes(status) && !["apply", "target", "reconcile"].includes(op)) return "the card is being applied";
    if (op === "placeCreations" && status !== "applied") return "creations are placed when the card is applied";
    const caster = fromUuidSync(state.sourceActorUuid);
    if (user.isGM) return null;
    const owner = owns(caster, user);
    switch (op) {
        case "update": {
            if (!owner) return "only the kineticist's owner can change the card";
            const keys = Object.keys(payload.patch ?? {});
            if (keys.some(key => !OWNER_PATCH.has(key))) return "that is the GM's to change";
            if (Object.keys(payload.patch.answers ?? {}).some(key => !OWNER_ANSWERS.has(key))) return "that question is the GM's";
            return null;
        }
        case "target": {
            const row = card.row(payload.targetId);
            if (!row) return "that row is gone";
            if (Object.keys(payload.patch ?? {}).some(key => !ROLL_PATCH.has(key))) return "that is the GM's to change";
            if (row.degree) return "it's already rolled";
            const attack = Boolean(state.plan.resolution.attack || (state.plan.resolution.blast && !state.plan.resolution.blast.native));
            return (attack ? owner : owns(fromUuidSync(row.actorUuid), user)) ? null : "only its owner can roll that";
        }
        case "apply": case "reconcile": case "placeCreations": case "spellSettle": return "the GM applies";
        case "nextSeason": return owner ? null : "only the kineticist's owner can turn the season";
        default: return owner ? null : "only the kineticist's owner can do that";
    }
}

async function runOp(op, payload, userId) {
    const handler = OPS[op];
    if (!handler) throw new Error(`Unknown card operation: ${op}`);
    const run = async () => {
        const card = op === "create" ? null : loadCard(payload?.messageId);
        const why = refusal(op, payload, userId, card);
        if (why) {
            tellUser(userId, `${card?.state?.itemName ?? "Impulse"}: ${why}.`);
            return { status: "refused", reason: why };
        }
        return handler(payload, userId, card);
    };
    return payload?.messageId ? inCardTurn(payload.messageId, run) : run();
}

function tellUser(userId, text) {
    if (userId === game.user?.id) ui.notifications?.warn?.(text);
    else game.socket?.emit?.(SOCKET, { type: "notice", userId, text });
}

// ---------------------------------------------------------------- one card, read fresh: its public state and the GM's ledger

// (Hidden creatures' rows and what was applied to them live in a GM-whispered ledger message, never in the public card. Suite review 12-20.)
// (Only the rows the stored card lists — by id, no names — count: a ledger write that landed while the card's didn't adds nothing.)
function ledgerOf(state) {
    const message = state?.ledgerId ? game.messages.get(state.ledgerId) : null;
    const ledger = message?.flags?.[MODULE_ID]?.ledger ? clone(message.flags[MODULE_ID].ledger) : { cardId: state?.id ?? null, targets: [], log: [] };
    if (Array.isArray(state?.secretIds)) ledger.targets = ledger.targets.filter(row => state.secretIds.includes(row.id));
    return ledger;
}

function loadCard(messageId) {
    const message = game.messages.get(messageId);
    const state = stateOf(message);
    if (!state) return null;
    const ledger = ledgerOf(state);
    const loadedIds = ledger.targets.map(row => row.id);
    return {
        message, state, ledger,
        // (A ledger the card names that isn't there: its hidden rows can't be read, so nothing is written over it.)
        ledgerLost: Boolean(state.ledgerId) && !game.messages.get(state.ledgerId),
        rows: () => [...state.targets, ...ledger.targets],
        row: id => state.targets.find(entry => entry.id === id) ?? ledger.targets.find(entry => entry.id === id) ?? null,
        save: async () => {
            if (Boolean(state.ledgerId) && !game.messages.get(state.ledgerId)) return false;
            // (A card from before ids were listed: its ledger's rows as they stand are listed and checked first, before any new row joins.)
            if (!Array.isArray(state.secretIds) && state.ledgerId) {
                const listed = loadedIds;
                await message.update({ [`flags.${MODULE_ID}.card.secretIds`]: listed }).catch(() => null);
                const stored = (game.messages.get(message.id) ?? message).flags?.[MODULE_ID]?.card?.secretIds;
                if (!Array.isArray(stored) || stable(stored) !== stable(listed)) return false;
            }
            return saveCard(message, state, ledger);
        }
    };
}

const gmIds = () => (ChatMessage.getWhisperRecipients?.("GM") ?? []).map(user => user.id);
const isHiddenToken = uuid => Boolean(uuid && fromUuidSync(uuid)?.hidden);

/** Write a card: newly hidden rows moved to the ledger first, the ledger before the card, each write checked. False when one didn't land. */
async function saveCard(message, state, ledger) {
    for (const row of [...state.targets]) {
        if (!row.secret && !isHiddenToken(row.tokenUuid)) continue;
        row.secret = true;
        state.targets.splice(state.targets.indexOf(row), 1);
        ledger.targets.push(row);
    }
    state.secretIds = ledger.targets.map(row => row.id);
    if (ledger.targets.length || ledger.log.length) {
        const existing = state.ledgerId ? game.messages.get(state.ledgerId) : null;
        if (existing) await existing.update({ [`flags.${MODULE_ID}.ledger`]: ledger }).catch(error => console.warn(`${MODULE_ID} | ledger`, error));
        else {
            const made = await ChatMessage.create({ speaker: message?.speaker ?? {}, whisper: gmIds(), content: `<p><strong>${escapeHTML(state.itemName)}</strong>: hidden creatures on its card (GM only).</p>`,
                flags: { [MODULE_ID]: { ledger } } }).catch(error => (console.warn(`${MODULE_ID} | ledger`, error), null));
            if (made) state.ledgerId = made.id;
        }
        const stored = state.ledgerId ? game.messages.get(state.ledgerId)?.flags?.[MODULE_ID]?.ledger : null;
        if (!stored || stable(stored) !== stable(ledger)) return false;
    }
    if (!message) return true;
    await message.update({ [`flags.${MODULE_ID}.card`]: state }).catch(error => console.warn(`${MODULE_ID} | card`, error));
    const stored = (game.messages.get(message.id) ?? message).flags?.[MODULE_ID]?.card;
    return Boolean(stored) && stable(stored) === stable(state);
}

/** JSON with every object's keys sorted: a stored flag compared with what was written, whatever order Foundry's merge left its keys in. */
function stable(value) {
    if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
    if (value && typeof value === "object") return `{${Object.keys(value).filter(key => value[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
    return JSON.stringify(value) ?? "null";
}

/** A patch merged into the state (objects merged key by key; arrays and values replaced). */
/** The plan of what the card has selected: its mode (a season; the option with a save among two chosen), or the impulse's own. */
function selectedPlan(state) {
    return state.mode ? modePlan(state.plan, state.mode) : state.plan;
}

/** Two options chosen in the printed order (Usurp the Lunar Reins): distinct, at most the count; the one with a save is the card's mode. */
function normalizeChoice(state) {
    const choice = state.plan.resolution.modeChoice;
    if (!(choice?.count > 1)) return;
    const labels = (state.plan.resolution.modes ?? []).map(mode => mode.label);
    // (The first ones chosen, up to the count — a third is refused, never swapped in —, then put in the printed order.)
    const wanted = [...new Set((state.modes ?? []).filter(label => labels.includes(label)))].slice(0, choice.count);
    state.modes = labels.filter(label => wanted.includes(label));
    state.mode = state.modes.find(label => state.plan.resolution.modes.find(mode => mode.label === label)?.save) ?? null;
}

function mergePatch(target, patch) {
    for (const [key, value] of Object.entries(patch ?? {})) {
        if (value && typeof value === "object" && !Array.isArray(value) && target[key] && typeof target[key] === "object" && !Array.isArray(target[key])) mergePatch(target[key], value);
        else target[key] = clone(value);
    }
    return target;
}

/** The card's scene: where its impulse was used. */
function cardSceneId(state, message) {
    return state.sceneId ?? fromUuidSync(state.sourceTokenUuid)?.parent?.id ?? message?.speaker?.scene ?? null;
}

/** The printed number of targets: "up to three creatures", or a single target ("a willing living creature"). */
function targetLimit(plan) {
    const limits = [plan?.targeting?.maxTargets, plan?.targeting?.target?.count].map(Number).filter(value => Number.isFinite(value) && value > 0);
    return limits.length ? Math.min(...limits) : null;
}

/** Tokens added to a card's rows (in memory; the caller saves): on its scene, one creature once, within its limit. */
function admitTokens(card, tokenUuids) {
    const { state } = card;
    const actor = fromUuidSync(state.sourceActorUuid);
    const rows = card.rows();
    const fresh = [];
    for (const uuid of tokenUuids ?? []) {
        const token = fromUuidSync(uuid);
        if (!token?.actor || (token.parent?.id ?? null) !== (cardSceneId(state, card.message) ?? token.parent?.id ?? null)) continue;
        const entry = targetEntry(token);
        entry.ally = isAlly(actor, entry);
        fresh.push(entry);
    }
    admitRows(state, rows, fresh);
    for (const entry of fresh) if (rows.includes(entry)) (entry.secret ? card.ledger.targets : state.targets).push(entry);
}

// (A row's place on the card: one creature once — a linked actor's second token is the same creature —, and no more than the printed number.)
function admitRows(state, rows, entries) {
    const max = targetLimit(state.plan);
    for (const entry of entries) {
        if (rows.some(row => row.tokenUuid === entry.tokenUuid)) continue;
        const same = rows.find(row => row.actorUuid && row.actorUuid === entry.actorUuid && !row.excluded);
        if (same) Object.assign(entry, { excluded: true, problem: "the same creature as another row" });
        else if (max && !entry.excluded && rows.filter(row => !row.excluded).length >= max) Object.assign(entry, { excluded: true, problem: `over the limit of ${max}` });
        rows.push(entry);
    }
}

const OPS = {
    async create({ state }, userId) {
        const actor = fromUuidSync(state.sourceActorUuid);
        // (A new card starts open and empty of results, whatever the asking client sent.)
        Object.assign(state, { status: "open", receipts: {}, pending: null, log: [], missing: [], failures: [], ledgerId: null, secretIds: [], creationsPlaced: false, stagedCreations: null, spellResolved: false, spellOutcome: null, spellLog: null, regionUuid: null });
        const rows = [];
        admitRows(state, rows, state.targets.map(entry => ({ ...entry, secret: entry.secret || isHiddenToken(entry.tokenUuid) })));
        state.targets = rows.filter(row => !row.secret);
        const ledger = { cardId: state.id, targets: rows.filter(row => row.secret), log: [] };
        if (ledger.targets.length && !(await saveCard(null, state, ledger))) {
            ui.notifications?.error?.(`${state.itemName}: its hidden creatures couldn't be kept private, so no card was posted.`);
            return { status: "failed" };
        }
        // (Pacifying Infusion armed: this impulse — the next action — gains the nonlethal trait; with an area, the Safe Elements creatures can
        // be left out. Used up here on the GM's side, one card at a time per kineticist, and granted only once the flag is seen gone.)
        state.pacifying = null;
        if (!state.repeat && !state.wheel && actor) state.pacifying = await inCardTurn(`pacifying:${actor.uuid}`, () => consumePacifying(actor, state, userId));
        const message = await ChatMessage.create({
            speaker: ChatMessage.getSpeaker({ actor }),
            content: `<div class="pf2e-kin-card-title"><strong>${escapeHTML(state.itemName)}</strong> — impulse resolution</div>`,
            flags: { [MODULE_ID]: { card: state } }
        });
        // (Counting as a spell: the spell module's casting rules — counterspell offers, casting conditions, spellshapes — on this card.)
        if (message && state.countsAs === "spell" && !state.disrupted && !state.repeat) {
            // (Its results stay on the message in the spell module's flags; the card reads them live.)
            try { await castAsSpell(message, state, actor); } catch (error) { console.warn(`${MODULE_ID} | the spell module's casting rules`, error); }
        }
        return { status: "created", messageId: message?.id };
    },
    async update({ patch }, userId, card) {
        const { state } = card;
        // (A later season's card: its season is set by the wheel, not chosen.)
        if (state.wheel?.step > 1 && ["mode", "modes"].some(key => key in (patch ?? {}))) {
            tellUser(userId, `${state.itemName}: this round's season is set by the wheel.`);
            return { status: "refused", reason: "the season is set by the wheel" };
        }
        const before = JSON.stringify([state.mode ?? null, state.modes ?? null]);
        mergePatch(state, patch);
        if ("modes" in (patch ?? {})) normalizeChoice(state);
        // (A changed selection: the rolls made for the old one no longer count.)
        if (JSON.stringify([state.mode ?? null, state.modes ?? null]) !== before) {
            for (const row of card.rows()) { delete row.degree; delete row.total; delete row.natural; }
            state.damage = null;
        }
        return { status: (await card.save()) ? "updated" : "failed" };
    },
    /** Pacifying Infusion with an area: the creatures designated with Safe Elements left out (the kineticist's choice). */
    async excludeSafe(payload, userId, card) {
        const safe = card.state.pacifying?.safe ?? [];
        if (!safe.length) return { status: "refused", reason: "no Safe Elements creatures to exclude" };
        let count = 0;
        for (const row of card.rows()) if (safe.includes(row.actorUuid) && !row.excluded) { row.excluded = true; row.safeExcluded = true; count++; }
        return { status: (await card.save()) ? "updated" : "failed", count };
    },
    /** Turn the Wheel of Seasons: the next season's card, once per season, up to the fourth. */
    async nextSeason(payload, userId, card) {
        const { state } = card;
        const next = nextSeasonOf(state);
        if (!next) return { status: "refused", reason: "there's no next season" };
        if (state.nextSeasonCard) return { status: "refused", reason: "the next season's card is already up" };
        state.nextSeasonCard = "pending";
        if (!(await card.save())) return { status: "failed" };
        const item = await fromUuid(state.itemUuid).catch(() => null);
        const actor = await fromUuid(state.sourceActorUuid).catch(() => null);
        const token = state.sourceTokenUuid ? await fromUuid(state.sourceTokenUuid).catch(() => null) : null;
        let made = null;
        try { made = item && actor ? await openCard({ item, actor, token, targets: [], season: next }) : null; }
        catch (error) { console.error(`${MODULE_ID} | next season`, error); }
        state.nextSeasonCard = made?.messageId ?? null;
        await card.save();
        return made?.messageId ? { status: "opened", messageId: made.messageId } : { status: "failed" };
    },
    async target({ targetId, patch }, userId, card) {
        const row = card.row(targetId);
        if (!row) return { status: "locked" };
        // (Being applied: only the GM's exclusion of a row nothing has reached yet.)
        if (card.state.status !== "open" && (Object.keys(patch).some(key => key !== "excluded") || !untouched(card.state, row) || card.state.status !== "partial")) return { status: "locked" };
        Object.assign(row, patch);
        if ("excluded" in patch && !patch.excluded) delete row.problem;
        return { status: (await card.save()) ? "updated" : "failed" };
    },
    async addTargets({ tokenUuids }, userId, card) {
        admitTokens(card, tokenUuids);
        return { status: (await card.save()) ? "updated" : "failed" };
    },
    async apply(payload, userId, card) {
        return applyCard(card, payload);
    },
    async reconcile(payload, userId, card) {
        return applyCard(card, payload);
    },
    /** A spell-equivalent through the spell module; repeatable (a wall's region drawn and selected first, then again). */
    async spell(payload, userId, card) {
        const { message, state } = card;
        // (Checked at dispatch, on the card as stored: lost to a flat check or a counterspell, or already resolved.)
        const why = spellRefusal(state, message);
        if (why) { tellUser(userId, `${state.itemName}: ${why}.`); return { status: "refused", reason: why }; }
        const actor = await fromUuid(state.sourceActorUuid);
        if (!actor) return { status: "refused", reason: "the kineticist is gone" };
        const item = await fromUuid(state.itemUuid).catch(() => null);
        const rows = card.rows().filter(row => !row.excluded);
        const { map: targets } = await documentsFor(rows);
        // (Reserved first, and the reservation checked: a card that couldn't record it casts nothing.)
        state.spellOutcome = "dispatching";
        if (!(await card.save())) return { status: "failed", reason: "the card couldn't record the attempt; nothing was cast" };
        const result = await resolveSpellEquivalent(actor, state.plan, { sourceActor: actor, item, plan: state.plan, instanceId: state.id, targets, rows, shapeMessageId: spellLikeView(message) ? message.id : null }, state);
        if (!result) { state.spellOutcome = null; await card.save(); return { status: "refused", reason: "it has no spell" }; }
        state.spellOutcome = result.outcome;
        state.spellResolved = RESOLVED.has(result.outcome);
        state.spellLog = result.line;
        // (Not recorded: the stored card still says "dispatching", and the GM settles it — never cast again on its own.)
        if (!(await card.save())) { notifyError(state.itemName, new Error(`the spell went out (${result.outcome}) but the card couldn't record it; the GM settles it on the card`)); return { status: "reconcile", outcome: result.outcome, log: [result.line] }; }
        return { status: result.outcome, log: [result.line] };
    },
    /** The GM settles a spell whose outcome wasn't recorded: it went through ("done") or it can be cast again ("again"). */
    async spellSettle({ choice }, userId, card) {
        const { state } = card;
        if (state.spellOutcome !== "dispatching") return { status: "refused", reason: "nothing to settle" };
        if (choice === "done") Object.assign(state, { spellOutcome: "applied", spellResolved: true, spellLog: `${state.spellLog ?? ""} (settled by the GM: it went through)`.trim() });
        else if (choice === "again") Object.assign(state, { spellOutcome: "cancelled", spellResolved: false });
        else return { status: "refused", reason: "choose done or again" };
        return { status: (await card.save()) ? "settled" : "failed" };
    },
    async cancel(payload, userId, card) {
        card.state.status = "cancelled";
        return { status: (await card.save()) ? "cancelled" : "failed" };
    },
    /** The impulse's area: a Region the asking user placed on the card's scene after the card, not another card's. */
    async useRegion({ regionUuid, tokenUuids }, userId, card) {
        const { state, message } = card;
        const region = fromUuidSync(regionUuid);
        // (Claims of one Region run one after another, each checked against the others' stored cards after the last one's write landed.)
        const claimed = await inCardTurn(`region:${regionUuid}`, async () => {
            const why = regionRefusal(region, state, message, userId);
            if (why) { tellUser(userId, `${state.itemName}: ${why}.`); return { status: "refused", reason: why }; }
            // (The area and the creatures in it written together: both land or the card says it failed, and asking again is safe.)
            state.regionUuid = region.uuid;
            state.areaCenter = { x: region.shapes?.[0]?.x ?? null, y: region.shapes?.[0]?.y ?? null };
            admitTokens(card, tokenUuids);
            if (await card.save()) return null;
            tellUser(userId, `${state.itemName}: the area couldn't be saved on the card; use it again.`);
            return { status: "failed" };
        });
        if (claimed) return claimed;
        return { status: "updated" };
    },
    /** Creations' points staged by the owner on the card's scene; made when the GM applies (or confirms after). */
    async stageCreations({ placements, sceneId }, userId, card) {
        const { state, message } = card;
        // (Once making them has begun, the points stay as they were: a retry finds what was made, never a different list.)
        if (state.creationsPlaced || state.pending === "creations" || state.placedCreations?.length) return { status: "locked" };
        if (sceneId !== cardSceneId(state, message)) { tellUser(userId, `${state.itemName}: place its creations on the scene where it was used.`); return { status: "refused" }; }
        state.stagedCreations = placements;
        return { status: (await card.save()) ? "staged" : "failed" };
    },
    ...blastOps
};

/** The season after this card's (four in all, from the starting one), or null. */
function nextSeasonOf(state) {
    if (!state.plan?.resolution?.modeChoice?.cycle || state.status !== "applied" || !state.mode) return null;
    const labels = (state.plan.resolution.modes ?? []).map(mode => mode.label);
    const step = state.wheel?.step ?? 1;
    if (step >= labels.length) return null;
    const index = labels.indexOf(state.mode);
    return { mode: labels[(index + 1) % labels.length], start: state.wheel?.start ?? state.mode, step: step + 1, previous: state.id };
}

/** Why the spell can't be resolved now (null: it can). */
function spellRefusal(state, message) {
    if (!state.plan?.resolution?.spell?.uuid) return "it has no spell";
    if (state.status === "cancelled") return "the card was cancelled";
    if (!["open", "applied"].includes(state.status)) return "the card is being applied";
    if (state.disrupted) return "the impulse was lost to the stupefied flat check";
    if (state.countsAs === "spell" && spellLost(message)) return `the impulse was lost (${spellLost(message)?.reason ?? "countered"})`;
    if (state.spellOutcome === "dispatching") return "its last attempt wasn't recorded — the GM settles it on the card first";
    if (RESOLVED.has(state.spellOutcome) || (state.spellOutcome === undefined && state.spellResolved)) return "the spell was already resolved";
    return null;
}

/** Other modules' card operations (creations, spells): registered at load to keep imports one-way. */
export function registerOp(name, handler) { OPS[name] = handler; }

// ---------------------------------------------------------------- Regions placed for a card

// (Who placed each Region this session, as Foundry's createRegion hook reports it on every client: a Region carries no author of its own.)
const REGIONS_MADE = Symbol.for(`${MODULE_ID}.regionsMade`);
export function onRegionCreated(region, options, userId) {
    (globalThis[REGIONS_MADE] ??= new Map()).set(region.uuid, { userId, at: Date.now() });
}
const madeBy = region => globalThis[REGIONS_MADE]?.get(region?.uuid) ?? null;

function regionRefusal(region, state, message, userId) {
    if (!region) return "place the impulse's area first";
    if ((region.parent?.id ?? null) !== cardSceneId(state, message)) return "that area is on another scene";
    const made = madeBy(region);
    if (!made || made.userId !== userId) return "use an area you placed for this card (place it again)";
    if (Number(message?.timestamp ?? 0) && made.at < Number(message.timestamp)) return "that area was placed before this card";
    if (region.flags?.[MODULE_ID]?.instance && region.flags[MODULE_ID].instance !== state.id) return "that area belongs to another impulse";
    const taken = game.messages.contents?.some?.(other => other.id !== message?.id && other.flags?.[MODULE_ID]?.card?.regionUuid === region.uuid && other.flags[MODULE_ID].card.status !== "cancelled");
    return taken ? "another card already uses that area" : null;
}

/** The Region the user just placed for this card (their latest on its scene since the card). */
function latestRegionFor(message, state) {
    const scene = game.scenes?.get?.(cardSceneId(state, message)) ?? canvas.scene;
    const regions = [...(scene?.regions ?? [])].filter(region => !regionRefusal(region, state, message, game.user.id));
    return regions.sort((a, b) => (madeBy(b)?.at ?? 0) - (madeBy(a)?.at ?? 0))[0] ?? null;
}

// ---------------------------------------------------------------- rolls (on the clicking user's client)

/** PF2e's convention: the user's "show check dialogs" setting, inverted by a shift-click. */
function skipCheckDialog(event) {
    const show = game.user.settings?.showCheckDialogs ?? true;
    return event?.shiftKey ? show : !show;
}

async function rollSave(message, state, target, event) {
    const actor = await fromUuid(target.actorUuid);
    const source = await fromUuid(state.sourceActorUuid);
    const item = await fromUuid(state.itemUuid);
    const check = selectedPlan(state).resolution.check;
    if (!actor || !check) throw new Error("The target or the save is unavailable.");
    const statistic = actor.saves?.[check.statistic] ?? actor.getStatistic?.(check.statistic);
    if (!statistic) throw new Error(`${actor.name} has no ${check.statistic} save.`);
    const adjustment = saveAdjustment(selectedPlan(state), target, state.answers);
    const modifiers = adjustment ? [new game.pf2e.Modifier({ slug: "impulse-adjustment", label: state.itemName, modifier: adjustment, type: "circumstance" })] : [];
    const roll = await statistic.roll({
        dc: { value: state.dc, label: `${state.itemName} DC` },
        origin: source, item: item ?? undefined,
        extraRollOptions: [...(check.options ?? []), "item:trait:impulse", ...(state.plan.traits ?? []).map(trait => `item:trait:${trait}`), ...(state.plan.targeting.area ? ["area-effect"] : []), ...countsAsDomains(state.countsAs).options],
        traits: [...new Set([...(state.plan.traits ?? []), ...(check.traits ?? []), ...countsAsDomains(state.countsAs).traits])],
        modifiers,
        skipDialog: skipCheckDialog(event),
        // (A hidden creature's save: the GMs only.)
        ...(target.secret ? { rollMode: "gmroll" } : {}),
        createMessage: true
    });
    if (!roll) return;
    const degree = degreeKey(roll.degreeOfSuccess ?? roll.options?.degreeOfSuccess);
    const natural = roll.dice?.[0]?.results?.find(result => result.active)?.result ?? null;
    await requestOp("target", { messageId: message.id, targetId: target.id, patch: { degree, total: roll.total, natural } });
}

async function rollAttack(message, state, target, index, event) {
    // (Matter Blast: the module's own impulse attack from its element table.)
    if (state.plan.resolution.blast?.elements) {
        const result = await matterAttack(state, target, Math.min(3, Number(state.attackNumber ?? 1) + index));
        if (result) await requestOp("target", { messageId: message.id, targetId: target.id, patch: { degree: result.degree, total: result.total } });
        return;
    }
    const source = await fromUuid(state.sourceActorUuid);
    const actor = await fromUuid(target.actorUuid);
    const item = await fromUuid(state.itemUuid);
    const statistic = impulseStatistic(source, state.countsAs);
    if (!statistic || !actor) throw new Error("The kineticist's impulse attack or the target is unavailable.");
    const attack = state.plan.resolution.attack;
    // ("All three attacks count toward your multiple attack penalty, but it doesn't increase until after all the attacks.")
    const attackNumber = attack.mapAfterAll ? Number(state.attackNumber ?? 1) : Math.min(3, Number(state.attackNumber ?? 1) + index);
    const modifiers = [];
    if (attack.targetBonus && (state.answers[`metal:${target.id}`] ?? false)) modifiers.push(new game.pf2e.Modifier({ slug: "metal-target", label: state.itemName, modifier: attack.targetBonus.value, type: attack.targetBonus.type }));
    // (A spellshape's defence switch — Shadow Signet: against Fortitude or Reflex DC instead of AC; the better-for-the-kineticist one, i.e. the lower DC.)
    const defenses = spellLikeView(message) ? attackDefense(message.id) : null;
    const defense = defenses?.length ? defenses.reduce((best, save) => (Number(actor.saves?.[save]?.dc?.value ?? 99) < Number(actor.saves?.[best]?.dc?.value ?? 99) ? save : best)) : "ac";
    const roll = await statistic.roll({
        target: actor, dc: { slug: defense }, attackNumber, item: item ?? undefined, modifiers,
        traits: [...new Set([...state.plan.traits, ...countsAsDomains(state.countsAs).traits])], extraRollOptions: ["item:trait:impulse", ...state.plan.traits.map(trait => `item:trait:${trait}`), attack.melee ? "melee" : "ranged", `action:cost:${state.plan.activation.time}`, ...countsAsDomains(state.countsAs).options],
        label: `${state.itemName}: impulse attack`, damaging: true, ...(target.secret ? { rollMode: "gmroll" } : {}),
        skipDialog: skipCheckDialog(event)
    });
    if (!roll) return;
    const degree = degreeKey(roll.degreeOfSuccess ?? roll.options?.degreeOfSuccess);
    await requestOp("target", { messageId: message.id, targetId: target.id, patch: { degree, total: roll.total, natural: roll.dice?.[0]?.results?.find(result => result.active)?.result ?? null } });
}

async function rollDamage(message, state, kind = "damage") {
    const source = await fromUuid(state.sourceActorUuid);
    const item = await fromUuid(state.itemUuid);
    const mode = state.mode ? state.plan.resolution.modes.find(entry => entry.label === state.mode) : null;
    const components = kind === "healing" ? state.healingVariant ? state.plan.resolution.healing.variants.find(v => v.when === state.healingVariant)?.components : state.plan.resolution.healing?.components
        : mode?.sharedDamage?.components ?? state.plan.resolution.sharedDamage?.components;
    if (!components?.length) throw new Error("This impulse has no damage to roll.");
    let rollComponents = components, raw = null;
    if (kind !== "healing" && spellLikeView(message)) {
        const shaped = shapedComponents(message.id, components, state.plan.rank);
        if (shaped.changed) { rollComponents = shaped.components; raw = shapedRaw(state.plan.resolution.sharedDamage?.raw, shaped, components); }
    }
    const roll = await rollImpulseDamage({ actor: source, item, components: rollComponents, plan: state.plan, label: kind === "healing" ? "Healing" : "Damage", countsAs: kind === "healing" ? null : state.countsAs, raw });
    if (!roll) return;
    const patch = kind === "healing" ? { healing: { json: JSON.stringify(roll.toJSON()), total: roll.total } } : { damage: { json: JSON.stringify(roll.toJSON()), total: roll.total, formula: roll.formula } };
    await requestOp("update", { messageId: message.id, patch });
}

// ---------------------------------------------------------------- applying (active GM)

/**
 * The rows' documents, each checked against what the card recorded: the token still there, still the same actor, on the card's scene.
 * Returns { map: id → { actor, token }, problems: [{ rowId, text }] }.
 */
async function documentsFor(rows, sceneId = null) {
    const map = new Map(), problems = [];
    for (const row of rows) {
        const token = await fromUuid(row.tokenUuid).catch(() => null);
        const document = token?.document ?? token;
        const actor = document?.actor ?? null;
        let problem = null;
        if (!document) problem = "its token is gone";
        else if (!actor || (row.actorUuid && actor.uuid !== row.actorUuid)) problem = "its token's creature changed";
        else if (sceneId && document.parent?.id && document.parent.id !== sceneId) problem = "its token is on another scene";
        if (problem) problems.push({ rowId: row.id, text: problem });
        else map.set(row.id, { actor, token: document });
    }
    return { map, problems };
}

// (Changes keyed by what they do and to whom, so a retry finds each one's record: "damage:<row>:0".)
// (UI sweep 12-21: a row nothing has reached — no change recorded for it, none pending or uncertain: the one a partly applied card may exclude.)
const rowKey = (key, id) => key.split(":")[1] === id;
function untouched(state, row) {
    if (row.applied) return false;
    const keys = [...Object.keys(state.receipts ?? {}).filter(key => state.receipts[key]), ...(state.uncertain ?? []), ...(state.pending ? [state.pending] : [])];
    return !keys.some(key => rowKey(String(key), row.id));
}

function keyChanges(changes) {
    const seen = new Map();
    return changes.map(change => {
        const base = `${change.op}:${change.target ?? "-"}`;
        const n = seen.get(base) ?? 0;
        seen.set(base, n + 1);
        return { key: `${base}:${n}`, change };
    });
}

const REACHES = { attack: "roll the attack", save: "no save yet" };

/**
 * Apply a card, once. Checked first (the rows' creatures, the rolls it needs, a recipient for healing); then reserved, and each change made
 * and recorded on the card before the next. A change that fails is named and left for a retry (only what failed runs again) or the GM's
 * exclusion of its row; a record that can't be written stops everything until the GM says whether that step happened.
 */
async function applyCard(card, { choice = null, key = null } = {}) {
    const { message, state, ledger } = card;
    if (!["open", "partial", "applying"].includes(state.status)) return { status: "locked" };
    if (state.disrupted) return { status: "disrupted" };
    const plan = selectedPlan(state);
    const r = plan.resolution;
    const sourceActor = await fromUuid(state.sourceActorUuid);
    const sourceToken = state.sourceTokenUuid ? await fromUuid(state.sourceTokenUuid).catch(() => null) : null;
    const item = await fromUuid(state.itemUuid).catch(() => null);
    const sceneId = cardSceneId(state, message);
    if (card.ledgerLost) return stopped(card, "its hidden creatures' ledger message is gone, so nothing was applied — post the impulse again");
    // (Steps whose outcome isn't known — a record that never landed, an error that left no trace to read —: the GM says, one by one.)
    const unsure = new Set(state.uncertain ?? []);
    if (state.pending && !state.receipts?.[state.pending]) unsure.add(state.pending);
    state.pending = null;
    if (choice && key && unsure.has(key)) {
        if (choice === "done") state.receipts = { ...state.receipts, [key]: true };
        unsure.delete(key);
    }
    state.uncertain = [...unsure];
    if (unsure.size) {
        await card.save();
        return { status: "reconcile", steps: [...unsure] };
    }
    const first = state.status === "open";
    if (first) {
        // (A counterspell can be answered after the card posts: checked again now.)
        const lost = state.countsAs === "spell" ? spellLost(message) : null;
        const view = state.countsAs === "spell" ? spellLikeView(message) : null;
        for (const row of card.rows()) if (view?.targetMisses?.includes(row.actorUuid)) Object.assign(row, { excluded: true, missed: true });
        if (lost) {
            state.disrupted = { reason: lost.reason ?? "countered" };
            await card.save();
            return { status: "lost" };
        }
    }
    const included = card.rows().filter(row => !row.excluded);
    const { map: targets, problems } = await documentsFor(included, sceneId);
    const missing = [...problems];
    // (A choice the impulse asks for: the starting season; two different options.)
    const modeChoice = state.plan.resolution.modeChoice;
    if (modeChoice?.cycle && !state.mode) missing.push({ rowId: null, text: "choose the starting season" });
    if (modeChoice?.count > 1 && (state.modes ?? []).length !== modeChoice.count) missing.push({ rowId: null, text: `choose ${modeChoice.count} different options (they take place in the printed order)` });
    // (One creature once, and the printed limit.)
    const seen = new Set();
    for (const row of included) {
        if (row.actorUuid && seen.has(row.actorUuid)) missing.push({ rowId: row.id, text: "the same creature as another row" });
        seen.add(row.actorUuid);
    }
    const max = targetLimit(plan);
    if (max && included.length > max) missing.push({ rowId: null, text: `${included.length} creatures are included; the limit is ${max} — exclude some` });
    const attack = r.kind === "attack" || (r.kind === "blast" && !r.blast?.native);
    if (attack || r.check) for (const row of included) if (!row.degree) missing.push({ rowId: row.id, text: attack ? REACHES.attack : REACHES.save });
    let changes = [];
    if (attack) changes = resolveAttack(plan, { targets: included.filter(t => t.degree), answers: state.answers }).changes;
    else if (r.check) changes = resolveSave(plan, { targets: included, answers: state.answers, damageTaken: state.damageTaken ?? null }).changes;
    // (Turn the Wheel of Seasons' spring: temporary HP to each targeted ally.)
    if (r.modeTempHp) for (const row of included.filter(row => row.ally)) changes.push({ op: "tempHp", target: row.id, amount: r.modeTempHp.amount });
    // (Calcifying Sand: resistance to the triggering attack's physical damage.)
    if (r.reaction?.kind === "resistance") changes.push({ op: "effect", target: "source", effect: { generated: "reaction-resistance", name: `${plan.source.name}: resistance`, rules: [{ key: "Resistance", type: r.reaction.types.includes("physical") ? ["physical"] : r.reaction.types, value: r.reaction.value }], duration: { kind: "source-turn", edge: "end", current: true } } });
    if (r.healing) {
        // (Healing goes to the creatures chosen — the kineticist itself when it's chosen —, never to the kineticist by default.)
        const recipients = included.map(row => ({ ...row, immune: immuneTo(row, state) }));
        for (const row of recipients.filter(t => t.immune)) noticeImmunity({ actor: fromUuidSync(row.actorUuid), target: row.name, blocked: state.plan.source.name, why: "temporarily immune to this impulse" });
        if (!recipients.length) missing.push({ rowId: null, text: "choose who regains Hit Points (target the creature — the kineticist itself too — and add it)" });
        else if (!state.healing) missing.push({ rowId: null, text: "roll the healing first" });
        else changes.push(...resolveHealing(plan, { targets: recipients }).changes.map(change => change.op === "heal" ? { ...change, amount: state.healing.total } : change));
    }
    // Effects the impulse gives (PF2e's linked ones or generated): on the kineticist, or on its targets.
    for (const effect of r.effects ?? []) {
        if (effect.stance || (plan.lifecycle.stance && /^Stance:/.test(effect.name ?? ""))) continue;
        if (r.healing && effect.recipient === "targets") continue;
        const recipients = effect.recipient === "self" || (!card.rows().length && effect.recipient !== "targets") ? ["source"] : effect.recipient === "targets" ? included.map(t => t.id) : [];
        const extra = r.retaliation && effect.recipient === "targets" ? { retaliation: { damage: r.retaliation.damage } } : {};
        for (const id of recipients) changes.push({ op: "effect", target: id, effect: { ...effect, duration: effect.duration ?? plan.lifecycle.duration ?? null, flags: { kind: "impulse-effect", ...extra } } });
    }
    if (r.tempHp && !r.modes) changes.push({ op: "tempHp", target: "source", amount: r.tempHp.amount });
    const notes = [];
    // (The options chosen, in the printed order: each one's own line.)
    if (modeChoice?.count > 1) for (const label of state.modes ?? []) { const mode = state.plan.resolution.modes.find(entry => entry.label === label); if (mode?.text) notes.push(`${label}: ${mode.text}`); }
    if (r.modeTempHp) {
        const others = included.filter(row => !row.ally).map(row => row.name);
        if (others.length) notes.push(`${r.modeLabel}: only allies gain the temporary Hit Points (not ${others.join(", ")}).`);
        notes.push(`${r.modeLabel}: any dying ally rolls a recovery check, and can't get worse than a success.`);
    }
    if (state.pacifying) notes.push("Pacifying Infusion: nonlethal — a creature it reduces to 0 Hit Points is knocked out instead of dying.");
    if (modeChoice?.cycle && state.mode) notes.push(`${state.mode} (season ${state.wheel?.step ?? 1} of ${(state.plan.resolution.modes ?? []).length}).`);
    // Junctions the kineticist accepted.
    // (One per round: a composite impulse's offers are alternatives — one is chosen.)
    const accepted = (state.junctions.accepted ?? []).map(element => state.junctions.offers.find(entry => entry.element === element && !entry.native)).filter(Boolean);
    if (accepted.length > 1) missing.push({ rowId: null, text: "choose one impulse junction (only one per round)" });
    const junctionChanges = [];
    for (const offer of accepted.slice(0, 1)) {
        if (!offer.change) continue;
        const change = clone(offer.change);
        if (change.effect?.generated === "metal-junction") change.effect.flags = { retaliation: { ...change.effect.retaliation, type: state.junctions.choices?.metal ?? "piercing" } };
        if (change.op === "move") { junctionChanges.push({ key: `junction:${offer.element}`, note: "Water impulse junction: move the chosen creature 5 feet (10 in water) — use the target's push button." }); continue; }
        if (change.op === "note") { junctionChanges.push({ key: `junction:${offer.element}`, note: `${offer.label}.` }); continue; }
        junctionChanges.push({ key: `junction:${offer.element}`, change });
    }
    if (changes.some(change => change.op === "damage" && change.amount == null && !change.components) && !state.damage?.json) missing.push({ rowId: null, text: "roll the damage first" });
    if (missing.length) {
        state.missing = missing;
        await card.save();
        return { status: "incomplete", missing };
    }
    state.missing = [];
    const context = { sourceActor, sourceToken, item, plan, instanceId: state.id, occurrence: state.id, damageJSON: state.damage?.json ?? null, healingTotal: state.healing?.total ?? null, dc: state.dc, targets, regionUuid: state.regionUuid ?? null,
        areaCenter: plan.targeting.area && ["burst", "cylinder"].includes(plan.targeting.area.type) && state.areaCenter?.x != null ? state.areaCenter : null, answers: state.answers, countsAs: state.countsAs, nonlethal: Boolean(state.pacifying) };
    // The steps, each with its record key: the changes, then what acts on the scene or the kineticist.
    const steps = keyChanges(changes).map(({ key, change }) => ({ key, change, run: async () => [await applyChange(change, context)] }));
    // (The round's junction reserved when the card settles, then gained — or, already gained by another card this round, not.)
    if (accepted.length) {
        steps.push({ key: "junction-round", retrySafe: true, run: async () => {
            const { granted, why } = await reserveJunction(sourceActor, state);
            state.junctionGranted = granted;
            return granted ? [] : [`Impulse junction not gained: ${why}.`];
        } });
        for (const entry of junctionChanges) steps.push({ key: entry.key, change: entry.change ?? null, run: async () => {
            if (!state.receipts?.["junction-round"]) throw new Error("the round's impulse junction wasn't reserved");
            if (!state.junctionGranted) return [];
            return entry.change ? [await applyChange(entry.change, context)] : [entry.note];
        } });
    }
    if (r.kind === "stance" || plan.lifecycle.stance) steps.push({ key: "stance", run: () => applyStance(sourceActor, plan, context, state) });
    if (r.armor) steps.push({ key: "armor", run: () => applyArmor(sourceActor, plan, context) });
    // (Creations keep their own record of each one made: a retry makes only the rest.)
    if (r.creations?.length && state.stagedCreations?.length && !state.creationsPlaced) steps.push({ key: "creations", retrySafe: true, run: async () => { const made = await commitCreations(state); state.creationsPlaced = true; return [`Placed: ${made.join(", ")}`]; } });
    const lifecycle = impulseLifecycle(plan);
    // (Later seasons ride the first card's duration.)
    if (lifecycle.tracked && !(state.wheel?.step > 1)) steps.push({ key: "tracker", run: () => startTracker(sourceActor, plan, context, state) });
    // Overflow: the kinetic aura deactivates.
    if (state.overflow?.pending) steps.push({ key: "overflow", run: async () => { await endKineticAura(sourceActor, `${plan.source.name} (overflow)`); return ["Overflow: the kinetic aura deactivates."]; } });
    // (The multiple attack penalty: each impulse attack roll, and a 1-action impulse counting as a Strike, adds to this turn's count.)
    const attacks = included.filter(t => t.degree && (r.attack || r.blast?.elements)).length;
    if (attacks || state.countsAs === "strike") steps.push({ key: "attack-count", run: async () => { await countAttack(sourceActor, Math.max(attacks, state.countsAs === "strike" ? 1 : 0)); return []; } });
    // Reserved: nothing else changes the card while it's applied.
    state.status = "applying";
    state.receipts ??= {};
    if (!(await card.save())) return stopped(card, "the card couldn't be reserved for applying; nothing was applied");
    const failed = [], uncertain = [], held = new Set();
    for (const step of steps) {
        if (state.receipts[step.key]) continue;
        const target = step.change?.target ?? null;
        // (A change to a creature whose earlier change didn't land waits for it: the Effect and immunity after the healing.)
        if (target && held.has(target)) continue;
        state.pending = step.key;
        if (!(await card.save())) return stopped(card, "the card couldn't record the next step; nothing more was applied");
        // (Secrecy and the creature read again now: hidden since the rolls, or its token changed since the check.)
        const secret = Boolean(target && ledger.targets.some(row => row.id === target));
        if (target && target !== "source") {
            const { map, problems } = await documentsFor([card.row(target)].filter(Boolean), sceneId);
            if (problems.length || !map.has(target)) {
                failed.push({ key: step.key, text: problems[0]?.text ?? "its row is gone", secret });
                held.add(target);
                state.pending = null;
                continue;
            }
            context.targets.set(target, map.get(target));
        }
        const verify = step.change ? outcomeProbe(step.change, context) : null;
        let lines;
        try { lines = await (secret ? privately(step.run) : step.run()); }
        catch (error) {
            console.error(`${MODULE_ID} | ${step.key} failed`, error);
            const outcome = verify?.() ?? (step.retrySafe ? "unchanged" : "unknown");
            state.pending = null;
            if (outcome === "changed") {
                // (Exactly what it would have done is there: recorded as done, never replayed.)
                lines = [`${step.key}: done, with an error after it (${error.message})`];
            } else {
                (outcome === "unchanged" ? failed : uncertain).push({ key: step.key, text: error.message, secret });
                // (Kept on the card at once: the next step's write carries it, whatever happens after.)
                if (outcome !== "unchanged") state.uncertain = [...new Set([...(state.uncertain ?? []), step.key])];
                if (target) held.add(target);
                continue;
            }
        }
        (secret ? ledger.log : state.log).push(...(lines ?? []));
        state.receipts[step.key] = true;
        state.pending = null;
        if (!(await card.save())) return stopped(card, `“${step.key}” was done but couldn't be recorded — check it, then mark it done or run it again`);
    }
    if (first) state.log.push(...notes);
    if (r.creations?.length && !state.creationsPlaced) state.log.push("Creations: use “Place creations” on the card, then the GM confirms them.");
    if (r.kind === "spell" && !state.spellResolved) state.log.push(`${r.spell.name}: use “Resolve the spell” on the card (the spell module's card follows).`);
    // (A row is applied when every change to it is recorded.)
    const keyed = keyChanges(changes);
    for (const row of included) row.applied = keyed.filter(({ change }) => change.target === row.id).every(({ key }) => state.receipts[key]);
    const outcomes = [...failed, ...uncertain.map(entry => ({ ...entry, text: `${entry.text} — it may or may not have happened` }))];
    state.failures = outcomes.map(({ key, text, secret }) => ({ key, text: secret ? "a hidden creature's change failed (see the GM ledger)" : `${key}: ${text}` }));
    for (const failure of outcomes.filter(entry => entry.secret)) ledger.log.push(`${failure.key} failed — ${failure.text}`);
    const waiting = steps.some(step => !state.receipts[step.key]);
    state.status = outcomes.length || waiting ? "partial" : "applied";
    if (!(await card.save())) return stopped(card, "everything was applied but the card couldn't say so; press Apply again to finish");
    if (failed.length) ui.notifications?.warn?.(`${state.itemName}: ${failed.length} change(s) failed — retry Apply for them, or exclude their rows.`);
    return { status: uncertain.length ? "reconcile" : state.status, log: state.log, failed: outcomes.map(entry => entry.key) };
}

/**
 * After an error, what the change itself would have left: "changed" only on its own evidence (the healing's exact gain, the temporary HP's
 * value, an Effect of this impulse added), "unchanged" when the creature is as it was, "unknown" otherwise — damage too, since resistances
 * make its size unknowable — for the GM to settle. Null for changes with nothing to read.
 */
function outcomeProbe(change, context) {
    if (!["damage", "heal", "tempHp", "effect", "condition"].includes(change.op)) return null;
    const actor = change.target === "source" ? context.sourceActor : context.targets?.get?.(change.target)?.actor;
    if (!actor) return null;
    const hp = () => Number(actor.system?.attributes?.hp?.value ?? actor.hp ?? 0);
    const temp = () => Number(actor.system?.attributes?.hp?.temp ?? 0);
    const items = () => [...(actor.items ?? actor.itemTypes?.effect ?? [])];
    const ours = () => items().filter(item => item.flags?.[MODULE_ID]?.instance === context.instanceId).length;
    const all = () => JSON.stringify([hp(), temp(), items().length, actor.itemTypes?.condition?.length ?? 0]);
    const before = { hp: hp(), temp: temp(), ours: ours(), all: all(), max: Number(actor.system?.attributes?.hp?.max ?? Infinity) };
    return () => {
        if (all() === before.all) return "unchanged";
        if (change.op === "heal") { const amount = Number(change.amount ?? context.healingTotal ?? 0); return hp() - before.hp === Math.min(amount, before.max - before.hp) ? "changed" : "unknown"; }
        if (change.op === "tempHp") return temp() === Math.max(before.temp, Number(change.amount)) && hp() === before.hp ? "changed" : "unknown";
        if (change.op === "effect" || (change.op === "condition" && change.duration)) return ours() === before.ours + 1 ? "changed" : "unknown";
        return "unknown";
    };
}

/** Applying stopped: the GMs told, the card left as it stands for the next Apply or the GM's answer. */
async function stopped(card, why) {
    ui.notifications?.error?.(`${card.state.itemName}: ${why}.`);
    await ChatMessage.create({ speaker: card.message?.speaker ?? {}, whisper: gmIds(), content: `<p><strong>${escapeHTML(card.state.itemName)}</strong>: ${escapeHTML(why)}.</p>` }).catch(() => null);
    return { status: "stopped", reason: why };
}

// (Chat messages made while a hidden creature's change is applied — PF2e's damage message, a rider's roll — go to the GMs only.)
const PRIVATE = Symbol.for(`${MODULE_ID}.private`);
async function privately(fn) {
    globalThis[PRIVATE] = (globalThis[PRIVATE] ?? 0) + 1;
    try { return await fn(); } finally { globalThis[PRIVATE] -= 1; }
}
export function onPreCreateMessage(message, data, options, userId) {
    if (!(globalThis[PRIVATE] > 0) || userId !== game.user?.id) return;
    message.updateSource?.({ whisper: gmIds(), blind: false });
}

function immuneTo(target, state, notice = false) {
    const actor = fromUuidSync(target.actorUuid);
    const immune = Boolean(actor?.itemTypes?.effect?.some(effect => effect.flags?.[MODULE_ID]?.immunity?.source === state.plan.source.slug));
    // (2026-11-11: left out of a new card for it — the GM told.)
    if (immune && notice) noticeImmunity({ actor, target: target.name, blocked: state.plan.source.name, why: "temporarily immune to this impulse; left out (the GM can include it)" });
    return immune;
}

// ---------------------------------------------------------------- rendering

export function renderCard(message, html) {
    const state = stateOf(message);
    if (!state) return;
    // (The GM sees the hidden creatures' rows and what was applied to them, from the ledger; nobody else has it.)
    if (game.user.isGM) {
        const ledger = ledgerOf(state);
        state.targets = [...state.targets, ...ledger.targets];
        state.secretLog = ledger.log;
    }
    const root = html.querySelector?.(".message-content") ?? html;
    root.querySelector(".pf2e-kin-card")?.remove();
    const element = document.createElement("section");
    element.className = "pf2e-kin-card";
    element.innerHTML = cardHTML(message, state);
    root.appendChild(element);
    bindCard(message, element, state);
}

function canRollFor(actorUuid) {
    const actor = fromUuidSync(actorUuid);
    return game.user.isGM || Boolean(actor?.isOwner);
}

function cardHTML(message, state) {
    // (The selected plan: a season's save and damage show their controls.)
    const plan = selectedPlan(state);
    const r = plan.resolution;
    const owner = canRollFor(state.sourceActorUuid);
    const locked = state.status !== "open";
    const gm = game.user.isGM;
    const parts = [];
    parts.push(`<p class="pf2e-kin-meta">Level ${plan.level} · class DC ${escapeHTML(state.dc ?? "?")}${plan.kineticist.overflow ? " · <strong>overflow</strong>" : ""}${plan.automation.level === "guided" ? " · <em>guided</em>" : ""}</p>`);
    if (state.countsAs) parts.push(`<p class="pf2e-kin-counts">Counts as ${state.countsAs === "strike" ? "a Strike (Strike modifiers and triggers apply; it uses this turn's multiple attack penalty" : "a spell (spell modifiers apply; it can be counterspelled and spellshaped, and spellcasting restrictions apply"}) as well as an impulse.${state.attackNumber > 1 ? ` This turn's attack number: ${state.attackNumber}.` : ""}</p>`);
    if (state.disrupted) parts.push(`<p class="pf2e-kin-overflow">${state.disrupted.reason ? `The impulse is lost: ${escapeHTML(state.disrupted.reason)}.` : `Stupefied: the flat check failed (${state.disrupted.total} vs DC ${state.disrupted.dc}). The impulse is lost.`}</p>`);
    const spellLike = state.countsAs === "spell" ? spellLikeView(message) : null;
    if (spellLike?.lost && !state.disrupted) parts.push(`<p class="pf2e-kin-overflow">The impulse is lost: ${escapeHTML(spellLike.lost.reason ?? "countered")}.</p>`);
    if (spellLike) {
        const notes = shapedComponents(message.id, [], plan.rank).notes;
        const misses = state.targets.filter(t => spellLike.targetMisses.includes(t.actorUuid)).map(t => t.name);
        parts.push(`<p class="pf2e-kin-counts">${spellLike.shapes.length ? `Spellshapes: ${escapeHTML(spellLike.shapes.join(", "))}.` : "No spellshape applies."}${spellLike.area ? ` Area grows to ${escapeHTML(spellLike.area.to?.value ?? spellLike.area.to ?? "")}.` : ""}${misses.length ? ` Missed by the concealed/hidden flat check (excluded on Apply): ${escapeHTML(misses.join(", "))}.` : ""}</p>${notes.length ? `<ul class="pf2e-kin-notes">${notes.map(note => `<li class="gm">${escapeHTML(note)}</li>`).join("")}</ul>` : ""}`);
    }
    if (state.rage) parts.push(`<p class="pf2e-kin-rage">Elemental Instinct: this impulse gains the rage trait while you rage (and so does Sustaining it).</p>`);
    if (plan.targeting.area) parts.push(`<p>Area: ${areaText(plan, state)}</p>`);
    if (plan.targeting.areaChoices?.length > 1 && !locked && owner) parts.push(`<p>${plan.targeting.areaChoices.map((area, index) => `<button type="button" data-kin="area-choice" data-index="${index}" ${state.areaChoice === index ? "class=\"active\"" : ""}>${escapeHTML(area.label ?? `${area.value}-foot ${area.type}`)}</button>`).join("")}</p>`);
    if (r.modes?.length) parts.push(modesHTML(state, locked || !owner || Boolean(state.wheel?.step > 1)));
    if (r.casterChoice) parts.push(`<p>${escapeHTML(r.casterChoice.label)}: ${r.casterChoice.options.map(option => `<button type="button" data-kin="caster-choice" data-value="${escapeHTML(option)}" ${state.answers.casterChoice === option ? "class=\"active\"" : ""} ${locked || !owner ? "disabled" : ""}>${escapeHTML(option)}</button>`).join("")}</p>`);
    if (r.stanceChoice) parts.push(`<p>${escapeHTML(r.stanceChoice.label)}: ${r.stanceChoice.options.map(option => `<button type="button" data-kin="caster-choice" data-value="${escapeHTML(option)}" ${state.answers.casterChoice === option ? "class=\"active\"" : ""} ${locked || !owner ? "disabled" : ""}>${escapeHTML(option)}</button>`).join("")}</p>`);
    if (plan.movement) parts.push(`<p class="pf2e-kin-move"><strong>Movement (the owner moves the token):</strong> ${escapeHTML(movementText(plan.movement))}</p>`);
    if (r.kind === "blast" || r.blast) parts.push(renderBlast(message, state, { owner, locked: locked || !owner }));
    if (r.check || r.attack) parts.push(targetsHTML(state, { owner, locked }));
    else if (plan.targeting.who === "targets" || r.healing || r.effects?.some(effect => effect.recipient === "targets")) parts.push(targetsHTML(state, { owner, locked, noRolls: true }));
    const damage = state.mode ? r.modes?.find(mode => mode.label === state.mode)?.sharedDamage : r.sharedDamage;
    if (damage) parts.push(`<p>Damage: ${escapeHTML(componentsFormula(damage.components))}${state.damage ? ` → <strong>${state.damage.total}</strong>` : ""} ${!locked && owner && !state.damage ? `<button type="button" data-kin="roll-damage">Roll damage</button>` : ""}</p>`);
    if (r.healing) parts.push(`<p>Healing: ${escapeHTML(componentsFormula(r.healing.components))}${state.healing ? ` → <strong>${state.healing.total}</strong>` : ""} ${!locked && owner && !state.healing ? `<button type="button" data-kin="roll-healing">Roll healing</button>` : ""}${r.healing.variants ? r.healing.variants.map(variant => ` <button type="button" data-kin="healing-variant" data-when="${escapeHTML(variant.when)}" ${state.healingVariant === variant.when ? "class=\"active\"" : ""} ${locked || !owner ? "disabled" : ""}>${escapeHTML(variant.when)}: ${escapeHTML(componentsFormula(variant.components))}</button>`).join("") : ""}</p>`);
    if (r.effects?.length) parts.push(`<p>Effects: ${r.effects.map(effect => `${escapeHTML(effect.name ?? effect.generated)} (${escapeHTML(effect.recipient ?? "self")})`).join(", ")}</p>`);
    if (r.terrain) parts.push(`<p>Area left behind: ${escapeHTML(terrainText(r.terrain))} ${!locked && owner ? `<button type="button" data-kin="use-region">Use the placed area</button>` : ""}${state.regionUuid ? " ✓" : ""}</p>`);
    // (Creations: the owner stages their points on the card's scene; they're made when the GM applies, or confirms after.)
    const staging = owner && !state.creationsPlaced && ["open", "applied"].includes(state.status);
    if (r.creations?.length) parts.push(`<p>Creations: ${r.creations.map(entry => escapeHTML(creationText(entry))).join("; ")} ${state.creationsPlaced ? "✓ placed" : `${state.stagedCreations?.length ? `(${state.stagedCreations.length} staged) ` : ""}${staging ? `<button type="button" data-kin="place-creations">${state.stagedCreations?.length ? "Place again" : "Place creations"}</button>` : ""}${gm && state.status === "applied" && state.stagedCreations?.length ? ` <button type="button" data-kin="confirm-creations">Make the staged creations (GM)</button>` : ""}`}</p>`);
    if (r.spell) parts.push(`<p>Has the effects of <strong>${escapeHTML(r.spell.name)}</strong> (rank ${r.spell.rank}, class DC ${escapeHTML(state.dc)})${r.spell.adjustments?.length ? `: ${r.spell.adjustments.map(escapeHTML).join(" ")}` : ""}. ${owner && !spellRefusal(state, message) ? `<button type="button" data-kin="resolve-spell">${state.spellOutcome ? "Resolve the spell again" : "Resolve the spell"}</button>` : ""}${state.spellLog ? ` <em>${escapeHTML(state.spellLog)}</em>` : ""}${state.spellOutcome === "dispatching" ? ` <span class="gm">${gm ? `The spell's last attempt wasn't recorded. <button type="button" data-kin="spell-settle" data-choice="done">It went through</button> <button type="button" data-kin="spell-settle" data-choice="again">It didn't: allow again</button>` : "Waiting for the GM to settle the spell."}</span>` : ""}</p>`);
    if (r.counteract) parts.push(`<p>Counteract: modifier class DC − 10 (${(state.dc ?? 10) - 10}), rank ${r.counteract.rank}${r.counteract.selfOnlyUnless ? " — protects only you unless a critical success" : ""}. ${owner && !locked ? `<button type="button" data-kin="counteract">Roll counteract</button>` : ""}${state.counteract ? ` → <strong>${escapeHTML(state.counteract.text)}</strong>` : ""}</p>`);
    if (r.summon) parts.push(`<p>Summon: a common elemental of level ${r.summon.maxLevel} or lower${r.summon.replacesFamiliar ? ", in your familiar's space (the familiar disappears)" : ""}. ${owner && !locked && !state.summoned ? `<button type="button" data-kin="summon">Choose and summon</button>` : state.summoned ? `✓ ${escapeHTML(state.summoned)}` : ""}</p>`);
    if (r.armor) parts.push(`<p>Armor: AC +${r.armor.acBonus}, Dex cap +${r.armor.dexCap}, check penalty ${r.armor.checkPenalty}, Speed penalty ${r.armor.speedPenalty} ft, Str ${r.armor.strength}, ${escapeHTML(r.armor.group ?? "")}${r.armor.shield ? `; ${escapeHTML(r.armor.shield.base)} in a free hand` : ""}.</p>`);
    if (state.junctions.offers?.length) parts.push(junctionsHTML(state, { owner, locked }));
    if (state.pacifying) {
        const safeRows = state.targets.filter(row => state.pacifying.safe?.includes(row.actorUuid) && !row.excluded);
        parts.push(`<p class="pf2e-kin-counts">Pacifying Infusion: this impulse is nonlethal.${safeRows.length ? ` Safe Elements: ${escapeHTML(safeRows.map(row => row.name).join(", "))} can be left out. ${owner && !locked ? `<button type="button" data-kin="exclude-safe">Leave them out</button>` : ""}` : ""}</p>`);
    }
    if (state.overflow?.pending) parts.push(`<p class="pf2e-kin-overflow">Overflow: the kinetic aura deactivates when this is applied.</p>`);
    const lifecycle = impulseLifecycle(plan);
    if (lifecycle.tracked) parts.push(`<p class="pf2e-kin-life">${escapeHTML(lifecycleText(plan))}</p>`);
    const notes = r.notes.filter(entry => entry.audience === "gm" ? game.user.isGM : true);
    if (notes.length) parts.push(`<ul class="pf2e-kin-notes">${notes.map(entry => `<li class="${entry.audience}">${escapeHTML(entry.text)}</li>`).join("")}</ul>`);
    // (For the GM: what the card still needs, what failed, a step whose record didn't land.)
    if (gm) {
        const nameOf = id => state.targets.find(row => row.id === id)?.name ?? "?";
        const problems = [...(state.missing ?? []).map(entry => `${entry.rowId ? `${nameOf(entry.rowId)}: ` : ""}${entry.text}`), ...(state.failures ?? []).map(entry => `Failed — ${entry.text}`)];
        if (problems.length) parts.push(`<ul class="pf2e-kin-notes">${problems.map(text => `<li class="gm">${escapeHTML(text)}</li>`).join("")}</ul>`);
        const unsure = [...new Set([...(state.uncertain ?? []), ...(state.pending && !state.receipts?.[state.pending] ? [state.pending] : [])])];
        for (const key of unsure) parts.push(`<p class="pf2e-kin-overflow">“${escapeHTML(key)}” may or may not have happened. Check it, then <button type="button" data-kin="reconcile" data-key="${escapeHTML(key)}" data-choice="done">It happened</button> <button type="button" data-kin="reconcile" data-key="${escapeHTML(key)}" data-choice="again">Run it again</button></p>`);
    }
    if (["open", "partial", "applying"].includes(state.status)) parts.push(`<div class="pf2e-kin-actions">${state.status !== "open" ? `<em>${state.status === "partial" ? "Partly applied." : "Being applied."}</em> ` : ""}${gm ? `<button type="button" data-kin="apply"><i class="fa-solid fa-check"></i> ${state.status === "open" ? "Apply" : "Retry Apply"} (GM)</button>` : `<em>The GM confirms and applies.</em>`}${(owner || gm) && state.status === "open" ? ` <button type="button" data-kin="cancel">Cancel</button>` : ""}</div>`);
    else parts.push(`<p class="pf2e-kin-status">${state.status === "applied" ? "Applied." : "Cancelled."}</p>`);
    const shownLog = [...(state.log ?? []), ...(state.secretLog ?? [])];
    if (shownLog.length && gm) parts.push(`<details><summary>What was applied</summary><ul>${shownLog.map(line => `<li>${escapeHTML(line)}</li>`).join("")}</ul></details>`);
    return parts.join("");
}

function areaText(plan, state) {
    const area = plan.targeting.areaChoices?.[state.areaChoice ?? 0] ?? plan.targeting.area;
    return `${area.label ?? `${area.value}-foot ${area.type}${area.width ? ` (${area.width} feet wide)` : ""}${area.cylinder ? " cylinder" : ""}`}${area.within != null ? ` within ${area.within} feet` : ""}${area.height ? `, ${area.height} feet high` : ""}`;
}

/** A movement: its printed steps, or the immediate move it grants (Swim Through Earth: a burrow Speed and one Burrow now). */
function movementText(movement) {
    if (movement.steps?.length) return movement.steps.join(" ");
    const verb = { burrow: "Burrow", fly: "Fly", swim: "Swim", climb: "Climb", stride: "Stride", step: "Step" }[movement.kind] ?? "Move";
    return `${movement.kind && movement.kind !== "stride" && movement.kind !== "step" ? `You gain a ${movement.kind} Speed equal to your land Speed. ` : ""}${movement.now ? `${verb} once now.` : `${verb} as the impulse allows.`}`;
}

function modesHTML(state, locked) {
    const modes = state.plan.resolution.modes;
    const choice = state.plan.resolution.modeChoice;
    // (Two different options, in the printed order: each button toggles one.)
    if (choice?.count > 1) return `<div class="pf2e-kin-modes"><span>${escapeHTML(choice.label)} (choose ${choice.count}, in this order):</span> ${modes.map(mode => `<button type="button" data-kin="mode-toggle" data-label="${escapeHTML(mode.label)}" ${(state.modes ?? []).includes(mode.label) ? "class=\"active\"" : ""} ${locked ? "disabled" : ""} title="${escapeHTML(mode.text ?? "")}">${escapeHTML(mode.label)}</button>`).join("")}</div>`;
    const next = nextSeasonOf(state);
    const season = choice?.cycle ? `<span>${state.wheel?.step > 1 ? `Season ${state.wheel.step} of ${modes.length}` : escapeHTML(choice.label)}:</span> ` : "";
    const advance = next && canRollFor(state.sourceActorUuid) && !state.nextSeasonCard ? ` <button type="button" data-kin="next-season">Next season: ${escapeHTML(next.mode)} (${next.step} of ${modes.length})</button>` : "";
    return `<div class="pf2e-kin-modes">${season}${modes.map(mode => `<button type="button" data-kin="mode" data-label="${escapeHTML(mode.label)}" ${state.mode === mode.label ? "class=\"active\"" : ""} ${locked ? "disabled" : ""} title="${escapeHTML(mode.text ?? "")}">${escapeHTML(mode.label)}</button>`).join("")}${advance}</div>`;
}

function targetsHTML(state, { owner, locked, noRolls = false }) {
    const plan = selectedPlan(state);
    const attack = Boolean(plan.resolution.attack || (plan.resolution.blast && !plan.resolution.blast.native));
    // (Lightning Rod and Liberating Dive read PF2e's own blast: no attack button here.)
    const rollable = Boolean(plan.resolution.attack || plan.resolution.blast?.elements || plan.resolution.check);
    const rows = state.targets.map((target, index) => {
        const canRoll = !locked && !target.excluded && !noRolls && rollable && (attack ? owner : canRollFor(target.actorUuid));
        // (UI sweep 12-21: a partly applied card — Exclude, or Include back, for a row nothing has reached, as the GM's warning says.)
        const mayExclude = game.user.isGM && (!locked || (state.status === "partial" && untouched(state, target)));
        const decisions = targetDecisions(plan, target);
        const degree = target.degree ? `<strong>${(attack ? ATTACK_LABEL : DEGREE_LABEL)[target.degree]}</strong> (${target.total ?? "?"})` : "";
        return `<li data-target="${target.id}" class="${target.excluded ? "excluded" : ""}">
            <img src="${escapeHTML(target.img)}" width="24" height="24"> ${escapeHTML(target.name)}${target.secret ? " <em>(hidden: GM only)</em>" : ""} ${degree}${target.problem && game.user.isGM ? ` <em>(${escapeHTML(target.problem)})</em>` : ""}${target.applied ? " ✓" : ""}
            ${canRoll && !target.degree ? `<button type="button" data-kin="${attack ? "roll-attack" : "roll-save"}" data-index="${index}">${attack ? "Attack" : "Save"}</button>` : ""}
            ${decisions.map(decision => `<label title="${escapeHTML(decision.question)}"><input type="checkbox" data-kin="answer" data-id="${decision.id}" ${(state.answers[decision.id] ?? decision.default) ? "checked" : ""} ${locked || !game.user.isGM ? "disabled" : ""}> ${escapeHTML(shortQuestion(decision.question))}</label>`).join("")}
            ${mayExclude ? `<button type="button" data-kin="toggle-target" data-index="${index}" title="Exclude or include">${target.excluded ? "Include" : "Exclude"}</button>` : ""}
            ${!locked && game.user.isGM && !noRolls ? `<select data-kin="set-degree" data-index="${index}"><option value="">(set)</option>${DEGREES.map(degree => `<option value="${degree}" ${target.degree === degree ? "selected" : ""}>${(attack ? ATTACK_LABEL : DEGREE_LABEL)[degree]}</option>`).join("")}</select>` : ""}
        </li>`;
    }).join("");
    const who = { area: "Creatures in the area", "passed-through": "Creatures passed through", trigger: "The triggering creature", targets: "Targets", aura: "Creatures in your kinetic aura", chosen: "Chosen creatures" }[plan.targeting.who] ?? "Targets";
    return `<div class="pf2e-kin-targets"><p>${escapeHTML(who)}${targetLimit(plan) ? ` (up to ${targetLimit(plan)})` : ""}: ${!locked && (owner || game.user.isGM) ? `<button type="button" data-kin="add-targets">Add current targets</button>` : ""}
        ${!locked && game.user.isGM && !noRolls && state.targets.some(t => !t.degree && !t.excluded) && !attack ? `<button type="button" data-kin="roll-all">Roll all saves</button>` : ""}</p><ul>${rows || (locked ? "" : owner || game.user.isGM ? "<li><em>Target the creatures, then “Add current targets”.</em></li>" : "<li><em>Waiting for the GM or the kineticist's player to choose targets.</em></li>")}</ul></div>`;
}

const shortQuestion = question => question.replace(/^Is the (?:creature|target) /, "").replace(/\?$/, "?");

function junctionsHTML(state, { owner, locked }) {
    return `<div class="pf2e-kin-junctions"><p><strong>Impulse junction</strong> (once per round, optional):</p>${state.junctions.offers.map(offer => {
        const accepted = state.junctions.accepted?.includes(offer.element);
        return `<p>${offer.native ? `<em>${escapeHTML(offer.label)}</em>` : `<label><input type="checkbox" data-kin="junction" data-element="${offer.element}" ${accepted ? "checked" : ""} ${locked || !owner ? "disabled" : ""}> ${escapeHTML(offer.label)}</label>`}
            ${offer.choice ? `<select data-kin="junction-choice" data-element="${offer.element}" ${locked || !owner ? "disabled" : ""}>${offer.choice.options.map(option => `<option ${state.junctions.choices?.[offer.element] === option ? "selected" : ""}>${option}</option>`).join("")}</select>` : ""}</p>`;
    }).join("")}</div>`;
}

function terrainText(terrain) {
    const parts = [];
    if (terrain.difficult) parts.push("difficult terrain");
    if (terrain.hazardous) parts.push(`hazardous terrain${terrain.hazard ? ` (${componentsFormula(terrain.hazard)} per square)` : ""}`);
    if (terrain.concealment) parts.push("concealment");
    if (terrain.turnStart) parts.push("a save at the start of a creature's turn");
    if (terrain.endTurn) parts.push(`${componentsFormula(terrain.endTurn)} to a creature ending its turn there`);
    if (terrain.inArea) parts.push("damage while in the area (once per round)");
    if (terrain.until?.kind === "source-turn") parts.push(`until the ${terrain.until.edge} of the kineticist's next turn`);
    if (terrain.until?.kind === "time") parts.push(`for ${terrain.until.rounds} rounds`);
    if (terrain.until?.kind === "gm") parts.push(terrain.until.text);
    return parts.join(", ") || "lingering area";
}

function creationText(entry) {
    const stats = [entry.size, entry.ac ? `AC ${entry.ac}` : null, entry.hardness ? `Hardness ${entry.hardness}` : null, entry.hp ? `${entry.hp} HP` : null, entry.count ? `×${entry.count}` : null].filter(Boolean).join(", ");
    return `${entry.name}${stats ? ` (${stats})` : ""}`;
}

function lifecycleText(plan) {
    const l = plan.lifecycle;
    const parts = [];
    if (l.stance) parts.push("Stance: ends when the kinetic aura deactivates or another stance starts");
    if (l.duration?.kind === "source-turn") parts.push(`Lasts until the ${l.duration.edge} of your next turn`);
    if (l.duration?.kind === "time") parts.push(`Lasts ${l.duration.rounds} rounds`);
    if (l.duration?.kind === "unlimited") parts.push("Unlimited duration");
    if (l.sustained) parts.push(`Sustain${l.sustained.maxRounds ? ` up to ${l.sustained.maxRounds >= 600 ? `${l.sustained.maxRounds / 600} hour` : `${l.sustained.maxRounds / 10} minute${l.sustained.maxRounds === 10 ? "" : "s"}`}` : ""}`);
    if (l.dismissable) parts.push("Dismissable");
    if (l.replacesPrevious) parts.push("Using it again ends the previous one");
    return parts.join(" · ");
}

function bindCard(message, element, state) {
    const handle = (selector, fn) => element.querySelectorAll(selector).forEach(node => node.addEventListener(node.tagName === "SELECT" || node.type === "checkbox" ? "change" : "click", async event => {
        event.preventDefault();
        if (node.tagName === "BUTTON") node.disabled = true;
        try { await fn(node, event); } catch (error) { notifyError(state.itemName, error); }
        finally { if (node.tagName === "BUTTON") node.disabled = false; }
    }));
    handle('[data-kin="roll-save"]', (node, event) => rollSave(message, state, state.targets[Number(node.dataset.index)], event));
    handle('[data-kin="roll-attack"]', (node, event) => rollAttack(message, state, state.targets[Number(node.dataset.index)], Number(node.dataset.index), event));
    handle('[data-kin="roll-all"]', async (node, event) => { for (const target of state.targets) if (!target.degree && !target.excluded) await rollSave(message, state, target, event); });
    handle('[data-kin="roll-damage"]', () => rollDamage(message, state, "damage"));
    handle('[data-kin="roll-healing"]', () => rollDamage(message, state, "healing"));
    handle('[data-kin="healing-variant"]', node => requestOp("update", { messageId: message.id, patch: { healingVariant: state.healingVariant === node.dataset.when ? null : node.dataset.when } }));
    handle('[data-kin="add-targets"]', () => requestOp("addTargets", { messageId: message.id, tokenUuids: [...game.user.targets].map(token => token.document.uuid) }));
    handle('[data-kin="toggle-target"]', node => { const target = state.targets[Number(node.dataset.index)]; return requestOp("target", { messageId: message.id, targetId: target.id, patch: { excluded: !target.excluded } }); });
    handle('[data-kin="set-degree"]', node => { const target = state.targets[Number(node.dataset.index)]; return requestOp("target", { messageId: message.id, targetId: target.id, patch: { degree: node.value || null } }); });
    handle('[data-kin="answer"]', node => requestOp("update", { messageId: message.id, patch: { answers: { [node.dataset.id]: node.checked } } }));
    handle('[data-kin="mode"]', node => requestOp("update", { messageId: message.id, patch: { mode: node.dataset.label, damage: null } }));
    handle('[data-kin="mode-toggle"]', node => { const chosen = state.modes ?? []; const label = node.dataset.label; requestOp("update", { messageId: message.id, patch: { modes: chosen.includes(label) ? chosen.filter(entry => entry !== label) : [...chosen, label] } }); });
    handle('[data-kin="next-season"]', () => requestOp("nextSeason", { messageId: message.id }));
    handle('[data-kin="exclude-safe"]', () => requestOp("excludeSafe", { messageId: message.id }));
    handle('[data-kin="area-choice"]', node => requestOp("update", { messageId: message.id, patch: { areaChoice: Number(node.dataset.index) } }));
    handle('[data-kin="caster-choice"]', node => requestOp("update", { messageId: message.id, patch: { answers: { casterChoice: node.dataset.value } } }));
    // (One junction per round: choosing one replaces another.)
    handle('[data-kin="junction"]', node => requestOp("update", { messageId: message.id, patch: { junctions: { accepted: node.checked ? [node.dataset.element] : [] } } }));
    handle('[data-kin="junction-choice"]', node => requestOp("update", { messageId: message.id, patch: { junctions: { choices: { [node.dataset.element]: node.value } } } }));
    handle('[data-kin="use-region"]', () => useLatestRegion(message, state));
    handle('[data-kin="place-creations"]', () => placeCreations(message, state));
    handle('[data-kin="resolve-spell"]', () => requestOp("spell", { messageId: message.id }));
    handle('[data-kin="spell-settle"]', node => requestOp("spellSettle", { messageId: message.id, choice: node.dataset.choice }));
    handle('[data-kin="counteract"]', () => rollCounteract(message, state));
    handle('[data-kin="summon"]', () => import("./creations.js").then(module => module.summonElemental(message, state)));
    handle('[data-kin="apply"]', () => requestOp("apply", { messageId: message.id }));
    handle('[data-kin="cancel"]', () => requestOp("cancel", { messageId: message.id }));
    handle('[data-kin="reconcile"]', node => requestOp("reconcile", { messageId: message.id, choice: node.dataset.choice, key: node.dataset.key }));
    handle('[data-kin="confirm-creations"]', () => requestOp("placeCreations", { messageId: message.id }));
    blastFamily.bind?.(message, element, state, handle);
}

/** Counter Element, Purify Element: class DC − 10 against the effect's counteract DC; counteracted by PF2e's rank rule. */
async function rollCounteract(message, state) {
    const values = await foundry.applications.api.DialogV2.prompt({ window: { title: `${state.itemName}: counteract` },
        content: `<p>The effect's counteract DC and rank:</p><label>DC <input type="number" name="dc" value="20"></label> <label>Rank <input type="number" name="rank" value="1"></label>`,
        ok: { label: "Roll", callback: (_event, button) => ({ dc: Number(button.form.elements.dc.value), rank: Number(button.form.elements.rank.value)}) }, rejectClose: false });
    if (!values) return;
    const actor = await fromUuid(state.sourceActorUuid);
    const modifier = (state.dc ?? 10) - 10;
    const roll = await new Roll(`1d20 + ${modifier}`).evaluate();
    await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor }), flavor: `${escapeHTML(state.itemName)}: counteract check (DC ${values.dc})` });
    let steps = roll.total >= values.dc + 10 ? 3 : roll.total >= values.dc ? 2 : roll.total <= values.dc - 10 ? 0 : 1;
    const natural = roll.dice[0].total;
    if (natural === 20) steps = Math.min(3, steps + 1);
    if (natural === 1) steps = Math.max(0, steps - 1);
    const degree = degreeKey(steps);
    const success = counteracts(degree, state.plan.resolution.counteract.rank, values.rank);
    await requestOp("update", { messageId: message.id, patch: { counteract: { degree, text: `${degree}: ${success ? "counteracted" : "not counteracted"}` } } });
}

/** The impulse's area: the Region the user placed for this card on its scene (their latest since the card was posted). */
async function useLatestRegion(message, state) {
    const region = latestRegionFor(message, state);
    if (!region) throw new Error("Place the impulse's area for this card first (its template button on the impulse card), on the scene where it was used.");
    // (The creatures in it are the card's targets.)
    const scene = region.parent;
    const tokens = [...(scene?.tokens ?? [])].filter(token => token.actor && region.testPoint?.({ x: token.x + token.width * scene.grid.size / 2, y: token.y + token.height * scene.grid.size / 2, elevation: token.elevation ?? 0 }));
    await requestOp("useRegion", { messageId: message.id, regionUuid: region.uuid, tokenUuids: tokens.map(token => token.uuid) });
}

export { stateOf };

// (The blast family's handlers reach the card's operations through this, keeping blast.js free of a circular import.)
blastFamily.card = { requestOp, stateOf };
