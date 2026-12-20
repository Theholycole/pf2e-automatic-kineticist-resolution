// Suite review 12-20, Kineticist batch 1: scene data, one Apply, hidden creatures, needed rolls, the right creatures, Ocean's Balm's recipient.
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

const fixtures = existsSync(new URL("../.cache/kineticist-items.json", import.meta.url));
const out = fixtures ? JSON.parse(execFileSync(process.execPath, [new URL("./support/batch-1-run.mjs", import.meta.url).pathname], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n").at(-1)) : null;
const t = (name, fn) => test(name, { skip: !fixtures && "run node tools/export-fixtures.mjs first" }, fn);

t("the card's creatures are checked before anything: a deleted token, a changed actor, a linked actor twice, the printed limit", () => {
    assert.deepEqual(out.normal.hp, [40, 50]);
    assert.deepEqual(out.deleted, { hp: [50, 50], status: "open", results: ["incomplete"], missing: ["its token is gone"], excluded: [false] });
    assert.deepEqual(out.changed, { hp: [50, 50], status: "open", results: ["incomplete"], missing: ["its token's creature changed"], excluded: [false] });
    assert.deepEqual(out["same actor"], { hp: [40, 50], status: "applied", results: ["applied"], missing: [], excluded: [false, true] });
    assert.deepEqual(out.max, { hp: [40, 40], status: "applied", results: ["applied"], missing: [], excluded: [false, false, false, true] });
});

t("needed rolls: no save or no damage roll applies nothing and names what's missing", () => {
    assert.deepEqual(out.unrolled, { hp: [50, 50], status: "open", results: ["incomplete"], missing: ["no save yet"], excluded: [false] });
    assert.deepEqual(out["missing damage"], { hp: [50, 50], status: "open", results: ["incomplete"], missing: ["roll the damage first"], excluded: [false] });
});

t("one Apply: two presses, two saves at once, a write that doesn't land, a record lost, one actor of two failing", () => {
    assert.deepEqual(out.overlap.hp, [40, 50]);
    assert.deepEqual(out.overlap.results, ["applied", "refused"]);
    assert.deepEqual(out["two saves"], ["failure", "failure"]);
    assert.deepEqual(out.vetoReserve, { hp: 40, first: "stopped", second: "applied", third: null, status: "applied" });
    assert.deepEqual(out.vetoRecordDone, { hp: 40, first: "stopped", second: "reconcile", third: "applied", status: "applied" });
    assert.deepEqual(out.vetoRecordAgain, { hp: 30, first: "stopped", second: "reconcile", third: "applied", status: "applied" });
    assert.deepEqual(out.lastWord, { first: "stopped", second: "applied", hp: 40, status: "applied" });
    assert.deepEqual(out.partial, { first: "partial", mid: { hp: [40, 50], status: "partial", failures: 1, applied: [true, false] }, second: "applied", hp: [40, 40], status: "applied" });
});

t("a hidden creature: its row, its damage message and what was applied to it reach the GMs only; hidden between rolls moves it", () => {
    assert.deepEqual(out.privacy, { publicHasName: false, ledgerWhisper: ["gm", "gm2"], playerSees: false, gmSees: true, hp: [40, 40], damageWhispers: [null, ["gm", "gm2"]], publicLog: false, ledgerLog: true, afterApplyPublic: false });
    assert.deepEqual(out.hiddenLater, { publicRows: 0, ledgerRows: 1, publicHasName: false });
});

t("roles checked on the GM's side: a stranger, the kineticist's owner, a target's owner", () => {
    assert.deepEqual(out.roles, { strangerMode: "refused", ownerMode: "updated", ownerGmQuestion: "refused", targetOwnSave: "updated", targetOthersSave: "refused", ownerExclude: "refused", playerApply: "refused", strangerAddTargets: "refused", strangerCancel: "refused", observerButtons: 0, rerollRefused: "refused" });
});

t("Ocean's Balm heals the creature chosen, the kineticist only when chosen, never by default", () => {
    assert.deepEqual(out["balm:normal"], { status: "applied", caster: 50, patient: 56 });
    assert.deepEqual(out["balm:immune"], { status: "applied", caster: 50, patient: 50 });
    assert.deepEqual(out["balm:excluded"], { status: "incomplete", caster: 50, patient: 50 });
    assert.deepEqual(out["balm:empty"], { status: "incomplete", caster: 50, patient: 50 });
    assert.deepEqual(out["balm:immune before"], { status: "incomplete", caster: 50, patient: 50 });
    assert.deepEqual(out["balm:self"], { status: "applied", caster: 56, patient: 50 });
});

t("the placed area is the user's own for this card; cleanup deletes only Regions the impulse made or was bound to", () => {
    assert.deepEqual(out.regions, { tried: { borrowed: "refused", old: "refused", away: "refused", theirs: "refused", unknown: "refused", fresh: "updated", alreadyUsed: "refused" }, bound: "Scene.scene.Region.fresh", deleted: ["bound", "made"] });
});

t("creations are staged by the owner and made once by the GM's Apply on the card's scene; Cancel makes nothing", () => {
    assert.deepEqual(out.creations, { wrongScene: "refused", staged: "staged", beforeApply: 0, applied: "applied", onCardScene: 1, onViewedScene: 0, placed: true, afterCancel: "refused" });
});
