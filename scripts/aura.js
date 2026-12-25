// The kinetic aura (PF2e's "Effect: Kinetic Aura") and what hangs on it: overflow deactivates it; being knocked out deactivates it; stances (and
// trackers that end with the aura) end when it goes; Body of Air ends when it's activated; a stance ends the kineticist's other stances.
// Stance aura triggers: damage or saves when a creature enters the aura, starts or ends its turn in it (Thermal Nimbus, Crowned in Tempest's Fury,
// Drifting Pollen), the kineticist's own start-of-turn options (Steam Knight's steam), and the start-of-turn prompts (Final Gate, Effortless
// Impulse, Imperious Aura). Only the active GM acts; hooks return at once when no kineticist with a stance or aura is on the scene.
import { MODULE_ID, escapeHTML, isActiveGM, notifyError, inKineticAura, auraContains, componentsFormula, classDC, DamageRollClass, degreeKey } from "./utils.js";
import { isStanceEffect, isImpulseStance, KINETIC_AURA_UUID } from "../src/core/kineticist.js";
import { resolveAuraTrigger } from "../src/core/resolve.js";
import { applyChanges, createEffect } from "./apply.js";
import { trackersOf } from "./tracker.js";
import { pressOnGM, registerPress, unsurePress } from "./once.js";

import { noticeImmunity } from "./immunity-notice.js";
// (Alchemists+ Chrysopoet: a rendered transmutation circle is "the area of your kinetic aura" and ends when an overflow impulse is used.)
export const isKineticAura = item => item?.type === "effect" && (item.slug === "effect-kinetic-aura" || item.name === "Effect: Kinetic Aura" || item.sourceId === KINETIC_AURA_UUID
    || item._stats?.compendiumSource === KINETIC_AURA_UUID || item.name === "Effect: Render Circle" || item.slug === "effect-render-circle");
export const kineticAuraOf = actor => actor?.itemTypes?.effect?.find(isKineticAura) ?? null;

/** Deactivate the kinetic aura (overflow, knocked out, Dismiss). */
export async function endKineticAura(actor, reason = "") {
    const aura = kineticAuraOf(actor);
    if (!aura) return false;
    await aura.delete();
    if (reason) await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), whisper: ChatMessage.getWhisperRecipients("GM").map(user => user.id), content: `<p>${escapeHTML(actor.name)}'s kinetic aura deactivates: ${escapeHTML(reason)}.</p>` }).catch(() => null);
    return true;
}

/** Enter a stance impulse: the other stances end; PF2e's Stance Effect (or the module's) with the card's choice and the aura triggers. */
export async function applyStance(actor, plan, context, state) {
    const log = [];
    const others = actor.itemTypes.effect.filter(isStanceEffect);
    if (others.length) { await actor.deleteEmbeddedDocuments("Item", others.map(item => item.id)); log.push(`Other stances end: ${others.map(item => item.name).join(", ")}.`); }
    const link = plan.resolution.effects.find(effect => effect.uuid && /^Stance:/.test(effect.name ?? "")) ?? (plan.selfEffect?.uuid ? { uuid: plan.selfEffect.uuid, name: plan.selfEffect.name } : null);
    const generated = plan.resolution.effects.find(effect => effect.stance && !effect.uuid);
    const choice = state?.answers?.casterChoice ?? null;
    const choices = plan.resolution.stanceChoice?.flag && choice ? { [plan.resolution.stanceChoice.flag]: choice } : null;
    const spec = link ? { uuid: link.uuid, name: link.name, choices } : { ...(generated ?? {}), name: `Stance: ${plan.source.name}`, rules: [], text: plan.resolution.notes.map(entry => entry.text).join(" ") || null };
    spec.flags = { kind: "stance", stance: true, triggers: plan.resolution.aura?.triggers ?? [], aura: plan.resolution.aura ?? null, choice };
    const created = await createEffect(actor, spec, context);
    if (created) log.push(`${actor.name} enters ${created.name}${choice ? ` (${choice})` : ""}.`);
    // (A stance used without an active aura has nothing to hang on: PF2e's Stance needs the aura.)
    if (!kineticAuraOf(actor)) log.push("Note: the kinetic aura isn't active — use Channel Elements (stances end with the aura).");
    return log;
}

