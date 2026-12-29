// Prüft die Tourenplanung ohne Browser. Flug und Verbrauch sind vereinfacht.
const test = require("node:test");
const assert = require("node:assert");
const { createTransport, firstStep, tugStep, DEFAULT_SETTINGS } = require("../growth-planner.user.js");

const GOODS = ["clans", "supplies", "duranium", "tritanium", "molybdenum", "megacredits"];
const CARGO = GOODS.slice(0, 5);
const none = () => Object.fromEntries(GOODS.map((g) => [g, 0]));
const mass = (goods) => CARGO.reduce((n, g) => n + goods[g], 0);

const travel = (over = {}) => ({
    distance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y),
    wellRadius: () => 2,
    captureRadius: () => 3,
    fuelUse: (ship, goods, fuel, distance) => Math.floor(((100 + mass(goods) + fuel) * distance) / 1500),
    danger: () => null,
    ...over,
});

function place(id, x, y, { need = {}, surplus = {}, gain = 0, growth = 0, hasBase = false, neutronium = 500, clans = 100, isNextBase } = {}) {
    return {
        planet: { id, name: "P" + id, x, y, neutronium, clans, duranium: 0, tritanium: 0, molybdenum: 0 },
        need: { clans: 0, supplies: 0, megacredits: 0, ...need }, surplus, gain, growth, hasBase, isNextBase, target: { capacity: 50000 },
    };
}

const ship = (id, x, y, over = {}) => ({
    id, name: "F" + id, x, y, warp: 9, speed: 81, currentSpeed: 81, route: [], fuel: 50, tank: 250, room: 200, hold: none(), skip: false, ...over,
});

const plan = (rows, ships, over, settings) => createTransport(travel(over), { ...DEFAULT_SETTINGS, ...settings }).plan(rows, ships);

test("bringt Überschuss dorthin, wo er fehlt", () => {
    const { states, uncovered } = plan(
        [place(1, 0, 0, { surplus: { clans: 500 }, clans: 9000 }), place(2, 80, 0, { need: { clans: 90 }, gain: 100 })], [ship(1, 0, 0)]);
    const tour = states[0].tours[0];
    assert.equal(tour.pickup.id, 1);
    assert.equal(tour.stops[0].place.id, 2);
    assert.equal(tour.stops[0].goods.clans, 90);
    assert.equal(tour.stops[0].turn, 1);
    assert.deepEqual(uncovered, {});
});

test("lädt Clans vor Supplies, MC brauchen keinen Laderaum", () => {
    const { states } = plan([
        place(1, 0, 0, { surplus: { clans: 500, supplies: 500, megacredits: 900 } }),
        place(2, 80, 0, { need: { clans: 150, supplies: 150, megacredits: 700 }, gain: 200 }),
    ], [ship(1, 0, 0)]);
    const { clans, supplies, megacredits } = states[0].tours[0].stops[0].goods;
    assert.deepEqual([clans, supplies, megacredits], [150, 50, 700]);
});

test("mehrere Halte auf einer Tour", () => {
    const { states } = plan([
        place(1, 0, 0, { surplus: { clans: 900 } }),
        place(2, 80, 0, { need: { clans: 90 }, gain: 100 }), place(3, 160, 0, { need: { clans: 90 }, gain: 100 }),
    ], [ship(1, 0, 0)]);
    assert.deepEqual(states[0].tours[0].stops.map((s) => s.place.id), [2, 3]);
});

test("Material ohne Clans bringt nichts und wird nicht geliefert", () => {
    const { states } = plan([
        place(1, 0, 0, { surplus: { supplies: 500 } }), place(2, 80, 0, { need: { clans: 100, supplies: 100 }, gain: 100 }),
    ], [ship(1, 0, 0)]);
    assert.equal(states[0].tours.length, 0);
    assert.match(states[0].reason, /Lohnendes/);
});

