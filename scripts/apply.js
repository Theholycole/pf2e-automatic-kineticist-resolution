// The apply layer: Change ops (src/core/resolve.js) → PF2e documents. Runs on the active GM's client only (cards route their Apply here).
import { MODULE_ID, clone, escapeHTML, systemDuration, DamageRollClass, componentsFormula, tokenOf } from "./utils.js";
import { forcedMove } from "./movement.js";

const ICON = "systems/pf2e/icons/default-icons/effect.svg";

/** The condition item's compendium UUID for a slug (PF2e's ConditionManager). */
export function conditionUuid(slug) {
    const condition = game.pf2e?.ConditionManager?.getCondition?.(slug);
    return condition?.sourceId ?? condition?._stats?.compendiumSource ?? condition?.uuid ?? null;
}

/** The context PF2e reads from an Effect's origin ("origin:signature", the origin actor's initiative for turn-based expiry). */
function originContext(context) {
    const actor = context.sourceActor, token = context.sourceToken, item = context.item;
    return { origin: { actor: actor?.uuid ?? null, token: token?.uuid ?? null, item: item?.uuid ?? null, spellcasting: null, rollOptions: [...(item?.getRollOptions?.("origin:item") ?? []), ...(actor?.getSelfRollOptions?.("origin") ?? [])] }, target: null, roll: null };
}

/** The initiative a turn-edged duration counts from: the source's for "your next turn", the target's for "its next turn". */
function startInitiative(duration, context, targetActor) {
    const combat = game.combat;
    if (!combat?.started || !duration) return null;
    const actor = duration.kind === "target-turn" ? targetActor : context.sourceActor;
    return combat.combatants.find(combatant => combatant.actor?.uuid === actor?.uuid || combatant.actorId === actor?.id)?.initiative ?? null;
}

/**
 * A generated Effect's source: its rules, granted conditions, duration and the module's flags (the impulse instance it belongs to, how it ends).
 * spec: { name, rules, conditions: [{slug, value}], duration, text, img, flags }
 */
export function effectSource(spec, context, targetActor) {
    const rules = clone(spec.rules ?? []);
    for (const condition of spec.conditions ?? []) {
        const uuid = conditionUuid(condition.slug);
        if (!uuid) continue;
        rules.push({ key: "GrantItem", uuid, onDeleteActions: { grantee: "restrict" }, ...(condition.value != null ? { alterations: [{ mode: "override", property: "badge-value", value: condition.value }] } : {}) });
    }
    const duration = systemDuration(spec.duration);
    const description = [spec.text ? `<p>${escapeHTML(spec.text)}</p>` : "", `<p>From <strong>${escapeHTML(context.item?.name ?? context.plan?.source?.name ?? "an impulse")}</strong> (${escapeHTML(context.sourceActor?.name ?? "")}).</p>`, untilText(spec.duration)].join("");
    return {
        type: "effect",
        name: spec.name ?? context.plan?.source?.name ?? "Impulse",
        img: spec.img ?? context.item?.img ?? ICON,
        system: {
            description: { value: description },
            duration,
            rules,
            level: { value: Number(context.plan?.level ?? context.sourceActor?.level ?? 1) },
            tokenIcon: { show: true },
            unidentified: false,
            start: { value: game.time.worldTime, initiative: startInitiative(spec.duration, context, targetActor) },
            context: originContext(context),
            traits: { value: [...(spec.traits ?? [])], otherTags: [] }
        },
        flags: { [MODULE_ID]: { instance: context.instanceId ?? null, impulse: context.plan?.source?.slug ?? null, sourceActor: context.sourceActor?.uuid ?? null, duration: spec.duration ?? null,
            ...(spec.immunity ? { immunity: spec.immunity } : {}), ...(spec.endsWithSourceAura ? { endsWithSourceAura: true } : {}), ...(spec.generated ? { generated: spec.generated } : {}), ...(spec.flags ?? {}) } }
    };
}