// ---------------------------------------------------------------- hooks

/** An Effect deleted: the kinetic aura → stances and aura-bound trackers end; a stance or tracker → nothing more here. */
export async function onDeleteItem(item) {
    if (!isActiveGM() || !isKineticAura(item)) return;
    const actor = item.actor;
    if (!actor) return;
    // (Only what depends on the aura: impulse stances, aura-bound impulses. Another class's stance stays.)
    const ending = [...actor.itemTypes.effect.filter(effect => isImpulseStance(effect, actor)), ...trackersOf(actor).filter(tracker => tracker.flags[MODULE_ID].endsWithAura)];
    if (ending.length) await actor.deleteEmbeddedDocuments("Item", [...new Set(ending.map(entry => entry.id))]).catch(error => notifyError("Ending the stances", error));
    // (Extract Element's matter is in the aura: its Effects on other creatures end too.)
    for (const token of game.scenes?.contents?.flatMap?.(scene => [...(scene.tokens ?? [])]) ?? canvas.scene?.tokens ?? []) {
        const extracted = token.actor?.itemTypes?.effect?.filter(effect => effect.flags?.[MODULE_ID]?.sourceActor === actor.uuid && (effect.flags[MODULE_ID].endsWithSourceAura || /Extracted/.test(effect.name))) ?? [];
        if (extracted.length) await token.actor.deleteEmbeddedDocuments("Item", extracted.map(entry => entry.id)).catch(() => null);
    }
}

/** An Effect created: the kinetic aura activated → impulses that end then (Body of Air) end; unconscious → the aura deactivates. */
export async function onCreateItem(item) {
    if (!isActiveGM()) return;
    const actor = item.actor;
    if (!actor) return;
    if (isKineticAura(item)) {
        const ending = trackersOf(actor).filter(tracker => (tracker.flags[MODULE_ID].ends ?? []).includes("aura-activated"));
        if (ending.length) await actor.deleteEmbeddedDocuments("Item", ending.map(entry => entry.id)).catch(() => null);
    }
    // (A stance whose aura acts on the creatures already in it when it begins — Drifting Pollen: each one in the aura then.)
    const triggers = item.flags?.[MODULE_ID]?.triggers ?? [];
    if (item.type === "effect" && triggers.some(trigger => (trigger.events ?? []).includes("stance")) && kineticAuraOf(actor) && game.settings?.get?.(MODULE_ID, "auraTriggers") !== false) {
        for (const holderToken of actor.getActiveTokens?.(false, true) ?? []) {
            const holder = { token: holderToken, actor, effect: item, triggers };
            for (const token of holderToken.parent?.tokens ?? []) {
                if (token.id === holderToken.id || !token.actor || !auraContains(holderToken, footprint(token))) continue;
                for (const trigger of triggers) if ((trigger.events ?? []).includes("stance")) await triggerCard(holder, trigger, token, "is in the aura as the stance begins").catch(error => notifyError("An aura trigger", error));
            }
        }
    }
    if (item.type === "condition" && item.slug === "unconscious" && kineticAuraOf(actor)) await endKineticAura(actor, "knocked out");
}

// ---------------------------------------------------------------- aura triggers

/** A token's place: where it is, or where it was (a move's start, from preUpdateToken). */
function footprint(token, at = null) {
    return { x: at?.x ?? token.x, y: at?.y ?? token.y, elevation: Number(at?.elevation ?? token.elevation ?? 0), level: at && "level" in at ? at.level : token.level ?? null, width: token.width, height: token.height, parent: token.parent };
}

