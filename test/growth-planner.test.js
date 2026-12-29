// Prüft die Planungsrechnung ohne Browser: node --test test/
// Die Spielformeln sind hier vereinfachte Attrappen, nicht die des Clients.
const test = require("node:test");
const assert = require("node:assert");
const { createPlanner, DEFAULT_SETTINGS } = require("../growth-planner.user.js");

function api(over = {}) {
    const a = {
        copy: (p) => ({ ...p }),
        colonistTaxChange: (p) => Math.trunc((1000 - 80 * p.colonisttaxrate) / 100),
        nativeTaxChange: (p) => Math.trunc((800 - 85 * p.nativetaxrate) / 100),
        colonistTax: (p) => Math.round((p.colonisttaxrate * p.clans) / 1000),
        nativeTax: (p) => Math.min(p.clans, Math.round((p.nativetaxrate * p.nativeclans) / 1000)),
        totalTax: (p) => a.colonistTax(p) + (p.nativeclans > 0 ? a.nativeTax(p) : 0),
        nextTurn: (p) => {
            const n = { ...p, nativehappypoints: p.nativehappypoints + a.nativeTaxChange(p) };
            const over = p.clans - a.maxClans(p);
            n.clans += over > 0 ? -Math.ceil(over / 10) : Math.min(-over, Math.round((p.clans / 20) * (5 / (p.colonisttaxrate + 5))));
            return n;
        },
        maxBuilding: (clans, base) => (clans <= base ? clans : Math.floor(base + Math.sqrt(clans - base))),
        miningRate: (p, density, mines) => Math.round((density / 100) * mines),
        suppliesOutput: (p) => p.factories,
        bovinoidOutput: () => 0,
        maxClans: () => 10000,
        isAmorphous: () => false,
        hasStarbase: () => false,
        starbaseCosts: () => ({ dur: 120, trit: 402, moly: 340, mc: 900 }),
        usesSupplies: () => true,
        ...over,
    };
    return a;
}

function planet(over = {}) {
    const p = {
        id: 1, name: "Test", clans: 100, mines: 0, factories: 0, supplies: 0, megacredits: 0,
        colonisttaxrate: 0, colonisthappypoints: 100, nativeclans: 0, nativetaxrate: 0, nativehappypoints: 0, nativetaxvalue: 0,
    };
    for (const m of ["neutronium", "duranium", "tritanium", "molybdenum"]) Object.assign(p, { [m]: 0, ["ground" + m]: 0, ["density" + m]: 0 });
    return { ...p, ...over };
}

const planner = (over, settings) => createPlanner(api(over), { ...DEFAULT_SETTINGS, ...settings });

test("baut nur, was bezahlbar ist, und verkauft dafür Supplies", () => {
    const { build, stock } = planner().buildPlan(planet({ supplies: 40 }));
    assert.equal(build.factories, 10); // 10 Supplies + 30 verkaufte
    assert.deepEqual([stock.supplies, stock.megacredits], [0, 0]);
});

test("Spiel ohne Supplies: alles in MC", () => {
    const { build, stock } = planner({ usesSupplies: () => false }).buildPlan(planet({ megacredits: 43 }));
    assert.equal(build.factories, 10);
    assert.equal(stock.megacredits, 3);
});

test("keine Minen, wo nichts im Boden liegt; wenige bei kleinen Vorkommen", () => {
    const p = planner();
    assert.equal(p.usefulMines(planet(), 200), 0);
    const few = p.usefulMines(planet({ groundduranium: 100, densityduranium: 100 }), 200);
    assert.ok(few > 0 && few <= 5, String(few));
});

test("Mineralien-Ziel baut Minen vor Fabriken", () => {
    const p = planet({ clans: 200, supplies: 20, megacredits: 80, groundduranium: 9000, densityduranium: 100 });
    assert.equal(planner({}, { goal: "minerals" }).buildPlan(p).build.mines, 20);
    assert.equal(planner().buildPlan(p).build.mines, 0);
});

test("wer Clans braucht, behält Supplies und braucht auch Baumaterial", () => {
    const row = planner().analyse(planet({ clans: 1, factories: 1, supplies: 50 }));
    assert.ok(row.need.clans >= 90);
    assert.equal(row.surplus.supplies, 0);
    assert.ok(row.need.megacredits > 0);
    assert.ok(row.gain > 0);
});

test("Eingeborenensteuer bestimmt die Ziel-Clans", () => {
    const row = planner().analyse(planet({ clans: 100, factories: 100, nativeclans: 50000, nativehappypoints: 100, nativetaxvalue: 100 }));
    assert.equal(row.target.reason, "Eingeborenensteuer");
    assert.ok(row.need.clans > 0);
});

test("keine Steuern unter der Zufriedenheitsgrenze", () => {
    const row = planner().analyse(planet({ clans: 5000, factories: 170, colonisthappypoints: 50 }));
    assert.equal(row.tax.colonist, 0);
    assert.ok(row.brakes.some((b) => b.kind === "happy"));
});

test("Steuervorschlag fällt nie unter die Grenze", () => {
    const a = api();
    const p = planet({ clans: 9000, factories: 194 });
    const row = createPlanner(a, { ...DEFAULT_SETTINGS, goal: "mc" }).analyse(p);
    assert.ok(row.tax.colonist > 0);
    assert.ok(100 + a.colonistTaxChange({ ...p, colonisttaxrate: row.tax.colonist }) >= 70);
});

test("Überbevölkerung: Überschuss statt Bedarf an Clans", () => {
    const row = planner({ maxClans: () => 60 }).analyse(planet({ clans: 400, factories: 60 }));
    assert.equal(row.need.clans, 0);
    assert.equal(row.surplus.clans, 340);
    assert.equal(row.brakes[0].kind, "climate");
});

test("ändert die Spieldaten nicht; Fehler bei einem Planeten stoppt die anderen nicht", () => {
    const good = planet({ supplies: 500, megacredits: 500 });
    const before = JSON.stringify(good);
    const bad = planet({ id: 2 });
    const result = planner({ hasStarbase: (p) => { if (p.id === 2) throw new Error("x"); return false; } }).analyseAll([bad, good]);
    assert.equal(JSON.stringify(good), before);
    assert.equal(result.rows.length, 1);
    assert.equal(result.failed.length, 1);
});