test("Lieferung, die schon unterwegs ist, wird nicht doppelt geplant", () => {
    const { states, incoming } = plan([
        place(1, 0, 0, { surplus: { clans: 900 } }), place(2, 80, 0, { need: { clans: 90 }, gain: 100 }),
    ], [ship(1, 40, 0, { route: [{ x: 77, y: 0 }], hold: { ...none(), clans: 90 }, room: 110 }), ship(2, 0, 0)]);
    assert.deepEqual(incoming.map((d) => [d.ship, d.goods.clans, d.planned]), [[1, 90, false]]);
    assert.equal(states[1].tours.length, 0);
});

test("kein Treibstoff, keine Tour; Treibstoff am Ladeplatz reicht", () => {
    const rows = (neutronium) => [
        place(1, 0, 0, { surplus: { clans: 900 }, neutronium }), place(2, 80, 0, { need: { clans: 90 }, gain: 100, neutronium: 0 })];
    const dry = plan(rows(0), [ship(1, 0, 0, { fuel: 0 })]).states[0];
    assert.equal(dry.tours.length, 0);
    assert.match(dry.reason, /Treibstoff/);
    const tour = plan(rows(200), [ship(1, 0, 0, { fuel: 0 })]).states[0].tours[0];
    assert.ok(tour.refuel.list[0].amount > 0);
});

test("tödliche Strecken werden gemieden, Minenfelder gemeldet", () => {
    const rows = [place(1, 0, 0, { surplus: { clans: 900 } }), place(2, 80, 0, { need: { clans: 90 }, gain: 100 })];
    assert.equal(plan(rows, [ship(1, 0, 0)], { danger: () => "deadly" }).states[0].tours.length, 0);
    assert.equal(plan(rows, [ship(1, 0, 0)], { danger: () => "mines" }).states[0].tours[0].mines, true);
});

test("bringt Mineralien zur Sternenbasis; ausgelassene und fremd fliegende Schiffe bleiben frei", () => {
    const rows = [place(1, 0, 0, { hasBase: true }), place(2, 80, 0, { surplus: { duranium: 150 } })];
    const { states } = plan(rows, [ship(1, 80, 0, { skip: true }), ship(2, 80, 0, { route: [{ x: 500, y: 500 }] }), ship(3, 80, 0)]);
    assert.deepEqual(states.map((s) => s.tours.length), [0, 0, 1]);
    assert.equal(states[2].tours[0].stops[0].goods.duranium, 150);
});

test("überzählige Clans an Bord werden ausgeladen, wenn der Platz gebraucht wird", () => {
    const { states } = plan([place(1, 0, 0, { hasBase: true }), place(2, 80, 0, { surplus: { duranium: 190 } })],
        [ship(1, 80, 0, { hold: { ...none(), clans: 200 }, room: 0 })]);
    const tour = states[0].tours[0];
    assert.equal(tour.unloaded.clans, 200);
    assert.equal(tour.stops[0].goods.duranium, 190);
});

test("nach der Ankunft wird das Abladen vorgeschlagen", () => {
    const rows = [place(1, 0, 0, { surplus: { clans: 500 } }), place(2, 80, 0, { need: { clans: 90 }, gain: 100 })];
    const out = firstStep(plan(rows, [ship(1, 0, 0)]).states[0]);
    assert.deepEqual([out.moves.clans, out.target.id], [90, 2]);
    const arrived = plan(rows, [ship(1, 80, 0, { hold: { ...none(), clans: 90 }, room: 110 })]).states[0];
    const step = firstStep(arrived);
    assert.deepEqual([step.planet, step.moves.clans], [2, -90]);
});

