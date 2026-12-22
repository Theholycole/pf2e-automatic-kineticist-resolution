import { SOCKET } from "./utils.js";

// One press at a time: while a card's button works, another press of any of its buttons does nothing. (Second suite review, 12-21: two quick
// presses of Apply dealt a lingering area's damage twice.) The card's own status, read again by the caller, stops a press after it's done.
const working = new Set();

/** Run a card's task unless one is running for the same key; undefined when it was refused. */
export async function once(key, task) {
    if (working.has(key)) return undefined;
    working.add(key);
    try { return await task(); }
    finally { working.delete(key); }
}

// (Astra's 12-22 recheck 2: the lock above is one client's; two GMs pressing one card each ran it. Every trigger, lingering-area, follow-up
// and critical-junction press now runs on the active GM's client — over the socket from another GM's, with what the presser chose (their
// targets) in the payload —, one at a time per card there, and the card's own status stops a press after it's done.)
const handlers = new Map();
export const registerPress = (kind, run) => handlers.set(kind, run);
export function pressOnGM(kind, message, payload = {}) {
    const gm = game.users?.activeGM;
    if (!gm) return Promise.reject(new Error("an active GM is needed"));
    if (gm.isSelf || gm.id === game.user.id) return runPress(kind, message, payload, game.user.id);
    game.socket.emit(SOCKET, { type: "press", kind, messageId: message.id, payload, userId: game.user.id });
    ui.notifications?.info?.(`Sent to ${gm.name}, the active GM.`);
    return Promise.resolve(undefined);
}
// (Astra's 12-22 recheck: a press reserved on the card — flags.<module>.press, written and read back — before anything changes, and let go
// once the card's status says what happened. A press whose status never landed — vetoed, an error part-way — leaves the reservation: the
// card reads "check by hand", and no press runs again until a GM marks it done or reopens it.)
const FLAGS = { trigger: "trigger", later: "later", "follow-up": "followUpCard", crit: "critJunction" };
const MODULE = "pf2e-automatic-kineticist-resolution";
const latest = (message) => game.messages?.get?.(message.id) ?? message;
export async function runPress(kind, target, payload, userId) {
    const run = handlers.get(kind);
    const message = typeof target === "string" ? game.messages?.get?.(target) : target;
    if (!run || !message) return undefined;
    // (Astra's third 12-22 recheck: a settlement and a press of one card in one queue — the settlement for the reservation the GM saw.)
    if (kind === "settle") return inTurn(message.id, () => settlePress(message, payload ?? {}));
    return once(`${kind}:${message.id}`, () => inTurn(message.id, async () => {
        const flag = FLAGS[kind];
        const card = latest(message);
        if (card.flags?.[MODULE]?.[flag]?.status !== "open") return undefined;
        if (card.flags?.[MODULE]?.press) throw new Error("an earlier press may have applied: check by hand, then Mark done or Reopen on the card");
        const id = foundry.utils?.randomID?.() ?? Math.random().toString(36).slice(2);
        await Promise.resolve(card.update({ [`flags.${MODULE}.press`]: { kind, id, at: Date.now() } })).catch(() => null);
        if (latest(message).flags?.[MODULE]?.press?.id !== id) throw new Error("the card couldn't be reserved, so nothing was applied");
        let threw = null;
        try { return await run(card, payload ?? {}, userId); }
        catch (error) { threw = error; throw error; }
        finally {
            const now = latest(message);
            // (Its status written — applied, skipped —, or an error that says nothing was applied: the reservation let go. Else it stays.)
            if (now.flags?.[MODULE]?.[flag]?.status !== "open" || threw?.nothingApplied) await Promise.resolve(now.update({ [`flags.${MODULE}.press`]: null })).catch(() => null);
        }
    }));
}
const turns = new Map();
function inTurn(key, task) {
    const run = (turns.get(key) ?? Promise.resolve()).catch(() => {}).then(task);
    turns.set(key, run);
    run.finally(() => { if (turns.get(key) === run) turns.delete(key); }).catch(() => {});
    return run;
}
registerPress("settle", () => undefined);
async function settlePress(message, { how, id = null }) {
    const card = latest(message);
    const press = card.flags?.[MODULE]?.press;
    // (Only the reservation the GM decided on: a late or repeated decision about an earlier one does nothing.)
    if (!press || !id || press.id !== id) return;
    const flag = FLAGS[press.kind];
    // (And only while the card is still open: an applied card whose reservation couldn't be cleared keeps its receipt.)
    if (card.flags?.[MODULE]?.[flag]?.status !== "open") return;
    if (how === "done") await card.update({ [`flags.${MODULE}.${flag}.status`]: "Marked done by the GM", [`flags.${MODULE}.press`]: null });
    else if (how === "reopen") await card.update({ [`flags.${MODULE}.press`]: null });
}
/** A card with a press that may or may not have applied: its "check by hand" line and the GM's two buttons, in place of its own. → true when shown. */
export function unsurePress(message, element, root) {
    const press = message.flags?.[MODULE]?.press;
    const flag = press ? FLAGS[press.kind] : null;
    if (!press || message.flags?.[MODULE]?.[flag]?.status !== "open") return false;
    const left = 30000 - (Date.now() - Number(press.at));
    if (left > 0) {
        element.innerHTML = "<p><em>Applying…</em></p>";
        root.appendChild(element);
        // (Its controls at the deadline, while that same reservation stands — not only on the next render.)
        setTimeout(() => {
            const now = latest(message);
            if (now.flags?.[MODULE]?.press?.id === press.id) ui.chat?.updateMessage?.(now);
        }, left + 250);
        return true;
    }
    element.innerHTML = `<p><em>An earlier press may or may not have applied: check HP and effects by hand.</em></p>${game.user.isGM ? '<button type="button" data-kin="press-done">It applied: mark done</button> <button type="button" data-kin="press-reopen">It didn\'t: reopen</button>' : ""}`;
    root.appendChild(element);
    element.querySelector('[data-kin="press-done"]')?.addEventListener("click", () => pressOnGM("settle", message, { how: "done", id: press.id }).catch((error) => ui.notifications?.error?.(error.message)));
    element.querySelector('[data-kin="press-reopen"]')?.addEventListener("click", () => pressOnGM("settle", message, { how: "reopen", id: press.id }).catch((error) => ui.notifications?.error?.(error.message)));
    return true;
}
export function onPressSocket(data, senderId) {
    if (data?.type !== "press" || game.users?.activeGM?.id !== game.user.id) return;
    const sender = game.users.get(senderId);
    if (!sender?.isGM || data.userId !== senderId) return;
    runPress(data.kind, data.messageId, data.payload, senderId).catch((error) => {
        console.error(`pf2e-automatic-kineticist-resolution | ${data.kind}`, error);
        game.socket.emit(SOCKET, { type: "notice", userId: senderId, text: `${data.kind}: ${error.message}` });
    });
}