function untilText(duration) {
    if (!duration) return "";
    const text = {
        "source-turn": `Until the ${duration.edge} of the kineticist's next turn.`,
        "target-turn": `Until the ${duration.edge} of its next turn.`,
        impulse: "As long as the impulse lasts (ends with it).",
        area: "As long as it remains in the area.",
        escape: "Until it Escapes (DC: the kineticist's class DC).",
        linked: `Until it's no longer ${duration.to}.`
    }[duration.kind];
    return text ? `<p><em>${escapeHTML(text)}</em></p>` : "";
}

/** Create an Effect (PF2e's by UUID, or a generated one) on an actor. Returns the created item. */
export async function createEffect(actor, spec, context) {
    let source;
    if (spec.uuid) {
        const found = await fromUuid(spec.uuid).catch(() => null);
        if (!found) throw new Error(`${spec.name ?? spec.uuid} couldn't be found.`);
        source = found.toObject();
        source.system.context = originContext(context);
        source.system.level = { value: Number(context.plan?.level ?? context.sourceActor?.level ?? 1) };
        source.system.start = { value: game.time.worldTime, initiative: startInitiative(spec.duration, context, actor) };
        if (spec.duration && source.system.duration?.unit === "unlimited") source.system.duration = systemDuration(spec.duration);
        source._stats = { ...(source._stats ?? {}), compendiumSource: spec.uuid };
        source.flags = foundry.utils.mergeObject(source.flags ?? {}, { [MODULE_ID]: { instance: context.instanceId ?? null, impulse: context.plan?.source?.slug ?? null, sourceActor: context.sourceActor?.uuid ?? null, duration: spec.duration ?? null, ...(spec.flags ?? {}) } });
        // (A stance Effect's ChoiceSet answered on the card: Thermal Nimbus' cold or fire. PF2e reads the selection from the rule and the item's flags.)
        if (spec.choices) for (const rule of source.system.rules ?? []) if (rule.key === "ChoiceSet" && rule.flag && spec.choices[rule.flag] != null) {
            rule.selection = spec.choices[rule.flag];
            foundry.utils.setProperty(source, `flags.pf2e.rulesSelections.${rule.flag}`, spec.choices[rule.flag]);
        }
    } else source = effectSource(spec, context, actor);
    const [created] = await actor.createEmbeddedDocuments("Item", [source]);
    // (PF2e sets start.initiative from the origin actor's combatant; a target-turn duration counts from the target's.)
    const wanted = startInitiative(spec.duration, context, actor);
    if (created && wanted != null && created.system?.start?.initiative !== wanted) await created.update({ "system.start.initiative": wanted }).catch(() => null);
    return created ?? null;
}

/** A condition: an untimed one directly (PF2e's own condition), a timed or linked one inside a module Effect. */
export async function applyCondition(actor, change, context) {
    const duration = change.duration;
    if (!duration) {
        // (PF2e's increaseCondition ADDS its value: a new valued condition is created from its source at the text's value; a higher one stays.)
        const existing = actor.getCondition?.(change.slug) ?? actor.itemTypes?.condition?.find(item => item.slug === change.slug) ?? null;
        if (existing) {
            if (change.value != null && Number(existing.value ?? 0) < change.value) return existing.update({ "system.value.value": change.value });
            return existing;
        }
        const condition = game.pf2e?.ConditionManager?.getCondition?.(change.slug);
        if (!condition) throw new Error(`PF2e has no "${change.slug}" condition.`);
        const source = condition.toObject();
        if (change.value != null && source.system?.value) source.system.value.value = change.value;
        // (Tagged with what gave it — a stance's save — so "already affected" can be read.)
        if (change.flags) source.flags = foundry.utils.mergeObject(source.flags ?? {}, { [MODULE_ID]: change.flags });
        const [created] = await actor.createEmbeddedDocuments("Item", [source]);
        return created ?? null;
    }
    const label = `${change.slug.replace(/(^|-)([a-z])/g, (_, dash, letter) => `${dash ? " " : ""}${letter.toUpperCase()}`)}${change.value != null ? ` ${change.value}` : ""}`;
    return createEffect(actor, { name: `${context.plan?.source?.name ?? "Impulse"}: ${label}`, conditions: [{ slug: change.slug, value: change.value }], duration,
        flags: { ...(change.flags ?? {}), kind: "condition", linkedTo: duration.kind === "linked" ? duration.to : null, areaBound: duration.kind === "area" ? context.regionUuid ?? true : null, escapeDc: duration.kind === "escape" ? context.dc : null } }, context);
}

