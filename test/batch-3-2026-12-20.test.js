// Suite review 12-20, Kineticist batch 3: movement without steps, the selected mode's save, the seasons, two options in order, Extract Element,
// Pacifying Infusion.
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const fixtures = existsSync(new URL("../.cache/kineticist-items.json", import.meta.url));
const out = fixtures ? JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL("./support/batch-3-run.mjs", import.meta.url))], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n").at(-1)) : null;
const t = (name, fn) => test(name, { skip: !fixtures && "run node tools/export-fixtures.mjs first" }, fn);

t("Swim Through Earth renders at every level 8–20 for the GM and the owner (burrow now); a printed step list still renders", () => {
    for (let level = 8; level <= 20; level++) assert.equal(out.movement.swim[level], true, `level ${level}`);
    assert.equal(out.movement.steppedRenders, true);
});

t("Turn the Wheel of Seasons: a season is needed; its save on the card; a changed season clears the rolls; Spring's temporary HP for allies only", () => {
    assert.deepEqual(out["wheel:card"], { noSeason: ["choose the starting season"], summerButtons: 2, staleCleared: true, springButtons: 0, spring: "applied", temp: [20, 0],
        log: ["Spring: only allies gain the temporary Hit Points (not Foe 28).", "Spring: any dying ally rolls a recovery check, and can't get worse than a success.", "Spring (season 1 of 4)."] });
});

t("the seasons follow one another for four rounds, each its own card and rolls; one next card per card; no fifth; one duration", () => {
    assert.deepEqual(out["wheel:seasons"], { seasons: ["Spring", "Summer:2", "Autumn:3", "Winter:4"],
        statuses: ["opened", "again:refused", "Summer:applied", "opened", "again:refused", "Autumn:applied", "opened", "again:refused", "Winter:applied", "refused"], trackers: [true, false, false, false], offers: [0, 0, 0, 0] });
});

t("Usurp the Lunar Reins: four options; two different ones in the printed order; a third refused; Slow's save; the other's own line", () => {
    const lunar = out.lunar;
    assert.deepEqual(lunar.labels, ["Flood", "Control", "Modulate", "Slow"]);
    assert.ok(lunar.one.includes("choose 2 different options (they take place in the printed order)"));
    assert.deepEqual([lunar.order, lunar.mode, lunar.buttons, lunar.third, lunar.status, lunar.slowed], [["Flood", "Slow"], "Slow", 1, ["Flood", "Slow"], "applied", ["Usurp the Lunar Reins: Slowed 2"]]);
    assert.equal(lunar.notes.length, 1);
    assert.match(lunar.notes[0], /^Flood: You create a pool/);
});

t("Extract Element: only this kineticist's live matter changes the damage — resistance ignored, immunity a resistance of its level, weaknesses kept, the GM told", () => {
    assert.deepEqual(out["extract:resisted"], { total: 13, skipIWR: true, notes: ["Extract Element — Extract resisted: resistance fire 5 to fire ignored; weakness fire 3 applies (the highest). 13 damage."] });
    assert.deepEqual(out["extract:immune"], { total: 8, skipIWR: true, notes: ["Extract Element — Extract immune: immunity to fire becomes resistance 12 (20 → 8). 8 damage."] });
    assert.deepEqual(out["extract:other kineticist"], { total: 10, skipIWR: false, notes: [] });
    assert.deepEqual(out["extract:none"], { total: 10, skipIWR: false, notes: [] });
});

t("Extract Element: an expired Effect changes nothing; with no resistance or immunity to adjust PF2e handles it (area weakness included); mixed resistance + area weakness; a weakness's exceptions kept", () => {
    assert.deepEqual(out["extract:expired"], { total: 10, skipIWR: false, notes: [] });
    assert.deepEqual(out["extract:area weakness only"], { total: 10, skipIWR: false, notes: [] });
    assert.deepEqual(out["extract:area resisted+weak"], { total: 15, skipIWR: true });
    assert.deepEqual(out["extract:weakness exception"], { total: 10, skipIWR: true });
    // (Cole, 2026-12-20: only the highest weakness, once for the roll — wood 5 over bludgeoning 3, whatever the instances or their order.)
    assert.deepEqual(out["extract:wood once"], [15, 25, 25]);
    // (And with no resistance or immunity: PF2e would stack them (18, 28, 28), so the module adjusts — 15, 25, 25 in either order.)
    assert.deepEqual(out["extract:wood once, no resistance"], [15, 25, 25]);
    // (Controls: not extracted — PF2e's own handling, untouched; one weakness and nothing to adjust — PF2e's too.)
    assert.deepEqual(out["extract:not extracted"], [{ total: 10, skipIWR: false }, { total: 20, skipIWR: false }]);
    assert.deepEqual(out["extract:one weakness, no resistance"], { total: 10, skipIWR: false, notes: [] });
});

t("Pacifying Infusion: two impulses opened together — one is nonlethal; other infusions kept; a refused removal grants nothing and leaves it for exactly one later impulse", () => {
    assert.deepEqual(out["pacifying:race"], { parallel: [true, false], kept: { twoElement: ["fire", "water"] }, vetoed: false, stillArmed: true, afterVeto: [true, false] });
});

t("a later season's card: its season can't be changed by the owner or the GM, and its rolls stay", () => {
    assert.deepEqual(out["wheel:fixed"], { mode: "refused", modes: "refused", season: "Summer", kept: "success" });
});

t("Pacifying Infusion: the next impulse is nonlethal and offers leaving Safe Elements creatures out of its area; the one after is ordinary", () => {
    assert.deepEqual(out.pacifying, { offered: { safe: ["Actor.Safe Friend"] }, consumed: null, button: true, excluded: "updated", count: 1, rows: [["Pacified", false], ["Safe Friend", true]],
        first: [["Pacified", true]], note: true, second: [["Pacified", false]], secondPacifying: false });
});