/** The kineticists on a scene (the event's, never the one being viewed) with a stance that has aura triggers (cheap: their Effects' flags). */
function triggerHolders(scene) {
    const out = [];
    for (const token of scene?.tokens ?? []) {
        const actor = token.actor;
        if (!actor?.itemTypes?.effect?.length) continue;
        for (const effect of actor.itemTypes.effect) {
            const triggers = effect.flags?.[MODULE_ID]?.triggers;
            if (triggers?.length && kineticAuraOf(actor)) out.push({ token, actor, effect, triggers });
        }
    }
    return out;
}

/** The start or end of a combatant's turn (updateCombat). */
export async function onTurnChange(combat, changes) {
    if (!isActiveGM() || !("turn" in changes || "round" in changes)) return;
    // (The encounter's own scene: a turn in another scene's combat never reaches this scene's auras.)
    const holders = triggerHolders(combat.scene ?? null);
    const promptActors = startOfTurnPromptActors(combat);
    if (!holders.length && !promptActors.length) return;
    const current = combat.combatant?.token;
    const previous = combat.previous?.tokenId ? combat.scene?.tokens?.get(combat.previous.tokenId) ?? null : null;
    for (const holder of holders) for (const trigger of holder.triggers) {
        try {
            const events = trigger.events ?? (trigger.event ? [trigger.event] : []);
            if (events.includes("source-turn-start") && current?.actor?.id === holder.actor.id) await triggerCard(holder, trigger, null, "At the start of your turn (free action)");
            if (events.includes("turn-start") && current && current.id !== holder.token.id && auraContains(holder.token, footprint(current))) await triggerCard(holder, trigger, current, "starts its turn in the aura");
            if (events.includes("turn-end") && previous && previous.id !== holder.token.id && auraContains(holder.token, footprint(previous))) await triggerCard(holder, trigger, previous, "ends its turn in the aura");
        } catch (error) { notifyError("An aura trigger", error); }
    }
    for (const actor of promptActors) await startOfTurnPrompt(actor).catch(error => notifyError("A start-of-turn prompt", error));
}

/**
 * A token moved (across the floor or up and down): did it enter a kineticist's aura (Thermal Nimbus, Crowned in Tempest's Fury, Drifting Pollen:
 * "enters"), or move on its ground (Winter Sleet: "moves on the ice")? Every position it passed (its start and end without a path) compared with the aura where the holder is now, on the
 * token's own scene, level and elevation counted — a holder that moved doesn't leave stale membership behind.
 */
export async function onTokenMove(tokenDocument, changes, options = {}, path = null) {
    if (!isActiveGM() || !("x" in changes || "y" in changes || "elevation" in changes || "level" in changes) || options?.[MODULE_ID]?.forcedMovement || options?.[MODULE_ID]?.undone) return;
    const holders = triggerHolders(tokenDocument.parent);
    if (!holders.length) return;
    const from = options?.[MODULE_ID]?.from ?? null;
    if (!from) return;
    // (The destination from the changes: an animated move's document can still hold the old position.)
    const to = footprint(tokenDocument, { x: changes.x ?? tokenDocument.x, y: changes.y ?? tokenDocument.y, elevation: changes.elevation ?? tokenDocument.elevation, level: "level" in changes ? changes.level : tokenDocument.level ?? null });
    const start = footprint(tokenDocument, from);
    const places = path?.length > 1 ? path.map(at => footprint(tokenDocument, at)) : [start, to];
    const action = String(changes.movementAction ?? tokenDocument.movementAction ?? "").toLowerCase();
    for (const holder of holders) {
        if (holder.token.id === tokenDocument.id) continue;
        const inside = places.map(place => auraContains(holder.token, place));
        const entered = inside.some((now, i) => i > 0 && now && !inside[i - 1]);
        for (const trigger of holder.triggers) {
            const events = trigger.events ?? [];
            if (events.includes("enter") && entered) await triggerCard(holder, trigger, tokenDocument, "enters the aura").catch(error => notifyError("An aura trigger", error));
            // (Moving on the aura's ground: a move that starts, passes or ends in it, across the floor — not a Crawl (a Step is the GM's to skip).)
            if (events.includes("move-in-aura") && inside.some(Boolean) && places.some(place => place.x !== start.x || place.y !== start.y)) {
                if ((trigger.exceptActions ?? []).includes(action)) continue;
                await triggerCard(holder, trigger, tokenDocument, `moves in the aura${(trigger.exceptActions ?? []).includes("step") ? " (not if it Stepped)" : ""}`).catch(error => notifyError("An aura trigger", error));
            }
        }
    }
}