/** The shared damage roll from a card's stored JSON, altered by a multiplier (PF2e's own half/double). */
export function storedRoll(json) {
    if (!json) return null;
    const DamageRoll = DamageRollClass();
    try { return DamageRoll.fromData(typeof json === "string" ? JSON.parse(json) : json); } catch (_) { return null; }
}

export async function applyDamageChange(actor, change, context) {
    const token = tokenOf(actor, change.tokenId);
    // (One card's or pulse's damage to a stand and its user counts once: the Stand module knows it by this. Without an occurrence it goes by
    // the roll itself, so a later pulse of the same impulse is its own.)
    const effectUse = context.occurrence ? `impulse:${context.occurrence}:${change.amount != null ? `amount:${change.type ?? "untyped"}` : change.components ? `components:${JSON.stringify(change.components)}` : "roll"}` : undefined;
    let damage;
    if (change.amount != null) {
        const DamageRoll = DamageRollClass();
        damage = await new DamageRoll(`${change.amount}[${change.type ?? "untyped"}]`).evaluate();
    } else if (change.components) {
        const formula = componentsFormula(change.components, { multiplier: change.multiplier ?? 1 });
        damage = await new (DamageRollClass())(formula).evaluate();
        if (context.postRiderRolls !== false) await damage.toMessage({ speaker: ChatMessage.getSpeaker({ actor: context.sourceActor }), flavor: `${escapeHTML(context.plan?.source?.name ?? "")}: ${escapeHTML(actor.name)}` }).catch(() => null);
    } else {
        const roll = storedRoll(context.damageJSON);
        if (!roll) throw new Error("Roll the damage first.");
        damage = change.multiplier === 1 ? roll : typeof roll.alter === "function" ? roll.alter(change.multiplier, 0) : Math.floor(roll.total * change.multiplier);
    }
    // (Pacifying Infusion: the impulse gains the nonlethal trait — PF2e's own immunities to nonlethal attacks read it.)
    const traits = [...(context.plan?.traits ?? []), ...(context.nonlethal ? ["nonlethal"] : [])];
    const rollOptions = new Set([...(context.plan?.resolution?.check ? ["area-damage"].filter(() => !!context.plan.targeting?.area) : []), ...traits.map(trait => `item:trait:${trait}`), "item:trait:impulse",
        ...(context.countsAs === "spell" ? ["item:type:spell", "spell", "magical"] : context.countsAs === "strike" ? ["action:strike", "strike"] : [])]);
    // (Extract Element's matter from this creature in this kineticist's aura, still there: its resistances ignored, an immunity a resistance.)
    const extracted = extractedBy(actor, context.sourceActor);
    const adjusted = extracted ? extractedDamage(actor, damage, rollOptions) : null;
    if (adjusted) {
        await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor: context.sourceActor }), whisper: ChatMessage.getWhisperRecipients("GM").map(user => user.id),
            content: `<p><strong>Extract Element</strong> — ${escapeHTML(actor.name)}: ${adjusted.notes.map(escapeHTML).join("; ")}. ${adjusted.total} damage.</p>` }).catch(() => null);
        const DamageRoll = DamageRollClass();
        const flat = await new DamageRoll(`${adjusted.total}[untyped]`).evaluate();
        return actor.applyDamage({ damage: flat, token: token?.object ?? token ?? undefined, item: context.item ?? undefined, rollOptions, skipIWR: true, effectUse });
    }
    return actor.applyDamage({ damage, token: token?.object ?? token ?? undefined, item: context.item ?? undefined, rollOptions, skipIWR: Boolean(change.skipIwr), effectUse });
}

