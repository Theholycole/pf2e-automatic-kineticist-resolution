// The squares a move passes. Foundry's moveToken hands over the waypoints: a creature walking around an area never enters it, one turning a
// corner inside it does. (Second suite review, 12-21: the straight line from start to end missed both.)
const TELEPORTS = new Set(["displace", "blink"]);

/** The positions of a straight move, square by square, both ends included. */
export function straightPath(from, to, size) {
    const steps = Math.max(1, Math.round(Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y)) / size));
    const positions = [{ ...from }];
    for (let i = 1; i <= steps; i++) {
        const share = i / steps;
        positions.push({ ...to, x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share, elevation: Number(from.elevation ?? 0) + (Number(to.elevation ?? 0) - Number(from.elevation ?? 0)) * share });
    }
    return positions;
}

/** Every position of a Foundry movement (moveToken's second argument): origin, then the waypoints passed; a teleport has only its ends. */
export function movePath(movement, size) {
    const points = [movement?.origin, ...(movement?.passed?.waypoints ?? [])].filter(Boolean);
    const positions = points.slice(0, 1).map(point => ({ ...point }));
    for (let i = 1; i < points.length; i++) {
        if (TELEPORTS.has(points[i].action)) positions.push({ ...points[i] });
        else positions.push(...straightPath(points[i - 1], points[i], size).slice(1));
    }
    return positions;
}

/** moveToken's arguments as the changes and options the token handlers read; null when nothing was passed. */
export function readMove(token, movement, operation, moduleId) {
    const path = movePath(movement, token.parent?.grid?.size ?? 100);
    if (path.length < 2) return null;
    const [from, to] = [path[0], path.at(-1)];
    const changes = { x: to.x, y: to.y, elevation: to.elevation ?? token.elevation ?? 0, ...("level" in to ? { level: to.level } : {}), ...(to.action ? { movementAction: to.action } : {}) };
    const own = { ...(movement.updateOptions?.[moduleId] ?? {}), ...(operation?.[moduleId] ?? {}) };
    return { path, changes, options: { [moduleId]: { ...own, from, undone: movement.method === "undo" } } };
}