test("Zufallspläne halten Laderaum, Tank und Bestände ein", () => {
    let seed = 7;
    const rnd = (n) => (seed = (seed * 16807) % 2147483647) % n;
    let tours = 0;
    for (let round = 0; round < 60; round++) {
        const rows = Array.from({ length: 12 }, (_, i) => place(i + 1, rnd(400), rnd(400), rnd(2)
            ? { need: { clans: rnd(300), supplies: rnd(200), megacredits: rnd(500) }, gain: rnd(300), neutronium: rnd(200) }
            : { surplus: { clans: rnd(800), supplies: rnd(300), megacredits: rnd(900), tritanium: rnd(200) }, neutronium: rnd(300), hasBase: i === 0 }));
        const ships = Array.from({ length: 5 }, (_, i) => {
            const at = rows[rnd(12)].planet;
            const clans = rnd(3) ? 0 : rnd(200);
            return ship(i + 1, at.x, at.y, { fuel: rnd(100), hold: { ...none(), clans }, room: 200 - clans });
        });
        const { states } = plan(rows, ships);
        const taken = {};
        const fuelTaken = {};
        const got = {};
        for (const s of states) {
            let fuel = s.ship.fuel;
            let aboard = { ...s.ship.hold };
            let pos = s.ship;
            const fly = (to, d) => {
                fuel -= travel().fuelUse(s.ship, aboard, fuel, d);
                assert.ok(fuel >= 0, "Tank leer");
                pos = to;
            };
            for (const tour of s.tours) {
                tours++;
                const tank = (p) => {
                    for (const f of tour.refuel.list) if (f.place === p && !f.done) {
                        f.done = true;
                        fuel += f.amount;
                        fuelTaken[p.id] = (fuelTaken[p.id] || 0) + f.amount;
                    }
                    assert.ok(fuel <= s.ship.tank, "Tank zu voll");
                };
                tank(tour.from.place);
                if (tour.pickup) {
                    if (tour.approach.distance) fly(tour.pickup, tour.approach.distance);
                    tank(tour.pickup);
                    for (const g of GOODS) {
                        aboard[g] += tour.loaded[g] - (tour.unloaded ? tour.unloaded[g] : 0);
                        const key = tour.pickup.id + g;
                        taken[key] = (taken[key] || 0) + tour.loaded[g] - (tour.unloaded ? tour.unloaded[g] : 0);
                    }
                }
                assert.ok(mass(aboard) <= 200, "Laderaum");
                for (const stop of tour.stops) {
                    if (stop.leg.distance) fly(stop.place, stop.leg.distance);
                    for (const g of GOODS) {
                        aboard[g] -= stop.goods[g];
                        assert.ok(aboard[g] >= 0, "mehr abgeladen als an Bord");
                        got[stop.place.id + g] = (got[stop.place.id + g] || 0) + stop.goods[g];
                    }
                }
            }
        }
        for (const row of rows)
            for (const g of GOODS) {
                assert.ok((taken[row.planet.id + g] || 0) <= (row.surplus[g] || 0), "Überschuss doppelt vergeben");
                if (!row.hasBase) assert.ok((got[row.planet.id + g] || 0) <= (row.need[g] || 0), "zu viel geliefert");
            }
        for (const row of rows) assert.ok((fuelTaken[row.planet.id] || 0) <= row.planet.neutronium, "Neutronium");
    }
    assert.ok(tours > 100, String(tours));
});

test("Wege: schnell direkt, sicher über Planeten, ausgewogen wägt ab", () => {
    // 1 -> 2 sind 200 Lj: direkt 3 Züge, davon 2 Zugenden im Raum.
    const rows = [place(1, 0, 0, { surplus: { clans: 500 } }), place(2, 200, 0, { need: { clans: 90 }, gain: 100 })];
    const near = [{ id: 11, x: 70, y: 10, planet: {} }, { id: 12, x: 135, y: 10, planet: {} }];
    const leg = (safety, stopovers) => {
        const tour = plan(rows, [ship(1, 0, 0, { fuel: 200 })], { stopovers: () => stopovers }, { safety }).states[0].tours[0];
        return tour && { ...tour.stops[0].leg, ids: tour.stops[0].leg.via.map((p) => p.id) };
    };
    assert.deepEqual([leg("fast", near).ids, leg("fast", near).open], [[], 2]);
    for (const safety of ["balanced", "safe"]) {
        const way = leg(safety, near);
        assert.deepEqual([way.ids, way.open, way.turns], [[11, 12], 0, 3]);
    }
    // Ohne Zwischenhalte: ausgewogen fliegt trotzdem, sicher nicht.
    assert.equal(leg("balanced", []).open, 2);
    assert.equal(leg("safe", []), undefined);
    // Ein Umweg von vielen Zügen lohnt ausgewogen nicht, sicher schon.
    const far = [[0, 80], [0, 160], [0, 240], [80, 240], [160, 240], [200, 240], [200, 160], [200, 80]].map(([x, y], i) => ({ id: 20 + i, x, y, planet: {} }));
    assert.ok(leg("balanced", far).turns <= 4);
    assert.deepEqual([leg("safe", far).turns, leg("safe", far).open], [9, 0]);
});