/** The creature's live (not expired) "Elemental Matter Extracted" Effect from this kineticist (null: none, expired, or another kineticist's). */
export function extractedBy(actor, source) {
    if (!actor || !source?.uuid) return null;
    return (actor.itemTypes?.effect ?? []).find(effect => {
        if (effect.isExpired || effect.system?.expired) return false;
        const flags = effect.flags?.[MODULE_ID] ?? {};
        return flags.sourceActor === source.uuid && (flags.extracted || flags.generated === "extracted" || effect.name === "Elemental Matter Extracted");
    }) ?? null;
}

const PHYSICAL = new Set(["bludgeoning", "piercing", "slashing", "bleed"]);
const ENERGY = new Set(["acid", "cold", "electricity", "fire", "force", "sonic", "vitality", "void"]);

/** The statements an IWR entry is tested against for one damage instance: the damage's roll options and the instance's own. */
function instanceStatements(instance, rollOptions) {
    const type = instance.type ?? "untyped";
    const own = instance.formalDescription instanceof Set ? [...instance.formalDescription] : [];
    return new Set([...(rollOptions ?? []), ...own, "damage", `damage:type:${type}`, ...(PHYSICAL.has(type) ? ["damage:category:physical"] : ENERGY.has(type) ? ["damage:category:energy"] : [])]);
}

/** Does this IWR entry apply? PF2e's own predicate (type and exceptions) when the entry has one; else a plain reading of its type. */
function iwrApplies(entry, statements) {
    if (typeof entry?.test === "function") return entry.test([...statements]);
    const reads = type => type === "all-damage" ? statements.has("damage") : type === "physical" || type === "energy" ? statements.has(`damage:category:${type}`)
        : type === "area-damage" ? statements.has("area-damage") : statements.has(`damage:type:${type}`) || statements.has(`item:trait:${type}`);
    return reads(entry?.type) && !(entry?.exceptions ?? []).some(exception => reads(typeof exception === "string" ? exception : exception?.type));
}

/**
 * The damage after Extract Element, or null for PF2e's own handling — no applicable resistance, no immunity to the damage type and no
 * stacking of weaknesses, or a roll without typed instances, or with persistent ones. Per instance: applicable resistances are ignored, an immunity to its damage type becomes
 * resistance equal to the creature's level, other immunities stand. Weaknesses (Cole, 2026-12-20): only the highest weakness that applies to
 * any damaged instance, added once for the roll.
 */