/** A trigger's card: damage (with or without a save) and conditions for one creature, confirmed by the GM. */
async function triggerCard(holder, trigger, token, why) {
    const round = game.combat?.started ? `${game.combat.id}:${game.combat.round}` : null;
    if (token && trigger.oncePerRound) {
        const key = `${holder.effect.id}:${token.id}`;
        const hits = holder.effect.flags[MODULE_ID].hits ?? {};
        if (hits[key] === round) return;
        await holder.effect.setFlag(MODULE_ID, `hits.${key}`, round);
    }
    // (Affected: an Effect or condition its save gave — tagged with the stance — still on the creature. Recovered, it saves again.)
    if (token && trigger.skipIfAffected && [...(token.actor?.itemTypes?.effect ?? []), ...(token.actor?.itemTypes?.condition ?? [])].some(item => item.flags?.[MODULE_ID]?.trigger === holder.effect.id)) return;
    if (token && trigger.exceptSelf && token.actor?.id === holder.actor.id) return;
    // (Safe Elements: creatures the kineticist designated as immune to the aura's damage and drawbacks.)
    if (token && (trigger.damage || trigger.save || trigger.effect) && (holder.actor.flags?.[MODULE_ID]?.safeElements?.damage ?? []).includes(token.actor?.uuid)) {
        noticeImmunity({ actor: token.actor, token, blocked: holder.effect.name.replace(/^Stance: /, ""), why: `immune to its damage and drawbacks (${holder.actor.name}'s Safe Elements)`, ...(round ? { once: `${holder.effect.id}:${token.id}:${round}` } : {}) });
        return;
    }
    const name = holder.effect.name.replace(/^Stance: /, "");
    const formula = trigger.damage ? componentsFormula(trigger.damage.map(component => ({ ...component, type: component.type ?? holder.actor.flags?.system?.kineticist?.thermalNimbus ?? "fire" }))) : null;
    const save = trigger.save ? `${trigger.save.basic ? "basic " : ""}${trigger.save.statistic}` : null;
    await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor: holder.actor }),
        whisper: ChatMessage.getWhisperRecipients("GM").map(user => user.id),
        content: `<p><strong>${escapeHTML(name)}</strong>: ${escapeHTML(token?.name ?? holder.actor.name)} ${escapeHTML(why)}.${formula ? ` ${escapeHTML(formula)} damage` : ""}${save ? ` (${escapeHTML(save)} against DC ${classDC(holder.actor) ?? "?"})` : ""}${trigger.effect ? ` ${escapeHTML(trigger.effect.name)}` : ""}${trigger.manual ? " (the GM decides when it applies)" : ""}.</p>`,
        flags: { [MODULE_ID]: { trigger: { holderTokenUuid: holder.token.uuid, effectUuid: holder.effect.uuid, trigger, targetTokenUuid: token?.uuid ?? null, why, status: "open" } } }
    });
}