test("ein Umweg führt an tödlichen Strecken vorbei", () => {
    const rows = [place(1, 0, 0, { surplus: { clans: 500 } }), place(2, 80, 0, { need: { clans: 90 }, gain: 100 })];
    const danger = (s, a, b) => (a.y === 0 && b.y === 0 ? "deadly" : null);
    const tour = plan(rows, [ship(1, 0, 0)], { danger, stopovers: () => [{ id: 9, x: 40, y: 40, planet: {} }] }, { safety: "fast" }).states[0].tours[0];
    assert.deepEqual(tour.stops[0].leg.via.map((p) => p.id), [9]);
    const step = firstStep({ ship: ship(1, 0, 0), tours: [tour], heading: null });
    assert.deepEqual(step.via, [{ x: 40, y: 40 }]);
});

const tug = (id, x, y, over = {}) => ({
    id, name: "M" + id, hull: "Meteor", x, y, raw: {}, warp: 9, speed: 162, currentSpeed: 162, route: [], fuel: 250, tank: 285, hold: none(), ...over,
});
const planTow = (rows, ships, tugs) => createTransport(travel(), DEFAULT_SETTINGS).plan(rows, ships, tugs);
const farRows = () => [place(1, 0, 0, { surplus: { clans: 500 } }), place(2, 160, 0, { need: { clans: 90 }, gain: 100 }), place(3, 0, 160, {})];

test("Schlepper am selben Ort wird vorgeschlagen und halbiert die Flugzeit", () => {
    const { states } = planTow(farRows(), [ship(1, 0, 0)], [tug(46, 0, 0)]);
    assert.equal(states[0].pairing.tug.id, 46);
    assert.equal(states[0].tours[0].stops[0].turn, 1);
    const step = firstStep(states[0]);
    assert.deepEqual([step.tow, step.tug, step.ship], [true, 46, 1]);
    assert.equal(tugStep(states[0]), null);
});

test("Schlepper von woanders fliegt erst hin, danach wartet der Frachter auf ihn", () => {
    const rows = [place(1, 0, 0, { surplus: { clans: 500 } }), place(2, 480, 0, { need: { clans: 90 }, gain: 100 }), place(3, 0, 160, {})];
    const far = { fuel: 250, tank: 500 };
    const [state] = planTow(rows, [ship(1, 0, 0, far)], [tug(46, 0, 160, { tank: 500, fuel: 400 })]).states;
    assert.equal(state.tours[0].begin, 1);
    assert.equal(firstStep(state), null);
    const step = tugStep(state);
    assert.deepEqual([step.ship, step.target.id, step.tow], [46, 1, false]);
    const [next] = planTow(rows, [ship(1, 0, 0, far)], [tug(46, 0, 160, { tank: 500, fuel: 400, route: [{ x: 0, y: 0 }] })]).states;
    assert.deepEqual([next.pairing.coming, next.tours[0].begin, firstStep(next), tugStep(next)], [true, 1, null, null]);
});

test("kein Schlepper, wenn er nichts bringt; jeder nur einmal", () => {
    const near = [place(1, 0, 0, { surplus: { clans: 500 } }), place(2, 80, 0, { need: { clans: 90 }, gain: 100 })];
    assert.equal(planTow(near, [ship(1, 0, 0)], [tug(46, 0, 0)]).states[0].pairing, undefined);
    const rows = [...farRows(), place(4, 0, -160, { need: { clans: 90 }, gain: 100 })];
    const { states } = planTow(rows, [ship(1, 0, 0), ship(2, 0, 0)], [tug(46, 0, 0)]);
    assert.equal(states.filter((s) => s.pairing).length, 1);
});