export function extractedDamage(actor, roll, rollOptions = []) {
    const instances = roll?.instances;
    if (!Array.isArray(instances) || !instances.length || instances.some(instance => instance.persistent)) return null;
    const list = key => [...(actor.attributes?.[key] ?? actor.system?.attributes?.[key] ?? [])];
    const level = Number(actor.level ?? actor.system?.details?.level?.value ?? 0);
    const rows = instances.map(instance => {
        const type = instance.type ?? "untyped";
        const statements = instanceStatements(instance, rollOptions);
        const immunities = list("immunities").filter(entry => iwrApplies(entry, statements));
        return { type, amount: Number(instance.total ?? 0), statements, typeImmunity: immunities.find(entry => entry.type === type) ?? null,
            otherImmunity: immunities.find(entry => entry.type !== type) ?? null, resisted: list("resistances").filter(entry => iwrApplies(entry, statements)) };
    });
    const weaknesses = list("weaknesses");
    // (Cole, 2026-12-20: "only the highest weakness should apply regardless of whether there's a resistance or immunity." With nothing to
    // adjust, PF2e's own handling stays unless it would add more than that one weakness — its per-instance highest plus apply-once ones.)
    if (!rows.some(row => row.typeImmunity || row.resisted.length)) {
        const hit = rows.filter(row => !row.otherImmunity && row.amount > 0);
        const value = entry => Number(entry.value ?? 0);
        const once = weaknesses.filter(entry => entry.applyOnce && hit.some(row => iwrApplies(entry, row.statements)));
        const native = hit.reduce((sum, row) => sum + Math.max(0, ...weaknesses.filter(entry => !entry.applyOnce && iwrApplies(entry, row.statements)).map(value)), 0) + once.reduce((sum, entry) => sum + value(entry), 0);
        const highest = Math.max(0, ...weaknesses.filter(entry => hit.some(row => iwrApplies(entry, row.statements))).map(value));
        if (native <= highest) return null;
    }
    const notes = [];
    const damaged = [];
    let total = 0;
    for (const row of rows) {
        let amount = row.amount;
        if (row.otherImmunity) { notes.push(`immune to ${row.type} (${row.otherImmunity.type}) — 0`); continue; }
        if (row.typeImmunity) { const after = Math.max(0, amount - level); notes.push(`immunity to ${row.type} becomes resistance ${level} (${amount} → ${after})`); amount = after; }
        else if (row.resisted.length) notes.push(`resistance ${row.resisted.map(entry => `${entry.type} ${entry.value}`).join(", ")} to ${row.type} ignored`);
        if (amount > 0) damaged.push(row);
        total += amount;
    }
    // (Cole, 2026-12-20: "use only the highest weakness" — one weakness for the whole roll, the highest of those that apply to a damaged instance.)
    const weak = weaknesses.filter(entry => damaged.some(row => iwrApplies(entry, row.statements)))
        .reduce((best, entry) => !best || Number(entry.value ?? 0) > Number(best.value ?? 0) ? entry : best, null);
    if (weak) { total += Number(weak.value ?? 0); notes.push(`weakness ${weak.type} ${weak.value} applies (the highest)`); }
    return { total, notes };
}

export async function applyHealing(actor, amount, context) {
    if (!(amount > 0)) return null;
    const token = tokenOf(actor);
    return actor.applyDamage({ damage: -amount, token: token?.object ?? token ?? undefined, skipIWR: true, effectUse: context?.occurrence ? `impulse:${context.occurrence}:heal` : undefined, rollOptions: new Set(["item:trait:healing", "item:trait:impulse"]) });
}

export async function applyTempHp(actor, amount) {
    const current = Number(actor.system?.attributes?.hp?.temp ?? 0);
    if (amount > current) await actor.update({ "system.attributes.hp.temp": amount });
}

/**
 * Apply one Change op; throws when it can't be done (its creature gone included). Returns its log line. context: { sourceActor, sourceToken, item,
 * plan, instanceId, occurrence (this application of it, the same for all its creatures), damageJSON, healingTotal, dc, regionUuid, targets: Map(id → { actor, token }) }.
 */
export async function applyChange(change, context) {
    const entry = change.target === "source" ? { actor: context.sourceActor, token: context.sourceToken } : context.targets?.get?.(change.target) ?? null;
    const actor = entry?.actor ?? null;
    const needsActor = ["damage", "heal", "tempHp", "condition", "effect", "ownership", "followUp"].includes(change.op);
    if (needsActor && !actor) throw new Error("its creature is gone");
    switch (change.op) {
        case "damage": await applyDamageChange(actor, { ...change, tokenId: entry.token?.id }, context); return `${actor.name}: damage ×${change.multiplier ?? 1}${change.components ? ` (${componentsFormula(change.components)})` : ""}`;
        case "heal": { const amount = change.amount ?? context.healingTotal; await applyHealing(actor, amount, context); return `${actor.name}: regains ${amount} HP`; }
        case "tempHp": await applyTempHp(actor, change.amount); return `${actor.name}: ${change.amount} temporary HP`;
        case "condition": await applyCondition(actor, change, context); return `${actor.name}: ${change.slug}${change.value != null ? ` ${change.value}` : ""}`;
        case "effect": await createEffect(actor, change.effect, context); return `${actor.name}: ${change.effect.name ?? "Effect"}`;
        case "move": { if (!entry?.token) throw new Error("its token is gone"); const result = await applyMove(entry.token, change, context); return `${actor?.name}: ${result}`; }
        case "ownership": await grantControl(actor, context); return `${actor.name}: controlled by ${context.sourceActor?.name}`;
        case "followUp": await createEffect(actor, { name: `${context.plan?.source?.name}: pending`, duration: null, rules: [], text: change.plan?.question ?? "A follow-up at its turn.", flags: { kind: "followUp", followUp: { when: change.when, ...change.plan, dc: context.dc } } }, context); return `${actor.name}: follow-up at ${change.when}`;
        case "note": return `${actor?.name ? `${actor.name}: ` : ""}${change.text}`;
        default: return `(${change.op} left to the GM)`;
    }
}

