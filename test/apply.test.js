// Prüft das Übernehmen einer Tour an einfachen Objekten.
const test = require("node:test");
const assert = require("node:assert");
const { firstStep, applyStep, undoStep } = require("../growth-planner.user.js");

const GOODS = ["clans", "supplies", "duranium", "tritanium", "molybdenum", "megacredits"];
const goods = (over) => ({ ...Object.fromEntries(GOODS.map((g) => [g, 0])), ...over });
const A = { id: 1, x: 0, y: 0 };
const B = { id: 2, x: 80, y: 0 };
const stop = (place, distance, load) => ({ place, leg: { distance }, goods: goods(load) });
const state = (tour, over) => ({
    ship: { id: 7, warp: 9 }, heading: null,
    tours: [{ begin: 0, from: { place: A }, pickup: A, approach: { distance: 0 }, loaded: goods({ clans: 90 }), unloaded: null,
        refuel: { list: [{ place: A, amount: 20 }] }, stops: [stop(B, 80, { clans: 90 })], ...tour }], ...over,
});
const ship = () => ({ id: 7, ownerid: 4, x: 0, y: 0, targetx: 0, targety: 0, warp: 0, waypoints: [], mission: 0, mission1target: 0, mission2target: 0, changed: 0, neutronium: 5, ...goods() });
const planet = (over) => ({ id: 1, ownerid: 4, x: 0, y: 0, changed: 0, neutronium: 100, ...goods({ clans: 1000, megacredits: 500 }), ...over });
const limits = { room: 200, tank: 250 };

test("Schritt: laden, tanken, losfliegen", () => {
    const step = firstStep(state());
    assert.equal(step.moves.clans, 90);
    assert.equal(step.moves.neutronium, 20);
    assert.deepEqual(step.target, B);
});

test("Schritt: nur Anflug, geladen wird erst dort", () => {
    const step = firstStep(state({ pickup: B, approach: { distance: 80 }, refuel: { list: [{ place: A, amount: 3 }, { place: B, amount: 9 }] } }));
    assert.equal(step.moves.clans, 0);
    assert.equal(step.moves.neutronium, 3);
    assert.equal(step.target.id, 2);
});

test("Schritt: am Ort abladen, dann weiter", () => {
    const step = firstStep(state({ pickup: null, loaded: goods(), stops: [stop(A, 0, { supplies: 30 }), stop(B, 80, { clans: 5 })] }));
    assert.equal(step.moves.supplies, -30);
    assert.equal(step.moves.clans, 0);
    assert.equal(step.target.id, 2);
});

test("kein Schritt für fliegende Schiffe und spätere Touren", () => {
    assert.equal(firstStep(state({}, { heading: {} })), null);
    assert.equal(firstStep(state({ begin: 2 })), null);
});

test("Übernehmen und Rückgängig ergeben den Ausgangszustand", () => {
    const s = ship();
    const p = planet();
    const record = applyStep(s, p, firstStep(state()), limits);
    assert.deepEqual([s.clans, s.neutronium, s.targetx, s.warp, s.changed], [90, 25, 80, 9, 1]);
    assert.deepEqual([p.clans, p.neutronium, p.changed], [910, 80, 1]);
    undoStep(record);
    assert.deepEqual({ ...s, changed: 0 }, ship());
    assert.deepEqual({ ...p, changed: 0 }, planet());
});

test("bei jedem Problem bleibt alles unverändert", () => {
    const step = firstStep(state());
    const cases = [
        [ship(), planet({ clans: 50 }), limits, /zu wenig Clans/],
        [ship(), planet({ neutronium: 3 }), limits, /zu wenig Neutronium/],
        [ship(), planet(), { room: 50, tank: 250 }, /Laderaum/],
        [ship(), planet(), { room: 200, tank: 20 }, /Tank/],
        [ship(), planet({ ownerid: 9 }), limits, /eigenen Planeten/],
        [ship(), planet({ x: 3 }), limits, /eigenen Planeten/],
        [ship(), null, limits, /eigenen Planeten/],
    ];
    for (const [s, p, l, message] of cases) {
        const before = JSON.stringify([s, p]);
        assert.throws(() => applyStep(s, p, step, l), message);
        assert.equal(JSON.stringify([s, p]), before);
    }
});

test("Rückgängig nur, solange das Schiff unverändert ist", () => {
    const s = ship();
    const record = applyStep(s, planet(), firstStep(state()), limits);
    s.warp = 5;
    assert.throws(() => undoStep(record), /inzwischen geändert/);
});

test("im Schlepp: Fracht an den Frachter, Treibstoff und Kurs an den Schlepper", () => {
    const s = { ...ship(), warp: 9, targetx: 50 };
    const tug = { ...ship(), id: 46 };
    const p = planet();
    const before = JSON.stringify([s, tug, p]);
    const step = firstStep(state({}, { ship: { id: 7, warp: 9, tug: { id: 46 } } }));
    assert.equal(step.tug, 46);
    const record = applyStep(s, p, step, limits, tug);
    assert.deepEqual([s.clans, s.neutronium, s.warp, s.targetx], [90, 5, 0, 0]);
    assert.deepEqual([tug.clans, tug.neutronium, tug.warp, tug.targetx], [0, 25, 9, 80]);
    undoStep(record);
    s.changed = tug.changed = p.changed = 0;
    assert.equal(JSON.stringify([s, tug, p]), before);
    assert.throws(() => applyStep(s, p, step, limits, { ...tug, x: 9 }), /selben Ort/);
});

test("Zwischenhalte werden zu Wegpunkten, das Ziel kommt zuletzt", () => {
    const s = ship();
    const step = { ...firstStep(state()), via: [{ x: 30, y: 5 }, { x: 60, y: 5 }] };
    const record = applyStep(s, planet(), step, limits);
    assert.deepEqual([s.targetx, s.targety, s.waypoints], [30, 5, [{ x: 60, y: 5 }, { x: 80, y: 0 }]]);
    undoStep(record);
    assert.deepEqual(s.waypoints, []);
});

test("vorgeschlagener Schlepper: Auftrag setzen und zurücknehmen", () => {
    const s = ship();
    const tug = { ...ship(), id: 46, mission: 8 };
    const step = { ...firstStep(state({}, { ship: { id: 7, warp: 9, tug: { id: 46 } }, pairing: {} })) };
    assert.equal(step.tow, true);
    const record = applyStep(s, planet(), step, limits, tug);
    assert.deepEqual([tug.mission, tug.mission1target, s.mission], [6, 7, 0]);
    undoStep(record);
    assert.deepEqual([tug.mission, tug.mission1target], [8, 0]);
});
