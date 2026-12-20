// Foundry helpers shared by the runtime. Conventions agreed with the other PF2e modules: only the active GM acts on hooks; chat-card handlers skip
// messages carrying flags.pf2e.context.type; hooks on every Combat update return at once when nothing of ours is recorded.

export const MODULE_ID = "pf2e-automatic-kineticist-resolution";
export const SOCKET = `module.${MODULE_ID}`;

export const isActiveGM = () => Boolean(game.users?.activeGM?.isSelf);
export const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
export const clone = value => (value == null ? value : foundry.utils.deepClone(value));
export const randomID = () => foundry.utils.randomID();

export function notifyError(context, error) {
    console.error(`${MODULE_ID} | ${context}`, error);
    ui.notifications?.error(`${context}: ${error?.message ?? error}`);
}

/** The actor that posted a chat message (a token's actor first). */
export function actorFromMessage(message) {
    try { if (message.actor) return message.actor; } catch (_) {}
    const speaker = message.speaker ?? {};
    if (speaker.scene && speaker.token) {
        const actor = game.scenes.get(speaker.scene)?.tokens.get(speaker.token)?.actor;
        if (actor) return actor;
    }
    return speaker.actor ? game.actors.get(speaker.actor) ?? null : null;
}

/** The token document of an actor on the viewed scene (the speaker's, when it's that actor's). */
export function tokenOf(actor, speakerTokenId = null) {
    if (!actor) return null;
    const tokens = actor.getActiveTokens?.(true, true) ?? [];
    return tokens.find(token => token.id === speakerTokenId) ?? tokens[0] ?? null;
}

/** "rounds"-style durations for a PF2e Effect (system.duration) from a plan duration and its clock. */
export function systemDuration(duration) {
    if (!duration) return { value: -1, unit: "unlimited", expiry: null, sustained: false };
    if (duration.kind === "time") return { value: duration.rounds >= 14400 && duration.rounds % 14400 === 0 ? duration.rounds / 14400 : duration.rounds >= 600 && duration.rounds % 600 === 0 ? duration.rounds / 600 : duration.rounds >= 10 && duration.rounds % 10 === 0 ? duration.rounds / 10 : duration.rounds,
        unit: duration.rounds >= 14400 && duration.rounds % 14400 === 0 ? "days" : duration.rounds >= 600 && duration.rounds % 600 === 0 ? "hours" : duration.rounds >= 10 && duration.rounds % 10 === 0 ? "minutes" : "rounds", expiry: "turn-start", sustained: false };
    if (duration.kind === "source-turn" || duration.kind === "target-turn") return { value: duration.current ? 0 : 1, unit: "rounds", expiry: duration.edge === "start" ? "turn-start" : "turn-end", sustained: false };
    return { value: -1, unit: "unlimited", expiry: null, sustained: false };
}

/** The kineticist's class DC (the impulse statistic's, which PF2e builds on the kineticist class DC). */
export function classDC(actor) {
    const candidates = [actor?.getStatistic?.("impulse")?.dc?.value, actor?.getStatistic?.("kineticist")?.dc?.value, actor?.classDC?.dc?.value, actor?.system?.attributes?.classDC?.value, actor?.system?.attributes?.classOrSpellDC?.value];
    return candidates.map(Number).find(value => Number.isFinite(value) && value > 0) ?? null;
}

/** A save or check's degree as the plan's key. */
export function degreeKey(value) {
    if (typeof value === "string" && ["criticalSuccess", "success", "failure", "criticalFailure"].includes(value)) return value;
    return ["criticalFailure", "failure", "success", "criticalSuccess"][Number(value)] ?? null;
}

/** PF2e's DamageRoll class. */
export function DamageRollClass() {
    return CONFIG.Dice?.rolls?.find(candidate => candidate?.name === "DamageRoll") ?? Roll;
}

/** A plan's damage components → one PF2e damage formula: "{2d6[fire],1d4[persistent,bleed]}". */
export function componentsFormula(components, { multiplier = 1, dieStep = null } = {}) {
    const parts = (components ?? []).map(component => {
        let formula = String(component.formula);
        if (dieStep && component.type === dieStep.type) formula = formula.replace(/d(\d+)/g, (_, faces) => `d${dieStep.next(Number(faces))}`);
        const tags = [component.category, component.type === "untyped" ? null : component.type].filter(Boolean);
        return `${/[+\-*]/.test(formula) && tags.length ? `(${formula})` : formula}${tags.length ? `[${tags.join(",")}]` : ""}`;
    });
    if (!parts.length) return null;
    const body = parts.length === 1 && multiplier === 1 ? parts[0] : `{${parts.join(",")}}`;
    return multiplier === 1 ? body : `(${body}) * ${multiplier}`;
}

