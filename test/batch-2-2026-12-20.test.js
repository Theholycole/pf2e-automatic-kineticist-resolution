// Suite review 12-20, Kineticist batch 2: the spell at dispatch, one impulse junction per round, aura entry, stance triggers, overflow's reach.
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const fixtures = existsSync(new URL("../.cache/kineticist-items.json", import.meta.url));
const out = fixtures ? JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL("./support/batch-2-run.mjs", import.meta.url))], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n").at(-1)) : null;
const t = (name, fn) => test(name, { skip: !fixtures && "run node tools/export-fixtures.mjs first" }, fn);

t("the spell: refused at dispatch when cancelled, lost or resolved; its outcome typed, a backed-out cast tried again", () => {
    assert.deepEqual(out["spell:cancelled card"], { statuses: ["refused"], calls: 0, outcome: null, resolved: false, button: false });
    assert.deepEqual(out["spell:api cancel then apply"], { statuses: ["cancelled", "applied", "refused"], calls: 2, outcome: "applied", resolved: true, button: false });
    assert.deepEqual(out["spell:disrupted"], { statuses: ["refused"], calls: 0, outcome: null, resolved: false, button: false });
    assert.deepEqual(out["spell:countered"], { statuses: ["refused"], calls: 0, outcome: null, resolved: false, button: false });
    assert.deepEqual(out["spell:failed then apply"], { statuses: ["failed", "applied"], calls: 2, outcome: "applied", resolved: true, button: false });
    assert.deepEqual(out["spell:manual"], { statuses: ["manual", "manual"], calls: 0, outcome: "manual", resolved: false, button: true });
});

t("the gate attenuator's day: a cancelled cast leaves it, a cast that went through spends it", () => {
    assert.deepEqual(out["spell:gate attenuator"], { found: true, cancelled: "cancelled", dayAfterCancel: null, applied: "applied", dayAfterApplied: 0 });
});

t("one impulse junction per round across cards, reserved at settlement; composite, declined, cancelled, next round", () => {
    assert.deepEqual(out["junction:two cards"], { offered: [1, 1], statuses: ["applied", "applied"], earthEffects: 1, secondLog: ["Impulse junction not gained: another impulse already gained this round's impulse junction."] });
    assert.deepEqual(out["junction:composite"], { offers: ["earth", "wood"], first: "incomplete", missing: ["choose one impulse junction (only one per round)"], second: "applied", grant: true });
    assert.deepEqual(out["junction:decline cancel next round"], { declined: null, cancelled: null, firstRound: true, nextRoundOffers: 1, nextRoundEffects: 2, grantRound: "c1:2" });
});

t("aura entry: footprints before and after, the holder where it is now, elevation, the event's own scene", () => {
    assert.deepEqual(out["aura:geometry"], { entry: 1, insideOnly: 0, leave: 0, reentryAfterHolderMoved: 1, upstairs: 0, downToFloor: 1, otherScene: 0, otherSceneTurn: 0, ownSceneTurnInside: 1 });
});

t("Winter Sleet: entry and moves inside prompt, a Crawl and the kineticist don't; Reflex or Acrobatics at DC − 2", () => {
    assert.deepEqual(out["aura:winter sleet"], { entry: 1, inside: 1, crawl: 0, self: 0, outside: 0, buttons: ["Reflex", "Acrobatics"], rolled: [["acrobatics", 29]], prone: true });
});

t("Drifting Pollen: occupants at activation; no new save while affected; again after recovery", () => {
    assert.deepEqual(out["aura:drifting pollen"], { atActivation: ["Pollen Near"], tagged: ["sickened"], whileAffected: 0, afterRecovery: 1 });
});

t("the aura's end takes impulse stances only, never another class's stance; a cancelled card ends nothing", () => {
    assert.deepEqual(out["overflow:dependents"], { voluntary: ["nimbus", "sleet"], overflowPending: true, afterCancel: ["Unused Kin-aura", "nimbus", "sleet", "mountain"], applied: "applied", overflow: ["nimbus", "sleet"], left: ["mountain"] });
});