/** Apply a list of Change ops, each on its own (a failure logged, the rest still applied). Returns a log of what was done. */
export async function applyChanges(changes, context) {
    const log = [];
    for (const change of changes) {
        const entry = change.target === "source" ? { actor: context.sourceActor } : context.targets?.get?.(change.target) ?? null;
        try {
            // (Old behaviour kept for the aura and lingering-area cards: a change whose creature is gone is skipped.)
            if (!entry?.actor && change.op !== "note") continue;
            log.push(await applyChange(change, context));
        } catch (error) {
            console.error(`${MODULE_ID} | ${change.op} failed`, error);
            log.push(`${entry?.actor?.name ?? "?"}: ${change.op} failed — ${error.message}`);
        }
    }
    return log;
}

async function applyMove(token, change, context) {
    const document = token.document ?? token;
    if (change.kind === "push" || change.kind === "shift") {
        const from = context.areaCenter ?? context.sourceToken?.object?.center ?? context.sourceToken?.center ?? null;
        if (!from) return `push ${change.distance} feet (no source point: move it by hand)`;
        if (!change.distance) return `pushed: ${change.text ?? "the GM moves it"}`;
        const result = await forcedMove(document, { point: from, direction: "away", feet: change.distance, reason: context.plan?.source?.name });
        return result.moved ? `pushed ${change.distance} feet${result.stoppedBy ? ` (stopped: ${result.stoppedBy})` : ""}` : `not moved (${result.stoppedBy ?? result.reason})`;
    }
    if (change.kind === "push-down" || change.kind === "descend") {
        const now = Number(document.elevation ?? 0);
        const to = Math.max(0, now - Number(change.distance ?? 0));
        if (to !== now) await document.update({ elevation: to }, { [MODULE_ID]: { forcedMovement: true } });
        return `down ${now - to} feet${change.noFallDamage ? " (no falling damage)" : ""}`;
    }
    return `${change.kind} ${change.distance ?? ""} (the GM moves it)`;
}

/** Command Elemental: the kineticist's owners control the elemental while the impulse lasts (restored when it ends). */
async function grantControl(actor, context) {
    const owners = Object.entries(context.sourceActor?.ownership ?? {}).filter(([id, level]) => id !== "default" && level >= CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER).map(([id]) => id);
    const before = clone(actor.ownership ?? {});
    const update = Object.fromEntries(owners.map(id => [`ownership.${id}`, CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER]));
    await actor.update({ ...update, [`flags.${MODULE_ID}.controlledBy`]: { instance: context.instanceId, before } });
}

/** Restore an actor's ownership after Command Elemental ends. */
export async function releaseControl(actor) {
    const record = actor?.flags?.[MODULE_ID]?.controlledBy;
    if (!record) return;
    const update = { [`flags.${MODULE_ID}.-=controlledBy`]: null };
    for (const id of Object.keys(actor.ownership ?? {})) {
        if (id === "default") continue;
        if (record.before?.[id] == null) update[`ownership.-=${id}`] = null;
        else if (record.before[id] !== actor.ownership[id]) update[`ownership.${id}`] = record.before[id];
    }
    await actor.update(update);
}
