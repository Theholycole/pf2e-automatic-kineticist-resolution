// Impulses with a spell's effects ("This has the effects of Wall of Stone", "You gain the benefits of the Fiery Body spell", "as a Protector Tree
// spell of a rank equal to half your level rounded up"): the spell at rank ⌈level/2⌉, the kineticist's class DC for its saves. The spell module
// (pf2e-automatic-resolution) resolves it when it's active, through its public API — never by editing or wrapping it. Without it, the card links
// the spell with its rank and DC.
import { MODULE_ID, escapeHTML } from "./utils.js";

const SPELL_MODULE = "pf2e-automatic-resolution";

/** A spell document owned by the kineticist, at the impulse's rank (PF2e's variant for the rank). */
async function spellAt(uuid, actor, rank) {
    const spell = await fromUuid(uuid).catch(() => null);
    if (!spell) return null;
    const source = spell.toObject();
    source.system.location = { value: null, heightenedLevel: rank };
    const own = new CONFIG.Item.documentClass(source, { parent: actor });
    try { return own.loadVariant?.({ castRank: rank }) ?? own; } catch (_) { return own; }
}

/**
 * The spell module's outcome as a type, for both paths (the card's spell-equivalent and an item's Elemental Spell):
 *   opened — its save card is up; applied — it applied the spell; manual — the spell's link is posted for the GM (no module, no route);
 *   cancelled — someone backed out of its dialog (nothing applied); failed — not found, or the module threw.
 * Only opened and applied count as resolved; manual counts as used (the spell is cast by hand); cancelled and failed can be tried again.
 */
export const RESOLVED = new Set(["opened", "applied"]);
const SPENT = new Set(["opened", "applied", "manual"]);
export const spellSpent = outcome => SPENT.has(outcome);

function typed(result, done) {
    const status = result?.status ?? null;
    if (status === "cancelled" || result === false) return "cancelled";
    if (status === "failed" || status === "error" || status === "refused") return "failed";
    return done;
}

async function dispatch(actor, { uuid, name, rank, dc, targets, shapeMessageId, line, flags = null }) {
    const api = game.modules.get(SPELL_MODULE)?.active ? game.modules.get(SPELL_MODULE)?.api : null;
    const link = async () => ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content: `<p>${escapeHTML(line)} @UUID[${uuid}]{${escapeHTML(name)}}</p>`, ...(flags ? { flags } : {}) });
    if (!api?.diagnose) { await link(); return { outcome: "manual", line: `${line} (the spell module isn't active: resolve the spell by hand)` }; }
    const spell = await spellAt(uuid, actor, rank);
    if (!spell) return { outcome: "failed", line: `${name} couldn't be found.` };
    const diagnosis = await api.diagnose(spell).catch(() => ({ route: "none" }));
    const options = { castRank: rank, dc, sourceActor: actor, targets, plan: diagnosis.plan, ...(shapeMessageId ? { shapeMessageId } : {}) };
    try {
        switch (diagnosis.route) {
            case "save": { const outcome = typed(await api.saves.start(spell, options), "opened"); return { outcome, line: `${line} ${outcome === "opened" ? "The spell module opened its save card." : `Not cast: ${outcome}.`}` }; }
            case "effect": { const outcome = typed(await api.execute(spell, options), "applied"); return { outcome, line: `${line} ${outcome === "applied" ? "The spell module applied it." : `Not cast: ${outcome}.`}` }; }
            case "form": {
                if (!api.forms?.start) { await link(); return { outcome: "manual", line: `${line} The spell module can't start forms here: resolve it from the spell's card.` }; }
                const outcome = typed(await api.forms.start(spell, options), "applied");
                return { outcome, line: `${line} ${outcome === "applied" ? "The spell module applied the form." : `Not cast: ${outcome}.`}` };
            }
            default:
                await link();
                return { outcome: "manual", line: `${line} The spell module has no automatic route for it (${diagnosis.route}): resolve it from the spell's card.` };
        }
    } catch (error) {
        console.error(`${MODULE_ID} | ${name}`, error);
        return { outcome: "failed", line: `${line} The spell module couldn't resolve it: ${error.message}` };
    }
}

/** Cast a spell at a rank with a DC (an item's Elemental Spell): { outcome, line }. */
export async function castSpellAt(actor, { uuid, name, rank, dc, targets = [], note = "", shapeMessageId = null }) {
    const line = `${name} at rank ${rank}, DC ${dc}${note ? ` (${note})` : ""}.`;
    return dispatch(actor, { uuid, name, rank, dc, targets, shapeMessageId, line });
}

/** The card's spell-equivalent: { outcome, line } (no spell: null). */
export async function resolveSpellEquivalent(actor, plan, context, state) {
    const data = plan.resolution.spell;
    if (!data?.uuid) return null;
    const rank = data.rankChoice ? Math.min(data.rankChoice.max, Number(state.answers?.spellRank ?? data.rankChoice.max)) : data.rank;
    const targets = [...(context.rows ?? state.targets)].filter(t => !t.excluded).map(t => fromUuidSync(t.tokenUuid)?.object).filter(Boolean);
    const line = `${plan.source.name}: ${data.name} at rank ${rank}, class DC ${state.dc}${data.adjustments?.length ? ` (${data.adjustments.join(" ")})` : ""}.`;
    return dispatch(actor, { uuid: data.uuid, name: data.name, rank, dc: state.dc, targets, shapeMessageId: context.shapeMessageId ?? null, line, flags: { [MODULE_ID]: { spellEquivalent: { uuid: data.uuid, rank, dc: state.dc } } } });
}
