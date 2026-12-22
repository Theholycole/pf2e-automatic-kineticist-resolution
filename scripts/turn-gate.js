// A turn's start and end happen once. Foundry's updateCombat also fires when the GM steps the tracker back, when it comes forward again over
// turns already played, and when a combatant's removal shifts the turn's number: none of those is a new turn. (Second suite review, 12-21.)
// Every client keeps count, so a GM who becomes the active one mid-fight knows what was played; a reload forgets.
const played = new Map(); // combat id → { turns: the turns begun, current: the one going on }
const verdicts = new WeakMap(); // an update's changes → its answer (every handler of one update gets the same)

/** Did this updateCombat begin a turn not played yet? Call it on every client, before asking who the active GM is. */
export function isNewTurn(combat, changes, options = {}) {
    if (!changes || !("turn" in changes || "round" in changes)) return false;
    if (verdicts.has(changes)) return verdicts.get(changes);
    const verdict = judge(combat, options);
    verdicts.set(changes, verdict);
    return verdict;
}

function judge(combat, options) {
    // (Not begun, or reset: its turns are all to come.)
    if (!combat?.started) { played.delete(combat?.id); return false; }
    const record = played.get(combat.id) ?? { turns: new Set(), current: null };
    played.set(combat.id, record);
    const who = combat.combatant?.id ?? null;
    const current = `${combat.round}:${who}`;
    // (Astra's 12-22 recheck 5: a turn is its round and its combatant — a combatant holds one place in the order —, not its index, which
    // shifts when one before it leaves: A, B, C played, back to B, A removed, forward to C was C's turn "again".)
    const key = `${combat.round}:${who}`;
    const same = record.current === current;
    record.current = current;
    const seen = record.turns.has(key);
    // (Stepped back: the turn left was begun, even if this client loaded after it.)
    const left = combat.previous;
    if (options?.direction === -1 && left?.combatantId) record.turns.add(`${left.round}:${left.combatantId}`);
    record.turns.add(key);
    return options?.direction !== -1 && !same && !seen;
}

export const forgetCombat = combat => { played.delete(combat?.id); };