/** Ask a yes/no or pick question (DialogV2). */
export async function ask(title, question, options) {
    return foundry.applications.api.DialogV2.wait({
        window: { title }, content: `<p>${escapeHTML(question)}</p>`,
        buttons: options.map((option, index) => ({ action: String(index), label: option.label, default: index === 0 })), rejectClose: false, close: () => null
    }).then(choice => (choice == null ? null : options[Number(choice)]?.value ?? null));
}

/** Every token document on the viewed scene whose centre lies within a Region. */
export function tokensInRegion(region) {
    const scene = region?.parent ?? canvas.scene;
    return (scene?.tokens ?? []).filter(token => {
        try { return region.testPoint?.({ x: token.x + (token.width * scene.grid.size) / 2, y: token.y + (token.height * scene.grid.size) / 2, elevation: token.elevation ?? 0 }) ?? token.regions?.has?.(region); }
        catch (_) { return token.regions?.has?.(region) ?? false; }
    });
}

/** The distance in feet between two tokens (Foundry's grid measure). */
export function distanceBetween(a, b) {
    try {
        const ta = a?.object ?? a, tb = b?.object ?? b;
        // (A plain position — a move's destination — has no placeable: measure centre to centre on the grid.)
        if (ta?.distanceTo && tb?.document && ta.scene === canvas.scene) return ta.distanceTo(tb);
        // (The tokens' own scene's grid: an event on a scene the GM isn't viewing.)
        const own = (tb?.parent ?? ta?.parent)?.grid;
        const grid = typeof own?.measurePath === "function" ? own : canvas.grid;
        const centre = t => t.center ?? { x: t.x + Number(t.width ?? 1) * grid.size / 2, y: t.y + Number(t.height ?? 1) * grid.size / 2 };
        return grid.measurePath([centre(ta), centre(tb)]).distance;
    } catch (_) { return null; }
}

/**
 * Is a place (a token, or {x, y, elevation, width, height, parent}) within a token's kinetic aura? The same scene, the horizontal distance
 * on the grid and the height difference combined as the grid counts diagonals (every second one 10 feet), from the holder where it is now.
 */
export function auraContains(holderToken, place) {
    const holder = holderToken?.document ?? holderToken;
    if (!holder || !place) return false;
    if (place.parent && holder.parent && place.parent.id !== holder.parent.id) return false;
    // (Scene Levels: a token on another Level isn't in the aura, however close.)
    const level = holder.level ?? null, other = place.level ?? null;
    if (level != null && other != null && level !== other) return false;
    const actor = holder.actor;
    const radius = Number(actor?.flags?.system?.kineticist?.auraRadius ?? actor?.auras?.get?.("kinetic-aura")?.radius ?? 10);
    // (From the holder's nearest square to the creature's nearest square, on the scene's grid; height counted the same way.)
    const grid = holder.parent?.grid ?? canvas?.grid;
    const size = Number(grid?.size ?? canvas?.grid?.size ?? 100) || 100;
    const step = Number(grid?.distance ?? canvas?.grid?.distance ?? 5) || 5;
    const span = t => { const x = Math.round(Number(t.x) / size), y = Math.round(Number(t.y) / size); return { x0: x, x1: x + Math.max(1, Math.round(Number(t.width ?? 1))) - 1, y0: y, y1: y + Math.max(1, Math.round(Number(t.height ?? 1))) - 1 }; };
    const h = span(holder), o = span(place);
    const gap = (a0, a1, b0, b1) => Math.max(0, b0 - a1, a0 - b1);
    const dx = gap(h.x0, h.x1, o.x0, o.x1), dy = gap(h.y0, h.y1, o.y0, o.y1);
    const dz = Math.round(Math.abs(Number(place.elevation ?? 0) - Number(holder.elevation ?? 0)) / step);
    // (Squares apart, not counting the holder's own: every second diagonal counts double — the 5-10 rule, in three axes.)
    const [a1, b1, c1] = [dx, dy, dz].sort((p, q) => q - p);
    const squares = a1 + Math.floor((b1 + c1) / 2);
    return squares * step <= radius;
}

/** Is a token within an actor's kinetic aura (the Aura rule's radius, from the aura's centre)? */
export function inKineticAura(kineticistToken, token) {
    const actor = kineticistToken?.actor;
    const radius = Number(actor?.flags?.system?.kineticist?.auraRadius ?? actor?.auras?.get?.("kinetic-aura")?.radius ?? 10);
    const distance = distanceBetween(kineticistToken, token);
    return distance != null && distance <= radius;
}