export function renderTriggerCard(message, html) {
    const data = message.flags?.[MODULE_ID]?.trigger;
    if (!data) return;
    const root = html.querySelector?.(".message-content") ?? html;
    root.querySelector(".pf2e-kin-trigger")?.remove();
    const element = document.createElement("div");
    element.className = "pf2e-kin-trigger";
    if (data.status !== "open") { element.innerHTML = `<p><em>${escapeHTML(data.status)}.</em></p>`; root.appendChild(element); return; }
    if (unsurePress(message, element, root)) return;
    if (!game.user.isGM) return;
    const targets = data.targetTokenUuid ? [data.targetTokenUuid] : null;
    const alternative = data.trigger.save?.alternative;
    const press = payload => pressOnGM("trigger", message, payload);
    element.innerHTML = `${data.trigger.save ? `<button type="button" data-kin="trigger-save">Roll ${escapeHTML(label(data.trigger.save.statistic))} and apply</button>` : ""}${alternative ? `<button type="button" data-kin="trigger-save-alt">Roll ${escapeHTML(label(alternative))} and apply</button>` : ""}${data.trigger.damage && !data.trigger.save ? `<button type="button" data-kin="trigger-apply">Apply damage</button>` : ""}${data.trigger.effect ? `<button type="button" data-kin="trigger-apply">Apply ${escapeHTML(data.trigger.effect.name)}</button>` : ""}${!targets ? `<button type="button" data-kin="trigger-targets">Apply to targeted creatures</button>` : ""} <button type="button" data-kin="trigger-skip">Skip</button>`;
    root.appendChild(element);
    element.querySelector('[data-kin="trigger-save"]')?.addEventListener("click", () => press({ save: true }).catch(error => notifyError("Aura trigger", error)));
    element.querySelector('[data-kin="trigger-save-alt"]')?.addEventListener("click", () => press({ save: true, statistic: alternative }).catch(error => notifyError("Aura trigger", error)));
    element.querySelectorAll('[data-kin="trigger-apply"]').forEach(node => node.addEventListener("click", () => press({ save: false }).catch(error => notifyError("Aura trigger", error))));
    element.querySelector('[data-kin="trigger-targets"]')?.addEventListener("click", () => press({ save: Boolean(data.trigger.save), targets: [...game.user.targets].map(token => token.document.uuid) }).catch(error => notifyError("Aura trigger", error)));
    element.querySelector('[data-kin="trigger-skip"]')?.addEventListener("click", () => press({ skip: true }).catch(error => notifyError("Aura trigger", error)));
}

const label = slug => String(slug ?? "").replace(/^./, letter => letter.toUpperCase());

registerPress("trigger", async (message, payload) => {
    if (!payload.skip) return runTrigger(message, { save: Boolean(payload.save), targets: Array.isArray(payload.targets) ? payload.targets.filter((uuid) => typeof uuid === "string") : null, statistic: typeof payload.statistic === "string" ? payload.statistic : null });
    if (message.flags[MODULE_ID].trigger.status === "open") await message.update({ [`flags.${MODULE_ID}.trigger.status`]: "skipped" });
});
export async function runTrigger(message, { save, targets = null, statistic: chosen = null }) {
    const data = message.flags[MODULE_ID].trigger;
    if (data.status !== "open") return;
    const holderToken = await fromUuid(data.holderTokenUuid);
    const holder = holderToken?.actor;
    const effect = await fromUuid(data.effectUuid).catch(() => null);
    const tokens = (targets ?? (data.targetTokenUuid ? [data.targetTokenUuid] : [])).map(uuid => fromUuidSync(uuid)).filter(token => token?.actor);
    const trigger = data.trigger;
    const map = new Map();
    const changes = [];
    // (Every save first: one not rolled — a closed dialog — stops the card with nothing applied. Suite review 12-20.)
    const degrees = new Map();
    for (const token of tokens) {
        let degree = "failure";
        if (save && trigger.save) {
            // (Winter Sleet: the creature's Acrobatics check or its Reflex save, either against the DC − 2.)
            const slug = chosen && [trigger.save.statistic, trigger.save.alternative].includes(chosen) ? chosen : trigger.save.statistic;
            const statistic = token.actor.saves?.[slug] ?? token.actor.skills?.[slug] ?? token.actor.getStatistic?.(slug);
            const dc = (classDC(holder) ?? 10) + Number(trigger.save.adjustment ?? 0);
            const roll = await statistic?.roll({ dc: { value: dc }, origin: holder, extraRollOptions: ["item:trait:impulse"], createMessage: true, skipDialog: true });
            degree = degreeKey(roll?.degreeOfSuccess);
            if (!degree) throw Object.assign(new Error(`${token.name}'s save wasn't rolled; nothing was applied`), { nothingApplied: true });
        }
        degrees.set(token, degree);
    }
    let damageJSON = null;
    if (trigger.damage) {
        const DamageRoll = DamageRollClass();
        const roll = await new DamageRoll(componentsFormula(trigger.damage.map(component => ({ ...component, type: component.type ?? holder.flags?.system?.kineticist?.thermalNimbus ?? "fire" })))).evaluate();
        await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor: holder }), flavor: escapeHTML(effect?.name ?? "Aura") });
        damageJSON = JSON.stringify(roll.toJSON());
    }
    for (const token of tokens) {
        map.set(token.id, { actor: token.actor, token });
        const degree = degrees.get(token);
        const list = resolveAuraTrigger(trigger, { id: token.id }, degree).map(change => change.op === "damage" && !change.components ? change : change.op === "damage" ? { ...change, components: undefined, roll: "shared" } : change);
        if (trigger.effect) list.push({ op: "effect", target: token.id, effect: { ...trigger.effect, flags: { trigger: effect?.id ?? null } } });
        // (Conditions from a stance's save — Drifting Pollen — are linked to the stance so a creature "doesn't attempt a new save if already affected".)
        changes.push(...list.map(change => change.op === "condition" ? { ...change, duration: change.duration ?? null, flags: { trigger: effect?.id ?? null } } : change));
    }
    const log = await applyChanges(changes, { sourceActor: holder, sourceToken: holderToken, item: null, plan: { source: { name: effect?.name ?? "Aura" }, level: holder.level, traits: [] }, instanceId: effect?.flags?.[MODULE_ID]?.instance ?? null, occurrence: message.id, damageJSON, targets: map, dc: classDC(holder) });
    await message.update({ [`flags.${MODULE_ID}.trigger.status`]: `applied: ${log.join("; ")}` });
}

