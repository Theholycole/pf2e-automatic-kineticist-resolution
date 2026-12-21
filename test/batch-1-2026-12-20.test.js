// Suite review 12-20, Kineticist batch 1: scene data, one Apply, hidden creatures, needed rolls, the right creatures, Ocean's Balm's recipient.
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const fixtures = existsSync(new URL("../.cache/kineticist-items.json", import.meta.url));
const out = fixtures ? JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL("./support/batch-1-run.mjs", import.meta.url))], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n").at(-1)) : null;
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

t("Astra's hold on 480d4f1: secrecy read at each step, a lost ledger stops everything, a landed-then-thrown change isn't replayed, a swapped token isn't hit", () => {
    assert.deepEqual(out["hold:hide"], { first: "applied", second: "refused", hp: [40, 40], publicName: false, damageWhispers: [2, 0], gmNote: false });
    assert.deepEqual(out["hold:lost"], { first: "stopped", second: "stopped", hp: [50, 50], publicName: false, damageWhispers: [], gmNote: true });
    // (Damage that lands then throws: its size can't be read back — resistances —, so the GM settles it; never replayed on its own.)
    assert.deepEqual(out["hold:lateThrow"], { first: "reconcile", second: "reconcile", hp: [40, 40], publicName: null, damageWhispers: [0, 0], gmNote: false });
    assert.deepEqual(out["hold:swap"], { first: "partial", second: "incomplete", hp: [50, 40], publicName: null, damageWhispers: [0], gmNote: false });
    assert.deepEqual(out["hold:unknown"], { first: "reconcile", second: "reconcile", steps: ["tracker"], third: "applied", status: "applied" });
});

t("Astra's hold: Ocean's Balm's single target; failed healing holds its Effect and immunity until it lands; one claim per Region; creations made once each", () => {
    assert.deepEqual(out["hold:pair"], { first: "applied", second: "refused", hp: [56, 50], immunities: 1, excluded: [false, true] });
    assert.deepEqual(out["hold:failed"], { first: "partial", second: "applied", hp: [56, 50], immunities: 1, excluded: [false] });
    assert.deepEqual(out["hold:race"], { results: ["updated", "refused"], bound: ["Scene.scene.Region.simultaneous", null] });
    assert.deepEqual(out["hold:creations"], { first: "partial", mid: { placed: false, made: 1, log: false }, second: "applied", made: 2, placed: true });
});

t("Astra's recheck on e36a3dc: area and occupants in one write; creations found by their mark, only on the card's scene; healing settled on its own evidence", () => {
    assert.deepEqual(out["recheck:region"], { first: "failed", mid: { bound: null, rows: 0 }, second: "updated", bound: "Scene.scene.Region.veto-r", rows: 1 });
    assert.deepEqual(out["recheck:late"], { first: "applied", second: "refused", onCardScene: 1, elsewhere: 0, placed: true });
    assert.deepEqual(out["recheck:gone"], { first: "partial", second: "applied", onCardScene: 1, elsewhere: 0, placed: true });
    assert.deepEqual(out["recheck:record"], { first: "failed", second: "placed", onCardScene: 1, elsewhere: 0, placed: true });
    assert.deepEqual(out["recheck:injury"], { first: "reconcile", mid: { hp: 49, effects: 0 }, second: "applied", hp: 55, immunities: 1 });
});

t("Astra's second recheck: a hidden row from a write that half-landed counts for nothing; staging locks once making creations begins", () => {
    assert.deepEqual(out["recheck2:alternative"], { first: "failed", afterFail: ["alternative HiddenA"], second: "updated", counted: ["alternative HiddenA"], public: ["alternative Other"] });
    assert.deepEqual(out["recheck2:same"], { first: "failed", afterFail: ["same HiddenA"], second: "updated", counted: ["same HiddenA", "same Inside"], public: [] });
    assert.deepEqual(out["recheck2:restage"], { first: "failed", restage: "locked", second: "placed", made: 1, staged: 0, real: 0 });
});

t("a card from before listed ids: its ledger's rows are listed first, so a half-landed hidden row still counts for nothing", () => {
    assert.deepEqual(out["legacy:1"], { first: "failed", second: "updated", counted: ["legacy1 HiddenA"] });
    assert.deepEqual(out["legacy:2"], { first: "failed", second: "updated", counted: ["legacy2 HiddenA"] });
});

t("UI sweep 12-21: a partly applied card excludes only a row nothing reached; Apply then finishes", () => {
    assert.deepEqual(out["ui:partialExclude"], { first: "partial", touched: "locked", fresh: "updated", second: "applied", hp: [40, 50], excluded: [false, true] });
});
