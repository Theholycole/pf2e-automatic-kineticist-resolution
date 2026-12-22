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