// ---------------------------------------------------------------- start-of-turn prompts (Final Gate, Effortless Impulse, Imperious Aura)

function startOfTurnPromptActors(combat) {
    const actor = combat.combatant?.actor;
    if (!actor?.itemTypes?.feat) return [];
    const has = slug => actor.itemTypes.feat.some(feat => feat.slug === slug);
    return has("final-gate") || has("effortless-impulse") || has("imperious-aura") ? [actor] : [];
}

async function startOfTurnPrompt(actor) {
    const lines = [];
    const has = slug => actor.itemTypes.feat.some(feat => feat.slug === slug);
    if (has("final-gate") && !kineticAuraOf(actor)) lines.push("Final Gate: your kinetic aura is inactive — your first action is Channel Elements (free), unless you suppress it.");
    if (has("effortless-impulse") && trackersOf(actor).some(tracker => tracker.flags[MODULE_ID].sustain)) lines.push("Effortless Impulse (free): Sustain one of your active impulses — use its card's Sustain.");
    if (has("imperious-aura") && kineticAuraOf(actor)) lines.push("Imperious Aura (free): use a stance impulse that affects your kinetic aura.");
    if (!lines.length) return;
    const owners = game.users.filter(user => actor.testUserPermission?.(user, "OWNER")).map(user => user.id);
    await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), whisper: owners, content: lines.map(line => `<p>${escapeHTML(line)}</p>`).join("") });
}

/**
 * Safe Elements: when the kineticist Channels Elements or uses a stance impulse, designate up to its Constitution modifier (minimum 1) creatures as
 * immune to the aura's benefits or to its damage and drawbacks. The module skips the aura's damage triggers for the second group; the first is the
 * GM's (PF2e's Aura rules hand out the benefits).
 */
export async function designateSafeElements(actor, tokens, group) {
    const max = Math.max(1, Number(actor?.abilities?.con?.mod ?? actor?.system?.abilities?.con?.mod ?? 1));
    const uuids = tokens.map(token => (token.document ?? token).actor?.uuid).filter(Boolean).slice(0, max);
    await actor.setFlag(MODULE_ID, "safeElements", { ...(actor.flags?.[MODULE_ID]?.safeElements ?? {}), [group]: uuids });
    return uuids;
}
