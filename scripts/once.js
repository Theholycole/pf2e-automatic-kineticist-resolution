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
export async function runPress(kind, target, payload, userId) {
    const run = handlers.get(kind);
    const message = typeof target === "string" ? game.messages?.get?.(target) : target;
    if (!run || !message) return undefined;
    return once(`${kind}:${message.id}`, () => run(message, payload ?? {}, userId));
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
