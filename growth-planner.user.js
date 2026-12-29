// ==UserScript==
// @name         Planets.nu - Growth Planner
// @namespace    planetsscripts
// @version      0.6.0
// @description  Zeigt pro Planet, was das Wachstum bremst, was fehlt, was übrig ist, und schlägt Steuern, Fabriken, Minen und Frachtertouren vor. Ändert Spieldaten nur beim Klick auf „Übernehmen“.
// @license      Apache-2.0
// @homepageURL  https://github.com/FrankS68/planetsscripts
// @downloadURL  https://raw.githubusercontent.com/FrankS68/planetsscripts/main/growth-planner.user.js
// @updateURL    https://raw.githubusercontent.com/FrankS68/planetsscripts/main/growth-planner.user.js
// @match        https://planets.nu/*
// @match        https://play.planets.nu/*
// @match        https://test.planets.nu/*
// @run-at       document-idle
// @grant        none
// @noframes
// ==/UserScript==

/*
 * Bedarfsliste je Planet und Tourenplan für die Frachter. Das Skript liest
 * nur. Einzige Ausnahme: "Übernehmen" und "Rückgängig" an einer Tour (siehe
 * "Übernehmen") ändern Fracht, Treibstoff, Ziel und Warp und speichern.
 *
 * Aufbau (Spiel-Adapter, gemeinsame Knopfleiste, Panel) nach dem
 * "planets.nu Turn Checker" 0.7.0 von derblondehans, Apache License 2.0:
 * https://github.com/derblondehans/Planets-Turn-Checker
 * Geändert: Prüfungen entfernt, Planungsrechnung und Oberfläche neu,
 * Texte deutsch.
 *
 * Bevölkerung, Zufriedenheit, Steuern und Minenertrag rechnet der
 * Spielclient selbst (nu.js 1.24), siehe "Spiel-Adapter".
 */
(function () {
    "use strict";

    const PLUGIN_NAME = "GrowthPlanner";
    const STORAGE_PREFIX = "planets-growth-planner:";
    const BUTTON_ORDER = 60; // hinter Send Info (50) in der gemeinsamen Leiste

    // ====================================================================
    // Planung: reine Rechnung auf Planetenkopien, ohne Zugriff auf vgap.
    // "api" liefert die Formeln des Spiels.
    // ====================================================================

    const MAX_FACTORY_BASE = 100;
    const MAX_MINE_BASE = 200;
    const FACTORY_COST = 4; // 3 MC + 1 Supply
    const MINE_COST = 5; // 4 MC + 1 Supply
    const FULL_YIELD = 0.98; // Minen, die weniger als 2 % Mehrertrag bringen, lohnen nicht
    const MIN_TAX_INCOME = 3; // weniger MC lohnen den Verlust an Zufriedenheit nicht
    const MINERALS = ["neutronium", "duranium", "tritanium", "molybdenum"];
    const BASE_MINERALS = [["duranium", "dur"], ["tritanium", "trit"], ["molybdenum", "moly"]];

    // Wert eines zusätzlichen Clans in MC am Ende des Planungszeitraums.
    // Faustwerte, keine Spielregel: sie wägen Wachstum gegen Einnahmen ab.
    const GOALS = {
        balanced: { label: "Ausgewogen", clan: 0.5, native: 0.25, minesFirst: false },
        clans: { label: "Bevölkerung", clan: 2, native: 1, minesFirst: false },
        mc: { label: "Megacredits", clan: 0.1, native: 0.05, minesFirst: false },
        minerals: { label: "Mineralien / Sternenbasis", clan: 0.5, native: 0.25, minesFirst: true },
    };

    const DEFAULT_SETTINGS = {
        goal: "balanced",
        horizon: 20, // Züge, über die Steuerpläne verglichen werden
        selfHelpTurns: 3, // was der Planet in dieser Zeit selbst schafft, ist kein Bedarf
        happinessFloor: 70, // darunter wächst die Bevölkerung nicht mehr
        minLoad: 20, // kleinere Mengen werden nicht als Bedarf oder Überschuss gezeigt
        baseReserve: 2000, // MC, die ein Planet mit Sternenbasis behält
        planTurns: 10, // so weit voraus beginnen neue Touren
        safety: "balanced", // siehe ROUTES
        armedToo: false,
        drawLines: true,
    };

    const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

    // Kleinste ganze Zahl in [low, high], für die test() stimmt; test muss
    // ab einem Punkt durchgehend wahr sein. Ist es nie wahr: high.
    function smallest(low, high, test) {
        while (low < high) {
            const mid = Math.floor((low + high) / 2);
            if (test(mid)) high = mid;
            else low = mid + 1;
        }
        return low;
    }

    function createPlanner(api, settings) {
        const goal = GOALS[settings.goal] || GOALS.balanced;
        const floor = settings.happinessFloor;

        const SIDES = {
            colonist: {
                rate: "colonisttaxrate", happy: "colonisthappypoints",
                change: api.colonistTaxChange, income: api.colonistTax,
            },
            native: {
                rate: "nativetaxrate", happy: "nativehappypoints",
                change: api.nativeTaxChange, income: api.nativeTax,
            },
        };

        // ---------- Steuern ----------

        // Höchster Satz, bei dem die Zufriedenheit nach dem Zug mindestens
        // "target" ist, ohne Teil, der kein Geld mehr bringt (z. B. weil
        // Clans zum Einsammeln fehlen). 0, wenn das nicht geht.
        function bestRate(side, planet, target) {
            const p = api.copy(planet);
            const stays = (rate) => {
                p[side.rate] = rate;
                return p[side.happy] + side.change(p) >= target;
            };
            if (!stays(0)) return 0;
            const highest = smallest(0, 101, (rate) => rate > 100 || !stays(rate)) - 1;
            const income = (rate) => {
                p[side.rate] = rate;
                return side.income(p);
            };
            const most = income(highest);
            if (!(most >= MIN_TAX_INCOME)) return 0;
            return smallest(0, highest, (rate) => income(rate) >= most);
        }

        // none:   nie besteuern
        // steady: so viel, dass die Zufriedenheit nicht sinkt
        // pulse:  auf 100 steigen lassen, dann einmal kräftig bis zur Untergrenze
        function rateFor(side, policy, planet) {
            const happy = planet[side.happy];
            if (policy === "none" || happy < floor) return 0;
            if (policy === "steady") return bestRate(side, planet, Math.min(happy, 100));
            return happy >= 100 ? bestRate(side, planet, floor) : 0;
        }

        // Spielt den Planeten "turns" Züge weiter.
        function simulate(planet, policies, turns) {
            let p = api.copy(planet);
            const result = { mc: 0, clans: [p.clans], colonistRate: 0, nativeRate: 0, turns: 0 };
            const flow = { colonist: { mc: 0, spent: 0 }, native: { mc: 0, spent: 0 } };
            for (let t = 0; t < turns; t++) {
                p.colonisttaxrate = rateFor(SIDES.colonist, policies.colonist, p);
                p.nativetaxrate = p.nativeclans > 0 ? rateFor(SIDES.native, policies.native, p) : 0;
                if (t === 0) {
                    result.colonistRate = p.colonisttaxrate;
                    result.nativeRate = p.nativetaxrate;
                }
                result.mc += api.totalTax(p);
                flow.colonist.mc += api.colonistTax(p);
                if (p.nativeclans > 0) flow.native.mc += api.nativeTax(p);

                // Die Vorhersage des Clients führt die Zufriedenheit der
                // Kolonisten nicht fort, das geschieht hier.
                const colonistHappy = clamp(p.colonisthappypoints + api.colonistTaxChange(p), 0, 100);
                const next = api.nextTurn(p);
                next.colonisthappypoints = colonistHappy;
                next.nativehappypoints = clamp(next.nativehappypoints, 0, 100);
                flow.colonist.spent += Math.max(0, p.colonisthappypoints - next.colonisthappypoints);
                flow.native.spent += Math.max(0, p.nativehappypoints - next.nativehappypoints);
                p = next;
                result.turns = t + 1;
                result.clans.push(Math.max(0, p.clans));
                if (!(p.clans > 0)) break;
            }
            result.end = p;

            // Steuerpläne enden mit unterschiedlicher Zufriedenheit. Der
            // Unterschied zählt so viel, wie ein Punkt im Plan eingebracht hat.
            result.credit = 0;
            for (const key of ["colonist", "native"]) {
                const f = flow[key];
                const happy = SIDES[key].happy;
                if (f.spent > 0) result.credit += (f.mc / f.spent) * (p[happy] - planet[happy]);
            }
            return result;
        }

        function bestTaxPlan(planet) {
            const colonist = ["none", "steady", "pulse"];
            const native = planet.nativeclans > 0 && !api.isAmorphous(planet) ? colonist : ["none"];
            const nativeValue = goal.native * (planet.nativetaxvalue || 0) / 100;
            let best = null;
            for (const c of colonist)
                for (const n of native) {
                    const sim = simulate(planet, { colonist: c, native: n }, settings.horizon);
                    const score = sim.mc + sim.credit +
                        goal.clan * (Math.max(0, sim.end.clans) - planet.clans) +
                        nativeValue * (sim.end.nativeclans - planet.nativeclans);
                    if (!best || score > best.score) best = { ...sim, score, colonist: c, native: n };
                }
            return best;
        }

        // ---------- Fabriken und Minen ----------

        // Mineralien, die "mines" Minen in den nächsten Zügen fördern.
        function minedOver(planet, mines, turns) {
            let sum = 0;
            for (const m of MINERALS) {
                const ground = Math.max(0, planet["ground" + m] || 0);
                sum += Math.min(ground, turns * api.miningRate(planet, planet["density" + m] || 0, mines));
            }
            return sum;
        }

        // So viele Minen, wie sich bei den Vorkommen im Boden lohnen.
        function usefulMines(planet, limit) {
            const full = minedOver(planet, limit, settings.horizon);
            if (!(full > 0)) return 0;
            return smallest(0, limit, (mines) => minedOver(planet, mines, settings.horizon) >= full * FULL_YIELD);
        }

        function affordable(stock, count, cost) {
            const pool = stock.supplies + stock.megacredits;
            const n = Math.min(count, Math.floor(pool / cost));
            return Math.max(0, api.usesSupplies() ? Math.min(n, stock.supplies) : n);
        }

        // Bezahlt wie der Client: 1 Supply je Gebäude, der Rest MC; fehlende
        // MC kommen aus dem Verkauf von Supplies.
        function pay(stock, count, cost) {
            if (!api.usesSupplies()) {
                stock.megacredits -= count * cost;
                return;
            }
            const credits = count * (cost - 1);
            const sold = Math.max(0, credits - stock.megacredits);
            stock.supplies -= count + sold;
            stock.megacredits += sold - credits;
            stock.sold += sold;
        }

        // Clans, mit denen auf Dauer zu rechnen ist: sind es mehr, als das
        // Klima trägt, zählt, was nach dem Sterben übrig bleibt.
        function settledClans(planet) {
            if (planet.clans <= api.maxClans(planet)) return planet.clans;
            return Math.max(0, simulate(planet, { colonist: "none", native: "none" }, settings.horizon).end.clans);
        }

        // Fehlende Fabriken und lohnende Minen bei dieser Zahl Clans.
        function structuresFor(planet, clans) {
            return {
                factories: Math.max(0, api.maxBuilding(clans, MAX_FACTORY_BASE) - planet.factories),
                mines: Math.max(0, usefulMines(planet, api.maxBuilding(clans, MAX_MINE_BASE)) - planet.mines),
            };
        }

        function buildPlan(planet) {
            const stock = {
                supplies: Math.max(0, planet.supplies || 0),
                megacredits: Math.max(0, planet.megacredits || 0),
                sold: 0,
            };
            const wanted = structuresFor(planet, settledClans(planet));
            const build = { factories: 0, mines: 0 };
            const order = [["factories", FACTORY_COST], ["mines", MINE_COST]];
            if (goal.minesFirst) order.reverse();
            for (const [kind, cost] of order) {
                build[kind] = affordable(stock, wanted[kind], cost);
                pay(stock, build[kind], cost);
            }
            return { build, stock };
        }

        // ---------- Clans ----------

        // Clans, ab denen der Planet voll arbeitet: Fabriken und Minen
        // besetzt, Eingeborenensteuer ganz eingesammelt, Bovinoiden genutzt.
        function targetClans(planet) {
            const reasons = [];
            const p = api.copy(planet);
            p.clans = Math.max(planet.clans, 100000);
            const mines = usefulMines(p, MAX_MINE_BASE);
            const work = Math.max(MAX_FACTORY_BASE, mines);
            reasons.push([work, "Fabriken und Minen"]);
            if (planet.nativeclans > 0 && !api.isAmorphous(planet)) {
                p.nativehappypoints = 100;
                p.nativetaxrate = bestRate(SIDES.native, p, 100);
                const full = api.nativeTax(p);
                if (full > 0) {
                    const most = p.clans;
                    reasons.push([smallest(1, most, (clans) => {
                        p.clans = clans;
                        return api.nativeTax(p) >= full;
                    }), "Eingeborenensteuer"]);
                    p.clans = most;
                }
                const output = api.bovinoidOutput(p);
                if (output > 0) reasons.push([output, "Bovinoiden-Supplies"]);
            }
            const [clans, reason] = reasons.reduce((a, b) => (b[0] > a[0] ? b : a));
            const capacity = Math.max(0, api.maxClans(planet));
            return { clans: Math.min(clans, capacity), wanted: clans, reason, capacity };
        }

        // ---------- ein Planet ----------

        // Ertrag je Zug in MC, Supplies und Kilotonnen, 1:1 gezählt.
        function yieldPerTurn(planet) {
            return api.totalTax(planet) + api.suppliesOutput(planet) + minedOver(planet, planet.mines, 1);
        }

        function analyse(planet) {
            const plan = buildPlan(planet);
            const built = api.copy(planet);
            built.factories += plan.build.factories;
            built.mines += plan.build.mines;
            built.supplies = plan.stock.supplies;
            built.megacredits = plan.stock.megacredits;

            const tax = bestTaxPlan(built);
            const taxed = api.copy(built);
            taxed.colonisttaxrate = tax.colonistRate;
            taxed.nativetaxrate = tax.nativeRate;

            const target = targetClans(built);
            const window = settings.selfHelpTurns;
            const later = tax.clans[Math.min(window, tax.clans.length - 1)];
            const hasBase = api.hasStarbase(planet);
            const show = (n) => (n >= settings.minLoad ? Math.floor(n) : 0);

            // Was mit den Ziel-Clans noch zu bauen ist, abzüglich der eigenen
            // Einnahmen. Liefert man nur Clans, fehlte sonst das Baumaterial.
            const needClans = show(target.clans - later);
            const missing = structuresFor(built, needClans ? target.clans : settledClans(built));
            const count = missing.factories + missing.mines;
            const cost = missing.factories * FACTORY_COST + missing.mines * MINE_COST;
            const usesSupplies = api.usesSupplies();
            const credits = usesSupplies ? cost - count : cost; // MC-Anteil
            const supplyIncome = window * api.suppliesOutput(built);
            const mcIncome = window * tax.mc / Math.max(1, tax.turns);
            const pool = built.supplies + built.megacredits + supplyIncome + mcIncome;
            const shortSupplies = usesSupplies ? Math.max(0, count - built.supplies - supplyIncome) : 0;
            const shortTotal = Math.max(0, cost - pool);

            const need = {
                clans: needClans,
                supplies: show(shortSupplies),
                megacredits: show(Math.max(0, shortTotal - shortSupplies)),
            };

            // Wachstum ohne Kolonistensteuer; mit dem Vorschlag kann es kleiner sein.
            const untaxed = api.copy(taxed);
            untaxed.colonisttaxrate = 0;
            const growth = Math.max(0, api.nextTurn(untaxed).clans - built.clans);
            const overfull = built.clans - target.capacity;
            const surplus = {
                // Nur so viel, wie nachwächst oder ohnehin keinen Platz hat.
                clans: need.clans ? 0 : show(Math.min(built.clans - target.clans, Math.max(growth, overfull))),
                supplies: usesSupplies ? show(built.supplies - count - Math.max(0, credits - built.megacredits)) : 0,
                megacredits: show(built.megacredits - credits - (hasBase ? settings.baseReserve : 0)),
            };
            // Eine Sternenbasis braucht ihre Mineralien selbst.
            for (const m of MINERALS) surplus[m] = hasBase ? 0 : show(planet[m] || 0);

            // Mehrertrag je Zug, wenn der Bedarf gedeckt wäre. Beide Seiten mit
            // demselben dauerhaften Steuersatz, damit eine Steuerpause des
            // Plans den Vergleich nicht verzerrt.
            const now = api.copy(built);
            now.colonisttaxrate = 0;
            const full = api.copy(now);
            full.clans = Math.max(built.clans, target.clans);
            full.factories += missing.factories;
            full.mines += missing.mines;
            full.nativehappypoints = 100;
            full.nativetaxrate = planet.nativeclans > 0 && !api.isAmorphous(planet) ? bestRate(SIDES.native, full, 100) : 0;
            now.nativetaxrate = full.nativetaxrate;
            const hasNeed = need.clans > 0 || need.supplies > 0 || need.megacredits > 0;
            const gain = hasNeed ? Math.max(0, Math.round(yieldPerTurn(full) - yieldPerTurn(now))) : 0;

            const costs = hasBase ? null : api.starbaseCosts(planet);
            let base = null;
            if (costs) {
                base = {};
                for (const [mineral, key] of BASE_MINERALS) base[mineral] = Math.max(0, costs[key] - (planet[mineral] || 0));
                base.megacredits = Math.max(0, costs.mc - planet.megacredits - (usesSupplies ? planet.supplies : 0));
                base.minerals = base.duranium + base.tritanium + base.molybdenum;
            }

            return {
                planet, build: plan.build, missing, need, surplus, gain, growth, target, base, hasBase,
                tax: {
                    colonist: tax.colonistRate, native: tax.nativeRate,
                    colonistPolicy: tax.colonist, nativePolicy: tax.native,
                    average: Math.round(tax.mc / Math.max(1, tax.turns)),
                },
                brakes: brakes({ planet, built, taxed, target, need, tax }),
            };
        }

        // Was bremst, das Wichtigste zuerst.
        function brakes({ planet, built, taxed, target, need, tax }) {
            const list = [];
            const add = (kind, text) => list.push({ kind, text });
            if (!(tax.end.clans > 0)) add("danger", "Kolonie stirbt in " + tax.turns + (tax.turns === 1 ? " Zug" : " Zügen") + " aus");
            if (planet.colonisthappypoints < 40) add("danger", "Kolonisten randalieren (" + planet.colonisthappypoints + ")");
            else if (planet.colonisthappypoints < 70) add("happy", "Kolonisten zu unzufrieden zum Wachsen (" + planet.colonisthappypoints + ")");
            if (planet.nativeclans > 0 && !api.isAmorphous(planet)) {
                if (planet.nativehappypoints < 40) add("danger", "Eingeborene randalieren (" + planet.nativehappypoints + ")");
                else if (planet.nativehappypoints < 70) add("happy", "Eingeborene zu unzufrieden zum Wachsen (" + planet.nativehappypoints + ")");
            }
            if (built.clans > target.capacity) add("climate", "Überbevölkert: Klima trägt " + target.capacity + " Clans");
            if (need.clans) add("clans", "Zu wenig Clans für: " + target.reason + " (" + built.clans + " von " + target.clans + ")");
            if (need.supplies) add("supplies", "Zu wenig Supplies zum Bauen");
            if (need.megacredits) add("mc", "Zu wenig MC zum Bauen");
            if (target.wanted > target.clans && built.clans <= target.capacity)
                add("climate", "Klima trägt nur " + target.capacity + " Clans (gut wären " + target.wanted + ")");
            if (built.clans <= target.capacity && api.maxClans(taxed) > 0 && built.clans >= target.capacity * 0.98)
                add("climate", "Bevölkerung am Klimalimit");
            return list;
        }

        // ---------- alle Planeten ----------

        const DANGER_FIRST = (r) => (r.brakes.some((b) => b.kind === "danger") ? 1 : 0);

        function analyseAll(planets) {
            const rows = [];
            const failed = [];
            for (const planet of planets) {
                try {
                    rows.push(analyse(planet));
                } catch (error) {
                    failed.push({ planet, error });
                }
            }
            // Nächste Sternenbasis: wo am wenigsten Mineralien fehlen.
            const nextBase = rows.filter((r) => r.base && r.target.capacity > 0)
                .sort((a, b) => a.base.minerals - b.base.minerals || a.base.megacredits - b.base.megacredits)[0] || null;
            if (nextBase && settings.goal === "minerals")
                for (const [mineral] of BASE_MINERALS) {
                    nextBase.need[mineral] = nextBase.base[mineral];
                    nextBase.surplus[mineral] = 0;
                }
            if (nextBase && settings.goal === "minerals") {
                nextBase.isNextBase = true;
                nextBase.need.megacredits = Math.max(nextBase.need.megacredits, nextBase.base.megacredits);
                nextBase.surplus.megacredits = 0;
            }
            rows.sort((a, b) => DANGER_FIRST(b) - DANGER_FIRST(a) || b.gain - a.gain || a.planet.id - b.planet.id);
            const totals = { need: {}, surplus: {} };
            for (const r of rows)
                for (const part of ["need", "surplus"])
                    for (const [key, n] of Object.entries(r[part])) totals[part][key] = (totals[part][key] || 0) + n;
            return { rows, totals, nextBase, failed };
        }

        return { analyse, analyseAll, simulate, bestTaxPlan, buildPlan, usefulMines, targetClans };
    }

    // ====================================================================
    // Touren: verteilt Überschüsse mit den vorhandenen Frachtern.
    //
    // Gierig: Von allen möglichen Touren aller Schiffe wird die mit dem
    // größten Nutzen je Flugzug fest eingeplant, dann neu gerechnet. Das ist
    // kein mathematisches Optimum, aber nachvollziehbar und schnell.
    // ====================================================================

    const CARGO = ["clans", "supplies", "duranium", "tritanium", "molybdenum"]; // belegt Laderaum; Neutronium liegt im Tank
    const GOODS = [...CARGO, "megacredits"];
    const MAX_SHIP_MC = 10000;
    const MAX_STOPS = 4; // Abladestellen je Tour
    const MAX_TOURS = 3; // Touren je Schiff
    const EXTRA_STOP = 0.6; // ein weiterer Halt muss je Zug mindestens so viel vom Schnitt der Tour bringen
    const MIN_SCORE = 5; // Nutzen je Zug, unter dem sich ein Flug nicht lohnt
    const FUEL_RESERVE = 2;
    const TUG_GAIN = 1.15; // so viel besser muss eine Tour mit Schlepper sein
    const TUG_COMING = 0.9; // für einen Schlepper, der schon zum Frachter fliegt
    const MINE_PENALTY = 0.5; // Touren durch fremde Minenfelder zählen nur halb

    // Einmaliger Wert je Einheit an einer Sternenbasis, in MC. Faustwerte.
    const BASE_MINERAL_VALUE = 0.5;
    const BASE_MC_VALUE = 0.3;
    const NEXT_BASE_VALUE = 3000; // alles Fehlende für die nächste Basis (nur Ziel "Mineralien")

    // Sicherheit gegen Tempo: Im freien Raum ist ein Schiff auf Scannern zu
    // sehen, an einem Planeten nicht. "visible" ist, wie viele Flugzüge ein
    // Zugende im freien Raum wert ist.
    const ROUTES = {
        fast: { label: "Schnell: kürzester Weg", visible: 0 },
        balanced: { label: "Ausgewogen: Umweg, wenn er sich lohnt", visible: 1 },
        safe: { label: "Sicher: nur von Planet zu Planet", visible: Infinity },
    };
    const MAX_OPEN_TURNS = 2; // so viele Züge darf eine Etappe zwischen zwei Zwischenhalten dauern
    const MINES_DETOUR = 3; // so viele Züge Umweg ist es wert, ein Minenfeld zu meiden

    // Kürzester Weg über Zwischenhalte an Planeten. Eine Etappe kostet ihre
    // Züge, dazu für jedes Zugende im Raum "visible". Je Startpunkt wird
    // einmal zu allen Planeten gerechnet (Dijkstra).
    function createRouter(api, visible, stopovers) {
        const strict = visible === Infinity;
        const spots = [...stopovers].sort((a, b) => a.x - b.x);
        const known = new Map();

        function hop(ship, a, b) {
            const distance = api.distance(a, b);
            const turns = Math.max(1, Math.ceil(Math.max(0, distance - api.wellRadius(b)) / ship.speed));
            return { distance, turns };
        }
        const price = ({ distance, turns }, danger) => turns + (strict ? 0 : visible * (turns - 1)) + (danger === "mines" ? MINES_DETOUR : 0) + distance / 1000;

        function search(ship, from) {
            const nodes = spots.map((spot) => ({ spot, cost: Infinity, prev: null, hop: null, danger: null, done: false }));
            const atPlanet = spots.some((p) => p.x === from.x && p.y === from.y);
            const relax = (origin, prev) => {
                // Im sicheren Modus nur Etappen von einem Zug. Wer schon im Raum
                // steht, darf für den ersten Planeten länger brauchen.
                const span = strict && (prev || atPlanet) ? 1 : MAX_OPEN_TURNS;
                for (const node of nodes) {
                    if (node.done || (node.spot.x === origin.x && node.spot.y === origin.y)) continue;
                    if (Math.abs(node.spot.y - origin.y) > span * ship.speed + 3 && !api.sphere) continue;
                    if (Math.abs(node.spot.x - origin.x) > span * ship.speed + 3 && !api.sphere) continue;
                    const step = hop(ship, origin, node.spot);
                    if (step.turns > span) continue;
                    const base = prev ? prev.cost : 0;
                    if (base + price(step, null) >= node.cost) continue;
                    const danger = api.danger(ship, origin, node.spot);
                    if (danger === "deadly") continue;
                    const cost = base + price(step, danger);
                    if (cost < node.cost) Object.assign(node, { cost, prev, hop: step, danger });
                }
            };
            relax(from, null);
            for (;;) {
                let next = null;
                for (const node of nodes) if (!node.done && node.cost < Infinity && (!next || node.cost < next.cost)) next = node;
                if (!next) break;
                next.done = true;
                relax(next.spot, next);
            }
            return new Map(nodes.map((node) => [node.spot.id, node]));
        }

        // { distance, turns, open, danger, via, cost }: open = Zugenden im Raum,
        // via = Zwischenhalte. danger "deadly" heißt: kein erlaubter Weg.
        return function route(ship, from, to) {
            if (from.x === to.x && from.y === to.y) return { distance: 0, turns: 0, open: 0, danger: null, via: [], cost: 0 };
            const step = hop(ship, from, to);
            const danger = api.danger(ship, from, to);
            const direct = { ...step, open: step.turns - 1, danger, via: [], cost: price(step, danger) };
            if (danger !== "deadly" && danger !== "mines" && (step.turns === 1 || visible === 0)) return direct;

            const kind = ship.hull + ship.speed + (ship.tug ? "+" + ship.tug.hull : "") + ">" + from.x + "," + from.y;
            if (!known.has(kind)) known.set(kind, search(ship, from));
            const end = known.get(kind).get(to.id);
            const allowed = danger !== "deadly" && !(strict && step.turns > 1);
            if (!end || end.cost === Infinity || (allowed && direct.cost <= end.cost)) return allowed ? direct : { ...direct, danger: "deadly" };
            const total = { distance: 0, turns: 0, open: 0, danger: null, via: [], cost: end.cost };
            for (let node = end; node; node = node.prev) {
                total.distance += node.hop.distance;
                total.turns += node.hop.turns;
                total.open += node.hop.turns - 1;
                if (node.danger) total.danger = node.danger;
                if (node !== end) total.via.unshift(node.spot);
            }
            return total;
        };
    }

    function createTransport(api, settings) {
        const visible = (ROUTES[settings.safety] || ROUTES.balanced).visible;
        const mineralValue = settings.goal === "minerals" ? 2 * BASE_MINERAL_VALUE : BASE_MINERAL_VALUE;
        const empty = () => ({ clans: 0, supplies: 0, duranium: 0, tritanium: 0, molybdenum: 0, megacredits: 0 });
        const cargoOf = (goods) => goods.clans + goods.supplies + goods.duranium + goods.tritanium + goods.molybdenum;

        // rows: Ergebnis von analyseAll. ships: siehe game.freighters().
        // tugs: freigegebene Schlepper, siehe game.tugs().
        function plan(rows, ships, tugs = []) {
            const places = new Map();
            for (const row of rows)
                places.set(row.planet.id, {
                    row, id: row.planet.id, name: row.planet.name, x: row.planet.x, y: row.planet.y,
                    got: empty(), taken: empty(), stored: empty(),
                    // Reihenfolge beim Beladen: Clans zuerst, dann das knappste Mineral.
                    order: ["clans", "supplies", ...["duranium", "tritanium", "molybdenum"]
                        .sort((a, b) => (row.planet[a] || 0) - (row.planet[b] || 0)), "megacredits"],
                    fuel: Math.max(0, row.planet.neutronium || 0),
                });
            const all = [...places.values()];
            const others = api.stopovers ? api.stopovers().filter((p) => !places.has(p.id)) : [];
            const route = createRouter(api, visible, [...all, ...others]);
            // Züge einer Etappe in der Bewertung: Zugenden im Raum zählen extra.
            const effort = (l) => l.turns + (visible === Infinity ? 0 : visible * l.open);
            const incoming = []; // { planet, ship, turn, goods, planned }

            // ---------- Angebot, Bedarf, Nutzen ----------

            // Clans wachsen nach, alles andere zählt mit dem heutigen Stand.
            function available(place, good, turn) {
                const surplus = place.row.surplus[good] || 0;
                const today = surplus > 0 ? surplus + (good === "clans" ? place.row.growth * turn : 0) : 0;
                return Math.max(0, today + place.stored[good] - place.taken[good]);
            }

            // Wie viel der Planet von einer Ware noch brauchen kann.
            function wants(place, good) {
                const { need, surplus, hasBase } = place.row;
                if (hasBase && good !== "clans" && good !== "supplies" && !(surplus[good] > 0)) return Infinity;
                return Math.max(0, (need[good] || 0) - place.got[good]);
            }

            // Mehrertrag je Zug durch das bisher Gelieferte. Material ohne
            // Clans nützt nichts, deshalb zählt es nur mit deren Anteil.
            function growthValue(row, got) {
                const { need, gain } = row;
                const clans = need.clans > 0 ? Math.min(1, got.clans / need.clans) : 1;
                const mc = row.isNextBase ? 0 : need.megacredits;
                const wanted = need.supplies + mc;
                if (!(need.clans > 0) && !(wanted > 0)) return 0;
                const material = wanted > 0
                    ? (Math.min(got.supplies, need.supplies) + Math.min(got.megacredits, mc)) / wanted : 1;
                if (!(need.clans > 0)) return gain * material;
                return wanted > 0 ? gain * clans * (0.5 + 0.5 * material) : gain * clans;
            }

            function nextBaseShare(row, got) {
                const goods = ["duranium", "tritanium", "molybdenum", "megacredits"].filter((g) => row.need[g] > 0);
                if (!goods.length) return 0;
                return goods.reduce((sum, g) => sum + Math.min(1, got[g] / row.need[g]), 0) / goods.length;
            }

            // Nutzen einer Lieferung in MC bis zum Ende des Planungszeitraums.
            function deliveryValue(place, goods, turn) {
                const { row, got } = place;
                const after = { ...got };
                for (const g of GOODS) after[g] += goods[g];
                let value = (growthValue(row, after) - growthValue(row, got)) * Math.max(0, settings.horizon - turn);
                if (row.isNextBase) value += NEXT_BASE_VALUE * (nextBaseShare(row, after) - nextBaseShare(row, got));
                if (row.hasBase) {
                    value += mineralValue * (goods.duranium + goods.tritanium + goods.molybdenum);
                    if (wants(place, "megacredits") === Infinity) value += BASE_MC_VALUE * goods.megacredits;
                }
                return value;
            }

            // ---------- Flug ----------

            const legs = new Map();
            function leg(ship, from, to) {
                const kind = ship.hull + ship.speed + (ship.tug ? "+" + ship.tug.hull : "");
                let known = legs.get(kind);
                if (!known) legs.set(kind, (known = new Map()));
                const key = ((from.x * 1e4 + from.y) * 1e4 + to.x) * 1e4 + to.y;
                let found = known.get(key);
                if (!found) known.set(key, (found = route(ship, from, to)));
                return found;
            }

            // Verbrauch hängt je Schiff nur von Gesamtmasse und Strecke ab.
            const burned = new Map();
            function burn(ship, goods, fuel, distance) {
                if (!(distance > 0)) return 0;
                const who = ship.tug ? ship.id + ":" + ship.tug.id : ship.id;
                let known = burned.get(who);
                if (!known) burned.set(who, (known = new Map()));
                const key = distance * 1e6 + cargoOf(goods) + fuel;
                let used = known.get(key);
                if (used === undefined) {
                    used = api.fuelUse(ship, goods, fuel, distance);
                    if (used < fuel) known.set(key, used); // bei leerem Tank gekappt, gilt nur für diesen Fall
                }
                return used;
            }

            // Treibstoff, der vor der ersten Etappe im Tank sein muss.
            function fuelFor(ship, parts) {
                let need = 0;
                for (const part of [...parts].reverse()) {
                    if (part.distance === 0) continue;
                    const most = burn(ship, part.goods, ship.tank, part.distance);
                    if (most === 0) continue;
                    if (need === 0) need = FUEL_RESERVE;
                    need += burn(ship, part.goods, Math.min(ship.tank, need + most), part.distance);
                }
                return need;
            }

            // Wo wie viel getankt wird, oder null, wenn es nicht reicht. Am
            // Ende muss das Schiff noch leer zurück oder dort tanken können.
            function refuel(state, pickup, stops) {
                const ship = state.ship;
                const last = stops[stops.length - 1];
                const start = pickup || state.place;
                const trip = stops.map((stop) => ({ distance: stop.leg.distance, goods: stop.aboard }));
                if (start && last.place !== start) {
                    const back = { distance: leg(ship, last.place, start).distance, goods: last.left };
                    if (last.place.fuel < fuelFor(ship, [back])) trip.push(back);
                }
                const list = [];
                let fuel = state.fuel;
                const here = state.place ? state.place.fuel : 0;
                const take = (place, amount) => {
                    if (amount > 0) list.push({ place, amount });
                };
                const tripNeed = fuelFor(ship, trip);
                if (tripNeed > ship.tank) return null;
                if (!pickup || pickup === state.place) {
                    const missing = Math.max(0, tripNeed - fuel);
                    if (missing > here) return null;
                    take(state.place, missing);
                    fuel += missing;
                } else {
                    const approach = { distance: leg(ship, state, pickup).distance, goods: state.hold };
                    const first = fuelFor(ship, [approach]);
                    // Fehlt am Ladeplatz Treibstoff, schon hier mehr mitnehmen.
                    const want = Math.max(first, first + tripNeed - pickup.fuel);
                    const missing = Math.max(0, Math.min(want, ship.tank) - fuel);
                    const taken = Math.min(missing, here);
                    fuel += taken;
                    if (fuel < first) return null;
                    fuel -= burn(ship, state.hold, fuel, approach.distance);
                    const rest = Math.max(0, tripNeed - fuel);
                    if (rest > pickup.fuel) return null;
                    take(state.place, taken);
                    take(pickup, rest);
                    fuel += rest;
                }
                for (const stop of stops) fuel -= burn(ship, stop.aboard, fuel, stop.leg.distance);
                return { list, left: Math.max(0, fuel) };
            }

            // ---------- eine Tour ----------

            // Was dieses Ziel aus Bordbestand und Ladeplatz bekommt.
            function allocate(place, tour) {
                const goods = empty();
                const fresh = empty();
                let any = false;
                let room = tour.room;
                for (const g of place.order) {
                    const want = wants(place, g);
                    if (!(want > 0)) continue;
                    const aboard = Math.min(want, tour.hold[g]);
                    let extra = 0;
                    if (tour.pickup && tour.pickup !== place) {
                        const limit = g === "megacredits" ? MAX_SHIP_MC - tour.hold[g] - tour.loaded[g] : room;
                        extra = Math.max(0, Math.min(want - aboard, limit, available(tour.pickup, g, tour.start) - tour.loaded[g]));
                        extra = Math.floor(extra);
                        if (g !== "megacredits") room -= extra;
                    }
                    goods[g] = aboard + extra;
                    fresh[g] = extra;
                    if (goods[g] > 0) any = true;
                }
                return any ? { goods, fresh } : null;
            }

            // Clans und Supplies an Bord, die am Ladeplatz Platz haben und
            // sonst nur Laderaum und Treibstoff kosten.
            function spareCargo(state, pickup) {
                const goods = empty();
                const { target, planet } = pickup.row;
                goods.clans = Math.min(state.hold.clans, Math.max(0, target.capacity - planet.clans - pickup.got.clans - pickup.stored.clans));
                goods.supplies = state.hold.supplies;
                return cargoOf(goods) > 0 ? goods : null;
            }

            // Baut für Schiff und Ladeplatz (oder nur den Bordbestand) die
            // beste Tour auf, Halt für Halt. "unloaded" wird vorher am
            // Ladeplatz ausgeladen.
            function bestTour(state, pickup, unloaded, takers) {
                const ship = state.ship;
                const approach = pickup ? leg(ship, state, pickup) : { turns: 0, distance: 0, open: 0, danger: null, via: [] };
                if (approach.danger === "deadly") {
                    state.noWay = true;
                    return null;
                }
                const start = state.turn + approach.turns;
                if (start > settings.planTurns) return null;
                const aboardAtStart = { ...state.hold };
                if (unloaded) for (const g of GOODS) aboardAtStart[g] -= unloaded[g];
                let tour = {
                    pickup, start, approach, unloaded, hold: { ...aboardAtStart }, loaded: empty(),
                    room: state.room + (unloaded ? cargoOf(unloaded) : 0), stops: [], value: 0, turns: approach.turns, effort: effort(approach) + (state.tours.length ? 0 : state.wait || 0), mines: approach.danger === "mines", refuel: null, score: 0,
                };
                const refused = new Set();
                while (tour.stops.length < MAX_STOPS) {
                    const from = tour.stops.length ? tour.stops[tour.stops.length - 1].place : pickup || state;
                    let best = null;
                    for (const place of takers) {
                        if (place === pickup || refused.has(place) || tour.stops.some((s) => s.place === place)) continue;
                        const load = allocate(place, tour);
                        if (!load) continue;
                        const { goods, fresh } = load;
                        const hop = leg(ship, from, place);
                        if (hop.danger === "deadly") {
                            state.noWay = true;
                            continue;
                        }
                        const turn = state.turn + tour.turns + hop.turns;
                        const mines = tour.mines || hop.danger === "mines";
                        const extra = deliveryValue(place, goods, turn) * (hop.danger === "mines" ? MINE_PENALTY : 1);
                        if (!(extra > 0)) continue;
                        const turns = tour.turns + hop.turns;
                        const work = tour.effort + effort(hop);
                        const score = (tour.value + extra) / Math.max(1, work);
                        if (tour.stops.length && extra / Math.max(1, effort(hop)) < EXTRA_STOP * tour.score) continue;
                        if (!best || score > best.score) best = { place, goods, fresh, hop, turn, turns, work, mines, value: tour.value + extra, score };
                    }
                    if (!best) break;

                    // Neue Ware ist vom Ladeplatz an auch bei früheren Halten an Bord.
                    const loaded = { ...tour.loaded };
                    for (const g of GOODS) loaded[g] += best.fresh[g];
                    const stops = [...tour.stops, { place: best.place, goods: best.goods, leg: best.hop, turn: best.turn }].map((s) => ({ ...s }));
                    const aboard = { ...aboardAtStart };
                    for (const g of GOODS) aboard[g] += loaded[g];
                    for (const stop of stops) {
                        stop.aboard = { ...aboard };
                        for (const g of GOODS) aboard[g] -= stop.goods[g];
                        stop.left = { ...aboard };
                    }
                    const fuel = refuel(state, pickup, stops);
                    if (!fuel) {
                        refused.add(best.place);
                        state.shortOfFuel = true;
                        continue;
                    }
                    const hold = { ...tour.hold };
                    for (const g of GOODS) hold[g] -= best.goods[g] - best.fresh[g];
                    tour = {
                        ...tour, hold, loaded, stops, refuel: fuel, value: best.value, turns: best.turns, effort: best.work, mines: best.mines,
                        score: best.score, room: tour.room - cargoOf(best.fresh),
                    };
                }
                return tour.stops.length && tour.score >= MIN_SCORE ? tour : null;
            }

            function bestFor(state) {
                state.shortOfFuel = false;
                state.noWay = false;
                const takers = all.filter((place) => GOODS.some((g) => wants(place, g) > 0));
                const wanted = GOODS.filter((g) => takers.some((place) => wants(place, g) > 0));
                let best = null;
                const tryIt = (pickup, unloaded) => {
                    const tour = bestTour(state, pickup, unloaded || null, takers);
                    if (tour && (!best || tour.score > best.score)) best = tour;
                };
                if (wanted.some((g) => state.hold[g] > 0)) tryIt(null);
                for (const place of all)
                    if (wanted.some((g) => available(place, g, settings.planTurns) > 0)) {
                        tryIt(place);
                        const spare = spareCargo(state, place);
                        if (spare) tryIt(place, spare);
                    }
                return best;
            }

            // ---------- Schlepper ----------

            const freeTugs = new Set(tugs);

            // Zieht "tug" den Frachter: derselbe Zustand mit Tempo und Tank des
            // Schleppers, ab dem Zug, in dem beide am selben Ort sind.
            function withTug(state, tug) {
                const pairing = { tug, arrival: 0, leg: null, amount: 0, place: null, coming: false };
                let fuel = tug.fuel;
                if (tug.route.length) {
                    const trip = follow(tug, tug.hold, fuel);
                    if (!state.place || at(trip.end) !== state.place) return null;
                    Object.assign(pairing, { arrival: trip.turn, coming: true });
                    fuel = trip.fuel;
                } else if (tug.x !== state.x || tug.y !== state.y) {
                    if (!state.place) return null;
                    const way = leg(tug, tug, state.place);
                    if (way.danger === "deadly") return null;
                    const here = all.find((p) => p.x === tug.x && p.y === tug.y) || null;
                    const need = fuelFor(tug, [{ distance: way.distance, goods: tug.hold }]);
                    const amount = Math.max(0, need - fuel);
                    if (need > tug.tank || amount > (here ? here.fuel : 0)) return null;
                    Object.assign(pairing, { arrival: way.turns, leg: way, amount, place: here });
                    fuel += amount;
                    fuel -= burn(tug, tug.hold, fuel, way.distance);
                }
                const turn = Math.max(state.turn, pairing.arrival);
                const { warp, speed, tank } = tug;
                return {
                    ...state, fuel, turn, wait: turn - state.turn, pairing,
                    ship: { ...state.ship, warp, speed, tank, tug: { id: tug.id, name: tug.name, hull: tug.hull, raw: tug.raw } },
                };
            }

            // Beste Tour, allein oder mit einem freien Schlepper.
            function bestChoice(state) {
                const alone = bestFor(state);
                let best = alone && { tour: alone, unit: null };
                if (state.tours.length || state.ship.tug) return best;
                for (const tug of freeTugs) {
                    const unit = withTug(state, tug);
                    const tour = unit && bestFor(unit);
                    if (!tour || tour.score < (alone ? alone.score : 0) * (unit.pairing.coming ? TUG_COMING : TUG_GAIN)) continue;
                    if (!best || !best.unit || tour.score > best.tour.score) best = { tour, unit };
                }
                return best;
            }

            function takeTug(state, unit) {
                const { tug, amount, place, leg: way } = unit.pairing;
                freeTugs.delete(tug);
                if (amount) place.fuel -= amount;
                const { ship, fuel, turn, pairing } = unit;
                Object.assign(state, { ship, fuel, turn, pairing: { ...pairing, to: way && state.place } });
            }

            function commit(state, tour) {
                const last = tour.stops[tour.stops.length - 1];
                for (const { place, amount } of tour.refuel.list) place.fuel -= amount;
                for (const g of GOODS) {
                    if (tour.pickup) tour.pickup.taken[g] += tour.loaded[g];
                    if (tour.unloaded) tour.pickup.stored[g] += tour.unloaded[g];
                }
                for (const stop of tour.stops) {
                    for (const g of GOODS) stop.place.got[g] += stop.goods[g];
                    incoming.push({ planet: stop.place.id, ship: state.ship.id, turn: stop.turn, goods: stop.goods, planned: true });
                }
                state.tours.push({ ...tour, from: { x: state.x, y: state.y, place: state.place }, begin: state.turn, end: last.turn });
                state.room = state.room + cargoOf(state.hold) - cargoOf(last.left);
                state.hold = { ...last.left };
                state.fuel = tour.refuel.left;
                state.turn = last.turn;
                state.x = last.place.x;
                state.y = last.place.y;
                state.place = last.place;
            }

            // ---------- Ausgangslage der Schiffe ----------

            const at = (point) => all.find((p) => api.distance(p, point) <= api.captureRadius(p)) || null;
            // Laufender Flugbefehl: Ende, Ankunftszug und Resttreibstoff.
            function follow(ship, hold, fuel) {
                let turn = 0;
                let from = ship;
                for (const point of ship.route) {
                    const distance = api.distance(from, point);
                    turn += Math.max(1, Math.ceil(Math.max(0, distance - (api.wellAt ? api.wellAt(point) : 0)) / Math.max(1, ship.currentSpeed)));
                    fuel -= burn(ship, hold, Math.max(0, fuel), distance);
                    from = point;
                }
                return { end: from, turn, fuel: Math.max(0, fuel) };
            }

            const states = ships.map((ship) => {
                const state = {
                    ship, x: ship.x, y: ship.y, place: all.find((p) => api.distance(p, ship) === 0) || null,
                    turn: 0, fuel: ship.fuel, hold: { ...empty(), ...ship.hold }, room: ship.room, tours: [], heading: null, usable: !ship.skip,
                };
                if (ship.speed <= 0) {
                    state.usable = false;
                    state.reason = "kein Antrieb";
                } else if (ship.route.length) {
                    // Schon unterwegs: Befehl gilt, Fracht zählt am Ziel mit.
                    const { end, turn, fuel } = follow(ship, state.hold, state.fuel);
                    const place = at(end);
                    state.turn = turn;
                    state.fuel = fuel;
                    state.heading = { point: end, place, turn: state.turn };
                    if (!place) {
                        state.usable = false;
                        state.reason = "unterwegs zu einem fremden Ziel";
                    } else {
                        const goods = empty();
                        for (const g of GOODS) goods[g] = Math.min(state.hold[g], wants(place, g));
                        for (const g of GOODS) {
                            place.got[g] += goods[g];
                            state.hold[g] -= goods[g];
                        }
                        state.room += cargoOf(goods);
                        if (GOODS.some((g) => goods[g] > 0))
                            incoming.push({ planet: place.id, ship: ship.id, turn: state.turn, goods, planned: false });
                        state.heading.goods = goods;
                        state.x = place.x;
                        state.y = place.y;
                        state.place = place;
                    }
                }
                if (ship.skip) state.reason = "von dir ausgelassen";
                return state;
            });

            // ---------- Verteilen ----------

            // Eine vergebene Tour mindert fast immer nur den Nutzen der übrigen.
            // Deshalb wird nur das Schiff neu gerechnet, das gerade vorn liegt;
            // Schiffe ohne Tour kommen erst am Schluss noch einmal dran.
            const open = states.filter((s) => s.usable);
            for (const state of open) state.rank = Infinity;
            let round = 0;
            while (open.length) {
                let next = null;
                for (const state of open)
                    if ((state.rank > 0 || state.round !== round) && (!next || state.rank > next.rank)) next = state;
                if (!next) break;
                if (next.round !== round) {
                    next.best = bestChoice(next);
                    next.rank = next.best ? next.best.tour.score : 0;
                    next.round = round;
                    continue;
                }
                if (next.best.unit) takeTug(next, next.best.unit);
                commit(next, next.best.tour);
                round++;
                next.rank = Infinity;
                if (next.tours.length >= MAX_TOURS || next.turn >= settings.planTurns) open.splice(open.indexOf(next), 1);
            }
            for (const state of states)
                if (state.usable && !state.tours.length && !state.reason)
                    state.reason = state.shortOfFuel ? "zu wenig Treibstoff für lohnende Touren"
                        : state.noWay ? "nichts Lohnendes auf erlaubten Wegen erreichbar" : "nichts Lohnendes in Reichweite";

            const uncovered = {};
            for (const place of all)
                for (const g of GOODS) {
                    const n = Math.max(0, (place.row.need[g] || 0) - place.got[g]);
                    if (n > 0) uncovered[g] = (uncovered[g] || 0) + n;
                }
            return { states, incoming, uncovered };
        }

        return { plan };
    }

    // Der Teil der ersten Tour, der in diesem Zug zu tun ist: umladen am
    // jetzigen Planeten und losfliegen. null, wenn nichts zu tun ist.
    // moves: positiv = vom Planeten aufs Schiff.
    function firstStep(state) {
        const tour = state.tours[0];
        if (!tour || state.heading || tour.begin !== 0) return null;
        const place = tour.from.place;
        const moves = { neutronium: 0 };
        for (const g of GOODS) moves[g] = 0;
        for (const f of tour.refuel.list) if (f.place === place) moves.neutronium += f.amount;
        let target = null;
        let via = [];
        if (tour.pickup && tour.approach.distance > 0) {
            target = tour.pickup;
            via = tour.approach.via;
        } else {
            if (tour.pickup) for (const g of GOODS) moves[g] += tour.loaded[g] - (tour.unloaded ? tour.unloaded[g] : 0);
            for (const stop of tour.stops) {
                if (stop.leg.distance > 0) {
                    target = stop.place;
                    via = stop.leg.via;
                    break;
                }
                for (const g of GOODS) moves[g] -= stop.goods[g];
            }
        }
        return {
            tow: !!state.pairing, // Schleppauftrag erst noch geben
            ship: state.ship.id, tug: state.ship.tug ? state.ship.tug.id : 0, planet: place ? place.id : 0, moves, warp: state.ship.warp,
            target: target && { id: target.id, x: target.x, y: target.y },
            via: (via || []).map((p) => ({ x: p.x, y: p.y })), // Zwischenhalte vor dem Ziel
        };
    }

    // Schickt den vorgeschlagenen Schlepper zum Frachter, sonst null.
    function tugStep(state) {
        const { pairing } = state;
        if (!pairing || !pairing.leg) return null;
        const moves = { neutronium: pairing.amount };
        for (const g of GOODS) moves[g] = 0;
        const { id, x, y } = pairing.to;
        return {
            tow: false, ship: pairing.tug.id, tug: 0, planet: pairing.place ? pairing.place.id : 0, moves, warp: pairing.tug.warp,
            target: { id, x, y }, via: pairing.leg.via.map((p) => ({ x: p.x, y: p.y })),
        };
    }

    // Führt einen Schritt an den Spielobjekten aus: erst alles prüfen, dann
    // ändern. Wirft bei jedem Problem einen Fehler, ohne etwas zu ändern.
    // limits: Laderaum des Schiffs und Tank des Schiffs, das fliegt.
    // tug: Schlepper. Er bekommt Treibstoff, Ziel und Warp, der Frachter die Fracht.
    const LOADS = [...GOODS, "neutronium"];
    const MISSION_TOW = 6;
    const COURSE = ["targetx", "targety", "warp", "waypoints", "mission", "mission1target", "mission2target"];
    const courseOf = (ship) => Object.fromEntries(COURSE.map((key) => [key, ship[key]]));
    const sameCourse = (a, b) => JSON.stringify(a) === JSON.stringify(b);

    function applyStep(ship, planet, step, limits, tug = null) {
        const flying = tug || ship;
        const holder = (g) => (g === "neutronium" ? flying : ship);
        if (tug && (tug.x !== ship.x || tug.y !== ship.y)) throw new Error("Schlepper und Frachter stehen nicht am selben Ort");
        const moving = LOADS.filter((g) => step.moves[g] !== 0);
        if (moving.length && (!planet || planet.x !== ship.x || planet.y !== ship.y || planet.ownerid !== ship.ownerid))
            throw new Error("Schiff steht nicht an einem eigenen Planeten");
        for (const g of moving) {
            const n = step.moves[g];
            if (!Number.isInteger(n)) throw new Error("ungültige Menge");
            if (n > 0 && planet[g] < n) throw new Error("auf dem Planeten ist zu wenig " + LOAD_NAMES[g]);
            if (n < 0 && holder(g)[g] < -n) throw new Error("an Bord ist zu wenig " + LOAD_NAMES[g]);
        }
        if (CARGO.reduce((sum, g) => sum + step.moves[g], 0) > limits.room) throw new Error("der Laderaum reicht nicht");
        if (step.moves.neutronium > 0 && flying.neutronium + step.moves.neutronium > limits.tank) throw new Error("der Tank reicht nicht");
        if (step.moves.megacredits > 0 && ship.megacredits + step.moves.megacredits > MAX_SHIP_MC) throw new Error("mehr als " + MAX_SHIP_MC + " MC passen nicht an Bord");

        const ships = tug ? [ship, tug] : [ship];
        const before = ships.map(courseOf);
        for (const g of moving) {
            planet[g] -= step.moves[g];
            holder(g)[g] += step.moves[g];
        }
        if (step.target) {
            const [first, ...rest] = [...(step.via || []), { x: step.target.x, y: step.target.y }];
            Object.assign(flying, { targetx: first.x, targety: first.y, waypoints: rest, warp: step.warp });
            // Ein Frachter mit eigenem Kurs und Tempo könnte sich losreißen.
            if (tug) Object.assign(ship, { targetx: ship.x, targety: ship.y, waypoints: [], warp: 0 });
        }
        if (tug && step.tow) Object.assign(tug, { mission: MISSION_TOW, mission1target: ship.id, mission2target: 0 });
        for (const s of ships) s.changed = 1;
        if (moving.length) planet.changed = 1;
        return {
            ship, tug, ships, planet: moving.length ? planet : null, moves: { ...step.moves }, before,
            after: ships.map(courseOf), hold: ships.map((s) => LOADS.map((g) => s[g])),
        };
    }

    // Nimmt applyStep zurück. Nur, solange an den Schiffen nichts weiter geändert wurde.
    function undoStep(record) {
        const { ship, tug, ships, planet, moves } = record;
        const same = (s, i) => sameCourse(courseOf(s), record.after[i]) && LOADS.every((g, k) => s[g] === record.hold[i][k]);
        if (!ships.every(same)) throw new Error("das Schiff wurde inzwischen geändert");
        for (const g of LOADS)
            if (planet && moves[g] < 0 && planet[g] < -moves[g]) throw new Error("auf dem Planeten ist zu wenig " + LOAD_NAMES[g]);
        for (const g of LOADS) {
            if (!planet || !moves[g]) continue;
            planet[g] += moves[g];
            (g === "neutronium" && tug ? tug : ship)[g] -= moves[g];
        }
        ships.forEach((s, i) => {
            Object.assign(s, record.before[i], { changed: 1 });
        });
        if (planet) planet.changed = 1;
    }

    const LOAD_NAMES = {
        clans: "Clans", supplies: "Supplies", duranium: "Duranium", tritanium: "Tritanium", molybdenum: "Molybdän",
        megacredits: "Megacredits", neutronium: "Neutronium",
    };

    // Für Tests in Node; im Browser gibt es kein "module".
    if (typeof module !== "undefined" && module.exports) {
        module.exports = { createPlanner, createTransport, firstStep, tugStep, applyStep, undoStep, DEFAULT_SETTINGS, GOALS };
        return;
    }

    // ====================================================================
    // Spiel-Adapter: die einzige Stelle, die den Client (vgap) anfasst.
    // Das ist interner Code, keine offizielle API. Fehlt nach einem Update
    // etwas, schaltet sich das Skript ab, statt falsch zu rechnen.
    // ====================================================================

    const RACE_HORWASP = 12;
    const isFn = (f) => typeof f === "function";

    const REQUIRED_FEATURES = [
        ["vgap.registerPlugin", () => isFn(vgap.registerPlugin)],
        ["vgap.myplanets", () => Array.isArray(vgap.myplanets)],
        ["vgap.getStarbase", () => isFn(vgap.getStarbase)],
        ["vgap.colonistTaxChange / nativeTaxChange", () => isFn(vgap.colonistTaxChange) && isFn(vgap.nativeTaxChange)],
        ["vgap.colonistTaxAmount / nativeTaxAmount", () => isFn(vgap.colonistTaxAmount) && isFn(vgap.nativeTaxAmount)],
        ["vgap.miningRate / maxBuilding", () => isFn(vgap.miningRate) && isFn(vgap.maxBuilding)],
        ["vgap.gameUsesSupplies", () => isFn(vgap.gameUsesSupplies)],
        ["vgap.pl.maxClans / totalTax / totalSuppliesOutput / bovinoidOutput / hasAmorphous / starbaseCosts", () =>
            !!vgap.pl && ["maxClans", "totalTax", "totalSuppliesOutput", "bovinoidOutput", "hasAmorphous", "starbaseCosts"]
                .every((name) => isFn(vgap.pl[name]))],
        ["vgap.pred.nextTurnPlanet", () => !!vgap.pred && isFn(vgap.pred.nextTurnPlanet)],
        ["vgap.map.selectPlanet / selectShip", () => !!vgap.map && isFn(vgap.map.selectPlanet) && isFn(vgap.map.selectShip)],
        ["vgap.myships / getHull / getEngine", () => Array.isArray(vgap.myships) && isFn(vgap.getHull) && isFn(vgap.getEngine)],
        ["vgap.getSphereDistance / getPath / getSpeed / getXV / getFuelUsage", () =>
            ["getSphereDistance", "getPath", "getSpeed", "getXV", "getFuelUsage"].every((name) => isFn(vgap[name]))],
        ["vgap.sh.freeCargo / getMass / isTowTarget", () =>
            !!vgap.sh && isFn(vgap.sh.freeCargo) && isFn(vgap.getMass) && isFn(vgap.isTowTarget)],
        ["vgap.deathPathSegment / allied / gameUsesWarpWells", () =>
            isFn(vgap.deathPathSegment) && isFn(vgap.allied) && isFn(vgap.gameUsesWarpWells)],
        ["vgap.map.draw / ctx / screenX / screenY", () =>
            isFn(vgap.map.draw) && isFn(vgap.map.screenX) && isFn(vgap.map.screenY) && !!vgap.map.ctx],
    ];

    const game = {
        loaded() {
            return typeof vgap !== "undefined" && !!vgap && isFn(vgap.registerPlugin);
        },
        ready() {
            return game.loaded() && !!vgap.map && !!vgap.player && vgap.player.id > 0 && Array.isArray(vgap.myplanets);
        },
        missingFeatures() {
            return REQUIRED_FEATURES.filter(([, test]) => {
                try {
                    return !test();
                } catch (e) {
                    return true;
                }
            }).map(([name]) => name);
        },
        inHistory() {
            return !!vgap.inHistory;
        },
        isHorwasp() {
            return vgap.player.raceid === RACE_HORWASP;
        },
        // Kopien am Kartenrand (Sphere) haben negative Ids.
        planets() {
            return vgap.myplanets.filter((p) => p.id > 0);
        },
        selectPlanet(id) {
            vgap.map.selectPlanet(id);
        },
        selectShip(id) {
            vgap.map.selectShip(id);
        },
        gameId() {
            return (vgap.game && vgap.game.id) || 0;
        },
        nearestName(point) {
            const p = vgap.planets.find((q) => vgap.getSphereDistance(q.x, q.y, point.x, point.y) <= 3);
            return p ? p.id + " " + p.name : "(" + point.x + ", " + point.y + ")";
        },
        redraw() {
            vgap.map.draw();
        },
        context() {
            return vgap.map.ctx;
        },
        toScreen(point) {
            return { x: vgap.map.screenX(point.x), y: vgap.map.screenY(point.y) };
        },
        registerPlugin(hooks, name) {
            vgap.registerPlugin(hooks, name);
        },

        turn() {
            return (vgap.settings && vgap.settings.turn) || 0;
        },

        // ---------- Übernehmen ----------

        // Warum gerade nichts geändert werden darf, sonst null.
        lockedBecause() {
            if (vgap.inHistory || vgap.inFuture) return "Es ist nicht der aktuelle Zug offen";
            if (vgap.readOnly || vgap.isAdminView || vgap.isMentorView || vgap.editmode) return "Das Spiel ist nur zum Ansehen offen";
            if (!isFn(vgap.isGameFinished) || !isFn(vgap.save) || !isFn(vgap.loadWaypoints) || !isFn(vgap.planetAt) || !isFn(vgap.isTowTarget))
                return "Der Planets.nu-Client hat sich geändert";
            try {
                if (vgap.isGameFinished()) return "Das Spiel ist beendet";
            } catch (e) {
                return "Der Spielstand ist noch nicht vollständig geladen";
            }
            if (vgap.settings.isacademy) return "In Academy-Spielen gelten andere Regeln";
            return null;
        },

        // Führt den Schritt aus und gibt den Eintrag fürs Rückgängigmachen zurück.
        apply(step) {
            const ship = vgap.myships.find((s) => s.id === step.ship);
            if (!ship) throw new Error("Schiff nicht gefunden");
            if (vgap.transferScreenOpen) throw new Error("erst das Fenster zum Umladen schließen");
            if (MISSIONS_THAT_STEER.includes(ship.mission)) throw new Error("der Auftrag des Schiffs bestimmt seinen Kurs, erst den Auftrag ändern");
            let tug = vgap.isTowTarget(ship.id) || null;
            if (step.tow) {
                if (tug) throw new Error("das Schiff wird schon geschleppt");
                tug = vgap.myships.find((s) => s.id === step.tug) || null;
                if (tug && tug.mission === MISSION_TOW && tug.mission1target > 0) throw new Error("der Schlepper zieht schon ein anderes Schiff");
            }
            if ((tug ? tug.id : 0) !== step.tug) throw new Error("der Schlepper des Schiffs ist ein anderer");
            if (tug && vgap.isTowTarget(tug.id)) throw new Error("der Schlepper wird selbst geschleppt");
            if ([ship, tug].some((s) => s && s.automation && s.automation.goal && s.automation.goal.goal > 0)) throw new Error("der Autopilot des Schiffs ist an");
            if (step.target) {
                let from = ship;
                for (const point of [...step.via, step.target]) {
                    const end = {};
                    vgap.getSphereDistance(from.x, from.y, point.x, point.y, end);
                    if (end.x !== point.x || end.y !== point.y) throw new Error("der Weg geht über den Kartenrand, bitte selbst setzen");
                    from = point;
                }
            }
            const planet = step.planet ? vgap.myplanets.find((p) => p.id === step.planet) : null;
            const record = applyStep(ship, planet, step, { room: vgap.sh.freeCargo(ship), tank: vgap.getHull((tug || ship).hullid).fueltank }, tug);
            game.refreshScreens(record);
            return record;
        },
        undo(record) {
            if (vgap.transferScreenOpen) throw new Error("erst das Fenster zum Umladen schließen");
            undoStep(record);
            game.refreshScreens(record);
        },
        refreshScreens({ ships, planet }) {
            try {
                vgap.loadWaypoints();
                if (vgap.shipScreenOpen && ships.includes(vgap.shipScreen.ship)) vgap.shipScreen.refresh();
                if (planet && vgap.planetScreenOpen && vgap.planetScreen.planet === planet) vgap.planetScreen.refresh();
            } catch (e) {
                console.warn("[" + PLUGIN_NAME + "] Anzeige nicht aufgefrischt", e);
            }
        },

        // Speichert wie der Client. done(null) bei Erfolg, sonst done(Grund).
        save({ ships, planet }, done) {
            const attempt = (again) => {
                let result;
                try {
                    result = send(again);
                } catch (e) {
                    return done("Fehler im Client: " + e.message);
                }
                if (!result || result.wontSave) done("der Client speichert gerade nicht");
                else if (result.ok) done(null);
            };
            const send = (again) =>
                vgap.save(() => {
                    // Lief schon ein Speichern, war diese Änderung noch nicht dabei.
                    if (again && (ships.some((s) => s.changed === 1) || (planet && planet.changed === 1))) attempt(false);
                    else done(null);
                }, (error) => done(String(error)));
            attempt(true);
        },

        // Eigene Schiffe mit doppeltem Tempo (BR4, BR5, Meteor), die schleppen
        // können. busy: Grund, warum es gerade nicht geht.
        tugs() {
            const list = [];
            for (const s of vgap.myships) {
                if (!(s.id > 0) || !(vgap.getSpeed(1, s.hullid) > 1)) continue;
                const hull = vgap.getHull(s.hullid);
                if (!hull || !(hull.engines > 1)) continue;
                const warp = bestWarp(s);
                const route = s.warp > 0 ? vgap.getPath(s).map((part) => ({ x: part.x2, y: part.y2 })) : [];
                const target = s.mission === MISSION_TOW && s.mission1target > 0 ? s.mission1target : 0;
                const busy = target ? "schleppt Schiff " + target
                    : MISSIONS_THAT_STEER.includes(s.mission) && s.mission !== MISSION_TOW ? "hat einen Auftrag, der den Kurs bestimmt"
                        : vgap.isTowTarget(s.id) ? "wird geschleppt"
                            : s.automation && s.automation.goal && s.automation.goal.goal > 0 ? "Autopilot ist an"
                                : warp === 0 ? "kein Antrieb" : null;
                list.push({
                    id: s.id, name: s.name || hull.name, hull: hull.name, x: s.x, y: s.y, raw: s, busy, route, warp,
                    speed: vgap.getSpeed(warp, s.hullid), currentSpeed: vgap.getSpeed(s.warp, s.hullid), fuel: s.neutronium, tank: hull.fueltank,
                    hold: Object.fromEntries(GOODS.map((g) => [g, Math.max(0, s[g] || 0)])),
                });
            }
            return list;
        },

        // Eigene Frachter: unbewaffnet, auf Wunsch auch andere Schiffe.
        freighters(armedToo, skipped) {
            const list = [];
            for (const s of vgap.myships) {
                if (!(s.id > 0)) continue;
                const hull = vgap.getHull(s.hullid);
                if (!hull || !(hull.cargo >= 20) || CONVERTER_HULLS.includes(s.hullid)) continue;
                if (!armedToo && (hull.beams > 0 || hull.launchers > 0 || hull.fighterbays > 0)) continue;
                if (s.mission === MISSION_TOW && s.mission1target > 0) continue;
                // Im Schlepp zählen Antrieb, Tank und Kurs des Schleppers. Schleppen
                // können nur Schiffe mit mindestens zwei Triebwerken.
                let tug = vgap.isTowTarget(s.id);
                if (tug && !(vgap.getHull(tug.hullid).engines > 1)) tug = null;
                const f = tug || s;
                const flyingHull = vgap.getHull(f.hullid);
                const warp = bestWarp(f);
                list.push({
                    id: s.id, name: s.name || hull.name, hull: hull.name, x: s.x, y: s.y,
                    tug: tug && { id: tug.id, name: tug.name || flyingHull.name, hull: flyingHull.name, raw: tug },
                    warp, speed: warp > 0 ? vgap.getSpeed(warp, f.hullid) : 0, currentSpeed: vgap.getSpeed(f.warp, f.hullid),
                    route: f.warp > 0 ? vgap.getPath(f).map((part) => ({ x: part.x2, y: part.y2 })) : [],
                    fuel: f.neutronium, tank: flyingHull.fueltank, room: Math.max(0, vgap.sh.freeCargo(s)),
                    hold: Object.fromEntries(GOODS.map((g) => [g, Math.max(0, s[g] || 0)])),
                    skip: skipped.has(s.id), raw: s,
                });
            }
            return list;
        },
    };

    const MISSIONS_THAT_STEER = [5, 6, 7, 20]; // Landen, Schleppen, Abfangen, getarnt Abfangen
    const CONVERTER_HULLS = [104, 105]; // Raffinerie und Merlin wandeln ihre Fracht um

    // Höchster Warp, den der Antrieb noch sparsam fliegt (Verbrauchswert nahe
    // Warp² x 100).
    function bestWarp(ship) {
        const engine = vgap.getEngine(ship.engineid);
        if (!engine) return 0;
        for (let warp = 9; warp > 1; warp--) if (vgap.getXV(engine, warp) <= warp * warp * 100 * 1.2) return warp;
        return 1;
    }

    // Abstand eines Punkts von der Strecke a-b.
    function distanceToLine(p, a, b) {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const t = dx || dy ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy), 0, 1) : 0;
        return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
    }

    const travel = {
        distance: (a, b) => vgap.getSphereDistance(a.x, a.y, b.x, b.y),
        // Der Warpschacht zieht Schiffe bis 3 Lichtjahre Abstand an. 2 lässt Luft für Rundung.
        wellRadius: (place) => (vgap.gameUsesWarpWells() && !((place.planet || place.row.planet).debrisdisk > 0) ? 2 : 0),
        wellAt: (point) => {
            const planet = vgap.planetAt(point.x, point.y);
            return planet ? travel.wellRadius({ planet }) : 0;
        },
        get sphere() {
            return !!vgap.settings.sphere;
        },
        // Planeten, an denen ein Schiff für Scanner verborgen ist. Der Besitzer
        // des Planeten sieht es und jeder, der selbst ein Schiff dort hat.
        // Deshalb keine fremden Planeten und keine mit bekannten fremden Schiffen.
        stopovers() {
            const friend = (id) => !id || id === vgap.player.id || vgap.allied(id);
            const watched = new Set(vgap.ships.filter((s) => !friend(s.ownerid)).map((s) => s.x + "," + s.y));
            return vgap.planets
                .filter((p) => p.id > 0 && !(p.debrisdisk > 0) && friend(p.ownerid) && !watched.has(p.x + "," + p.y))
                .map((p) => ({ id: p.id, name: p.name, x: p.x, y: p.y, planet: p }));
        },
        captureRadius: (place) => (travel.wellRadius(place) ? 3 : 0),
        fuelUse(ship, goods, fuel, distance) {
            if (!(distance > 0)) return 0;
            const plain = { mission: 0, mission1target: 0, friendlycode: "", warp: ship.warp };
            const copy = { ...ship.raw, ...plain };
            for (const g of GOODS) copy[g] = goods[g];
            if (ship.tug) {
                // Der Schlepper verbraucht für beide Massen. Clans wiegen 1 kt,
                // deshalb steckt die Masse des Frachters hier in ihnen.
                const tug = { ...ship.tug.raw, ...plain, neutronium: fuel };
                tug.clans += vgap.getMass(copy, true);
                return vgap.getFuelUsage(0, 0, distance, 0, tug);
            }
            copy.neutronium = fuel;
            return vgap.getFuelUsage(0, 0, distance, 0, copy);
        },
        // "deadly": Sternhaufen, Schwarzes Loch, Trümmerfeld. "mines": bekanntes fremdes Minenfeld.
        danger(ship, a, b) {
            const end = {};
            vgap.getSphereDistance(a.x, a.y, b.x, b.y, end); // am Kartenrand der kürzere Weg
            const to = Number.isFinite(end.x) ? end : b;
            if (vgap.deathPathSegment(vgap.getHull(ship.raw.hullid), a.x, a.y, to.x, to.y)) return "deadly";
            // Durch ein Trümmerfeld lässt sich gar nichts schleppen.
            if (ship.tug && (vgap.debrisdisks || []).some((d) => distanceToLine(d, a, to) <= d.debrisdisk + 1)) return "deadly";
            const mines = (vgap.minefields || []).some((m) => m.ownerid !== vgap.player.id && m.units !== 0 &&
                !vgap.allied(m.ownerid) && distanceToLine(m, a, to) < m.radius);
            return mines ? "mines" : null;
        },
    };

    const formulas = {
        copy: (p) => ({ ...p }),
        colonistTaxChange: (p) => vgap.colonistTaxChange(p),
        nativeTaxChange: (p) => vgap.nativeTaxChange(p),
        colonistTax: (p) => vgap.colonistTaxAmount(p),
        nativeTax: (p) => vgap.nativeTaxAmount(p),
        totalTax: (p) => vgap.pl.totalTax(p),
        nextTurn: (p) => vgap.pred.nextTurnPlanet(p),
        maxBuilding: (clans, base) => vgap.maxBuilding({ clans }, base),
        miningRate: (p, density, mines) => vgap.miningRate(p, density, mines),
        suppliesOutput: (p) => vgap.pl.totalSuppliesOutput(p),
        bovinoidOutput: (p) => vgap.pl.bovinoidOutput(p),
        maxClans: (p) => vgap.pl.maxClans(p),
        isAmorphous: (p) => vgap.pl.hasAmorphous(p),
        hasStarbase: (p) => !!vgap.getStarbase(p.id) || !!p.buildingstarbase,
        starbaseCosts: (p) => vgap.pl.starbaseCosts(p),
        usesSupplies: () => vgap.gameUsesSupplies(),
    };

    // ---------- Einstellungen ----------

    const NUMBER_SETTINGS = [
        ["horizon", "Steuerplan über Züge", 5, 40],
        ["selfHelpTurns", "Selbsthilfe: Züge ohne Lieferung", 0, 10],
        ["happinessFloor", "Zufriedenheit nie unter", 40, 100],
        ["minLoad", "Mengen erst zeigen ab", 1, 500],
        ["baseReserve", "MC-Reserve je Sternenbasis", 0, 100000],
        ["planTurns", "Touren beginnen bis Zug +", 0, 20],
    ];

    const FLAG_SETTINGS = [
        ["armedToo", "Auch bewaffnete Schiffe als Frachter einplanen"],
        ["drawLines", "Touren auf der Karte zeichnen"],
    ];

    function loadSettings() {
        const merged = { ...DEFAULT_SETTINGS };
        try {
            const stored = JSON.parse(localStorage.getItem(STORAGE_PREFIX + "settings")) || {};
            if (Object.prototype.hasOwnProperty.call(GOALS, stored.goal)) merged.goal = stored.goal;
            if (Object.prototype.hasOwnProperty.call(ROUTES, stored.safety)) merged.safety = stored.safety;
            for (const [key] of FLAG_SETTINGS) if (typeof stored[key] === "boolean") merged[key] = stored[key];
            for (const [key, , min, max] of NUMBER_SETTINGS)
                if (Number.isFinite(stored[key])) merged[key] = clamp(Math.round(stored[key]), min, max);
        } catch (e) {
            // unlesbar oder gesperrt: Vorgaben
        }
        return merged;
    }

    function saveSettings() {
        try {
            localStorage.setItem(STORAGE_PREFIX + "settings", JSON.stringify(settings));
        } catch (e) {
            // Speicher voll oder gesperrt: gilt dann nur für diese Sitzung
        }
    }

    let settings = loadSettings();
    let compatible = true;
    let panel = null;
    let view = "planets"; // oder "tours"
    let current = null; // letzte Rechnung: { result, tours }
    const opened = new Set(); // aufgeklappte Planeten

    // ---------- Übernehmen ----------

    let undoable = []; // Einträge von game.apply, nur für diesen Zug
    let notice = null; // { text, error, record }: letzte Übernahme

    // Der Überschuss an Clans ist das, was in einem Zug nachwächst. Nach dem
    // Einladen käme er in der nächsten Rechnung gleich noch einmal heraus,
    // deshalb wird je Zug gemerkt, was schon weg ist.
    const loadedKey = () => STORAGE_PREFIX + "loaded:" + game.gameId();
    function loadedClans() {
        try {
            const stored = JSON.parse(localStorage.getItem(loadedKey()));
            return stored && stored.turn === game.turn() && stored.clans ? stored.clans : {};
        } catch (e) {
            return {};
        }
    }
    function noteLoadedClans(record, sign) {
        const n = record.planet ? Math.max(0, record.moves.clans) : 0;
        if (!n) return;
        const clans = loadedClans();
        clans[record.planet.id] = Math.max(0, (clans[record.planet.id] || 0) + sign * n);
        try {
            localStorage.setItem(loadedKey(), JSON.stringify({ turn: game.turn(), clans }));
        } catch (e) {
            // Speicher voll oder gesperrt
        }
    }
    function deductLoadedClans(planner, result) {
        const clans = loadedClans();
        for (const row of result.rows) {
            const taken = Number(clans[row.planet.id]) || 0;
            if (!(taken > 0)) continue;
            const before = planner.analyse({ ...row.planet, clans: row.planet.clans + taken }).surplus.clans;
            const left = Math.min(row.surplus.clans, Math.max(0, before - taken));
            result.totals.surplus.clans = Math.max(0, (result.totals.surplus.clans || 0) - row.surplus.clans + left);
            row.surplus.clans = left;
        }
    }

    function saveAndReport(record, what) {
        const mine = { text: what + ", wird gespeichert …", error: false, record };
        notice = mine;
        renderResults();
        game.save(record, (error) => {
            if (notice !== mine) {
                if (error) console.warn("[" + PLUGIN_NAME + "] nicht gespeichert: " + error);
                return;
            }
            mine.error = !!error;
            mine.text = error ? what + ", aber NICHT gespeichert (" + error + "). Die Änderung steht nur in diesem Browser." : what + " und gespeichert.";
            if (panel.style.display === "block" && current) renderView();
        });
    }

    const nextStep = (state) => firstStep(state) || tugStep(state);

    function stepOf(shipId) {
        const state = current && current.tours && current.tours.states.find((s) => s.ship.id === shipId);
        return state ? nextStep(state) : null;
    }

    function applyTour(shipId) {
        const shown = JSON.stringify(stepOf(shipId));
        const locked = game.lockedBecause();
        const fail = (text) => {
            notice = { text: "Schiff " + shipId + ": " + text, error: true };
            renderView();
        };
        if (locked) return fail(locked + ". Nichts geändert.");
        // Neu rechnen: Übernommen wird nur, was auch angezeigt war.
        if (calculate() !== null) return void renderResults();
        const step = stepOf(shipId);
        if (!step || JSON.stringify(step) !== shown) return fail("Der Stand hat sich geändert, der Vorschlag ist neu gerechnet. Bitte noch einmal ansehen.");
        let record;
        try {
            record = game.apply(step);
        } catch (e) {
            return fail("Nichts geändert, " + e.message + ".");
        }
        record.card = shipId;
        undoable.push(record);
        noteLoadedClans(record, 1);
        saveAndReport(record, "Schiff " + shipId + " übernommen");
    }

    function undoTour(shipId) {
        const record = undoable.filter((u) => u.card === shipId).pop();
        if (!record) return;
        try {
            const locked = game.lockedBecause();
            if (locked) throw new Error(locked);
            game.undo(record);
        } catch (e) {
            notice = { text: "Schiff " + shipId + ": Nicht rückgängig gemacht, " + e.message + ".", error: true };
            return void renderView();
        }
        undoable.splice(undoable.indexOf(record), 1);
        noteLoadedClans(record, -1);
        saveAndReport(record, "Schiff " + shipId + " zurückgesetzt");
    }

    // Listen von Schiffen, je Spiel gemerkt: "skip" = nicht verplanen,
    // "tugs" = als Schlepper freigegeben.
    const listKey = (list) => STORAGE_PREFIX + list + ":" + game.gameId();
    function loadList(list) {
        try {
            const ids = JSON.parse(localStorage.getItem(listKey(list)));
            return new Set(Array.isArray(ids) ? ids.filter(Number.isInteger) : []);
        } catch (e) {
            return new Set();
        }
    }
    function toggleInList(list, id) {
        const ids = loadList(list);
        if (!ids.delete(id)) ids.add(id);
        try {
            localStorage.setItem(listKey(list), JSON.stringify([...ids]));
        } catch (e) {
            // Speicher voll oder gesperrt
        }
    }

    // ---------- Anzeige ----------

    const LABELS = {
        clans: "Clans", supplies: "Sup", megacredits: "MC",
        neutronium: "Neu", duranium: "Dur", tritanium: "Tri", molybdenum: "Mol",
    };
    const POLICY = {
        none: "nicht besteuern", steady: "Zufriedenheit halten", pulse: "bis 100 steigen lassen, dann kräftig",
    };

    function escapeHtml(value) {
        return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    }

    function amounts(values) {
        const parts = Object.keys(LABELS).filter((k) => values[k] > 0).map((k) => values[k] + " " + LABELS[k]);
        return parts.length ? parts.join(", ") : "–";
    }

    function actionsOf(row) {
        const p = row.planet;
        const list = [];
        if (row.build.factories) list.push("+" + row.build.factories + " Fabriken");
        if (row.build.mines) list.push("+" + row.build.mines + " Minen");
        if (row.tax.colonist !== p.colonisttaxrate) list.push("Kolonisten " + p.colonisttaxrate + " → " + row.tax.colonist + " %");
        if (p.nativeclans > 0 && row.tax.native !== p.nativetaxrate) list.push("Eingeborene " + p.nativetaxrate + " → " + row.tax.native + " %");
        return list;
    }

    const when = (turn) => (turn === 0 ? "jetzt" : turn === 1 ? "in 1 Zug" : "in " + turn + " Zügen");

    function rowHtml(row, deliveries) {
        const p = row.planet;
        const actions = actionsOf(row);
        const line = (label, text, cls) => "<div class='gp-line" + (cls ? " " + cls : "") + "'><b>" + label + "</b> " + escapeHtml(text) + "</div>";
        const has = (values) => Object.values(values).some((n) => n > 0);
        let html = "<div class='gp-planet' data-id='" + Number(p.id) + "'><div class='gp-head'>" +
            "<span class='gp-name' title='Auf der Karte zeigen'>" + escapeHtml(p.id + " " + (p.name || "")) + "</span>" +
            (row.gain ? "<span class='gp-gain' title='Mehrertrag je Zug (MC + Supplies + kt), wenn der Bedarf gedeckt ist'>+" + row.gain + "/Zug</span>" : "") +
            "<button class='gp-more' title='Einzelheiten'>" + (opened.has(p.id) ? "−" : "+") + "</button></div>";
        for (const b of row.brakes.slice(0, opened.has(p.id) ? undefined : 1)) html += line("Bremse", b.text, "gp-" + b.kind);
        if (has(row.need)) html += line("Fehlt", amounts(row.need), "gp-need");
        if (has(row.surplus)) html += line("Übrig", amounts(row.surplus), "gp-surplus");
        for (const d of deliveries.filter((d) => d.planet === p.id))
            html += line(d.planned ? "Geplant" : "Unterwegs", amounts(d.goods) + " mit Schiff " + d.ship + ", " + when(d.turn));
        if (actions.length) html += line("Vorschlag", actions.join(", "));
        if (opened.has(p.id)) {
            html += line("Clans", p.clans + " (Wachstum ohne Steuer +" + row.growth + "), Ziel " + row.target.clans + ", Klima trägt " + row.target.capacity);
            html += line("Steuerplan", "Kolonisten: " + POLICY[row.tax.colonistPolicy] +
                (p.nativeclans > 0 ? "; Eingeborene: " + POLICY[row.tax.nativePolicy] : "") + "; im Schnitt " + row.tax.average + " MC/Zug");
            html += line("Danach noch zu bauen", row.missing.factories + " Fabriken, " + row.missing.mines + " lohnende Minen");
            if (row.base) html += line("Bis zur Sternenbasis", amounts(row.base));
        }
        return html + "</div>";
    }

    // Rechnet neu. Gibt einen Hinweistext zurück, wenn es nichts zu rechnen gibt.
    function calculate() {
        current = null;
        if (!compatible) return "";
        if (!game.ready()) return "Erst ein Spiel öffnen.";
        if (game.inHistory()) return "Ein vergangener Zug ist offen. Die Planung gilt nur für den aktuellen Zug.";
        if (game.isHorwasp()) return "Die Horwasp wirtschaften anders (keine Steuern, Fabriken und Minen). Dafür rechnet das Skript nicht.";
        const planner = createPlanner(formulas, settings);
        const result = planner.analyseAll(game.planets());
        deductLoadedClans(planner, result);
        for (const f of result.failed) console.warn("[" + PLUGIN_NAME + "] Planet " + f.planet.id, f.error);
        let tours = null;
        try {
            const released = loadList("tugs");
            const tugs = game.tugs().map((tug) => ({ ...tug, released: released.has(tug.id) }));
            const usable = tugs.filter((tug) => tug.released && !tug.busy);
            // Freigegebene Schlepper fahren nicht nebenher als Frachter.
            const ships = game.freighters(settings.armedToo, loadList("skip")).filter((ship) => !usable.some((tug) => tug.id === ship.id));
            tours = { ...createTransport(travel, settings).plan(result.rows, ships, usable), tugs };
        } catch (e) {
            console.warn("[" + PLUGIN_NAME + "] Tourenplanung", e);
        }
        current = { result, tours };
        return null;
    }

    let message = ""; // Hinweis statt Ergebnis
    function renderResults() {
        message = calculate();
        renderView();
    }

    function renderView() {
        const box = panel.querySelector("#gp-results");
        for (const button of panel.querySelectorAll("[data-view]")) button.classList.toggle("gp-active", button.getAttribute("data-view") === view);
        if (message !== null) box.innerHTML = message ? "<div class='gp-empty'>" + escapeHtml(message) + "</div>" : "";
        else box.innerHTML = view === "tours" ? toursHtml() : planetsHtml();
        if (compatible && game.ready()) game.redraw();
    }

    function planetsHtml() {
        const { rows, totals, nextBase, failed } = current.result;
        const deliveries = current.tours ? current.tours.incoming : [];
        const needy = rows.filter((r) => r.gain > 0 || r.brakes.some((b) => b.kind === "danger" || b.kind === "happy") ||
            Object.values(r.need).some((n) => n > 0));
        const rest = rows.filter((r) => !needy.includes(r));

        let html = "<div class='gp-total'><div><b>Fehlt insgesamt</b> " + escapeHtml(amounts(totals.need)) + "</div>" +
            "<div><b>Übrig insgesamt</b> " + escapeHtml(amounts(totals.surplus)) + "</div>";
        if (nextBase)
            html += "<div><b>Nächste Sternenbasis</b> " + escapeHtml(nextBase.planet.id + " " + nextBase.planet.name + ", fehlt: " + amounts(nextBase.base)) + "</div>";
        html += "</div>";
        const group = (title, list) => (list.length ? "<div class='gp-title'>" + title + " (" + list.length + ")</div>" +
            list.map((r) => rowHtml(r, deliveries)).join("") : "");
        html += group("Braucht etwas", needy) + group("Läuft", rest);
        if (!rows.length && !failed.length) html += "<div class='gp-empty'>Keine eigenen Planeten.</div>";
        if (failed.length)
            html += "<div class='gp-failed'>Nicht berechnet: " + escapeHtml(failed.map((f) => f.planet.id).join(", ")) + " (siehe Browser-Konsole).</div>";
        return html;
    }

    // ---------- Touren ----------

    const placeName = (place) => place.id + " " + (place.name || "");

    function tourHtml(state, tour, index) {
        const fuelAt = (place) => {
            const found = tour.refuel.list.find((f) => f.place === place);
            return found ? found.amount + " Neu tanken" + (state.ship.tug ? " (Schiff " + state.ship.tug.id + ")" : "") : "";
        };
        const step = (turn, text) => "<div class='gp-step'><b>" + (turn === 0 ? "Jetzt" : "Zug +" + turn) + "</b> " + escapeHtml(text) + "</div>";
        const has = (goods) => GOODS.some((g) => goods[g] > 0);
        const flight = (hop, place) => " → Warp " + state.ship.warp + " nach " + placeName(place) + " (" + Math.round(hop.distance) + " Lj" +
            (hop.via.length ? ", Halt an " + hop.via.map((p) => p.id).join(", ") : "") + ")";
        let html = "";
        let turn = tour.begin;
        let doing = [];
        let where = tour.from.place;
        const start = tour.pickup || where;
        if (where && where !== start) doing.push(fuelAt(where));
        if (tour.pickup && tour.approach.distance > 0) {
            html += step(turn, doing.filter(Boolean).join(", ") + flight(tour.approach, tour.pickup));
            turn = tour.start;
            doing = [];
        }
        where = start;
        if (tour.unloaded) doing.push("bei " + placeName(tour.pickup) + " ausladen: " + amounts(tour.unloaded));
        if (has(tour.loaded)) doing.push("bei " + placeName(tour.pickup) + " laden: " + amounts(tour.loaded));
        else doing.push("Fracht an Bord ausliefern");
        if (where) doing.push(fuelAt(where));
        for (const stop of tour.stops) {
            if (stop.leg.distance > 0) {
                html += step(turn, doing.filter(Boolean).join(", ") + flight(stop.leg, stop.place));
                doing = [];
            }
            turn = stop.turn;
            doing.push("bei " + placeName(stop.place) + " abladen: " + amounts(stop.goods));
        }
        html += step(turn, doing.filter(Boolean).join(", "));
        const last = tour.stops[tour.stops.length - 1];
        if (has(last.left)) html += "<div class='gp-step'><b>An Bord bleibt</b> " + escapeHtml(amounts(last.left)) + "</div>";
        const open = tour.stops.reduce((sum, stop) => sum + stop.leg.open, tour.approach.open);
        html += open ? "<div class='gp-step gp-need'>Im Raum sichtbar: " + (open === 1 ? "1 Zug" : open + " Züge") + "</div>"
            : "<div class='gp-step gp-surplus'>Jeden Zug an einem Planeten</div>";
        if (tour.mines) html += "<div class='gp-step gp-danger'>Führt durch ein fremdes Minenfeld</div>";
        const button = index === 0 && nextStep(state) && !game.lockedBecause()
            ? "<button class='gp-apply' title='Führt nur den Schritt „Jetzt“ aus: umladen, tanken, Ziel und Warp setzen'>Übernehmen</button>" : "";
        return "<div class='gp-tour" + (index ? " gp-later" : "") + "'>" +
            (index ? "<div class='gp-step'><b>" + (index + 1) + ". Tour</b></div>" : "") + html + button + "</div>";
    }

    function shipHtml(state) {
        const s = state.ship;
        let html = "<div class='gp-planet' data-ship='" + Number(s.id) + "'><div class='gp-head'>" +
            "<span class='gp-name' title='Auf der Karte zeigen'>" + escapeHtml("Schiff " + s.id + " " + s.name) + "</span>" +
            (state.tours.length ? "<span class='gp-gain' title='Geschätzter Nutzen der ersten Tour je Flugzug, in MC'>" +
                Math.round(state.tours[0].score) + "/Zug</span>" : "") +
            (undoable.some((u) => u.card === s.id) ? "<button class='gp-undo'>rückgängig</button>" : "") +
            "<button class='gp-skip'>" + (s.skip ? "einplanen" : "auslassen") + "</button></div>";
        const { pairing } = state;
        if (pairing) {
            const name = "Schiff " + s.tug.id + " " + s.tug.name;
            html += "<div class='gp-step gp-tow'><b>Vorschlag: ziehen lassen von</b> " + escapeHtml(name) + ", " + Math.round(s.speed) + " Lj je Zug</div>";
            if (pairing.leg)
                html += "<div class='gp-step'><b>Jetzt</b> " + escapeHtml("Schiff " + s.tug.id + ": " + (pairing.amount ? pairing.amount + " Neu tanken, " : "") +
                    "Warp " + pairing.tug.warp + " nach " + placeName(pairing.to) + " (" + Math.round(pairing.leg.distance) + " Lj" +
                    (pairing.leg.via.length ? ", Halt an " + pairing.leg.via.map((p) => p.id).join(", ") : "") + ")") +
                    (pairing.leg.open ? ", <span class='gp-need'>im Raum sichtbar: " + pairing.leg.open + "</span>" : "") + "</div>";
            if (pairing.arrival)
                html += "<div class='gp-step'><b>Treffen</b> " + when(state.tours[0].begin) + (state.heading ? "" : ", der Frachter wartet") + "</div>";
        } else if (s.tug)
            html += "<div class='gp-step'><b>Gezogen von</b> " + escapeHtml("Schiff " + s.tug.id + " " + s.tug.name) + ", " + Math.round(s.speed) + " Lj je Zug</div>";
        if (state.heading) {
            const goods = state.heading.goods;
            html += "<div class='gp-step'><b>Unterwegs</b> nach " +
                escapeHtml(state.heading.place ? placeName(state.heading.place) : game.nearestName(state.heading.point)) + ", Ankunft " + when(state.heading.turn) +
                (goods && GOODS.some((g) => goods[g] > 0) ? ", bringt " + escapeHtml(amounts(goods)) : "") + "</div>";
        }
        html += state.tours.map((tour, i) => tourHtml(state, tour, i)).join("");
        if (state.reason && !state.tours.length) html += "<div class='gp-step gp-empty'>" + escapeHtml(state.reason) + "</div>";
        return html + "</div>";
    }

    function tugsHtml(states) {
        const { tugs } = current.tours;
        if (!tugs.length) return "";
        const line = (tug) => {
            const job = states.find((s) => s.pairing && s.pairing.tug.id === tug.id);
            const status = tug.busy || (!tug.released ? "nicht freigegeben" : job ? "vorgeschlagen für Schiff " + job.ship.id
                : tug.route.length ? "unterwegs" : "frei, bringt gerade keiner Tour genug");
            return "<div class='gp-planet' data-ship='" + Number(tug.id) + "'><div class='gp-head'><span class='gp-name' title='Auf der Karte zeigen'>" +
                escapeHtml("Schiff " + tug.id + " " + tug.name) + "</span><button class='gp-release'>" + (tug.released ? "sperren" : "freigeben") +
                "</button></div><div class='gp-step gp-empty'>" + escapeHtml(status) + "</div></div>";
        };
        return "<div class='gp-title'>Schlepper (" + tugs.length + ")</div>" + tugs.map(line).join("");
    }

    function toursHtml() {
        if (!current.tours) return "<div class='gp-failed'>Die Tourenplanung ist fehlgeschlagen (siehe Browser-Konsole).</div>";
        const { states, uncovered } = current.tours;
        if (!states.length) return "<div class='gp-empty'>Keine Frachter. Bewaffnete Schiffe lassen sich in den Einstellungen dazunehmen.</div>";
        const now = states.filter((s) => s.tours.length && (s.tours[0].begin === 0 || tugStep(s)));
        const later = states.filter((s) => s.tours.length && !now.includes(s));
        const none = states.filter((s) => !s.tours.length);
        const byScore = (a, b) => b.tours[0].score - a.tours[0].score;
        const group = (title, list) => (list.length ? "<div class='gp-title'>" + title + " (" + list.length + ")</div>" + list.map(shipHtml).join("") : "");
        const locked = game.lockedBecause();
        return (notice ? "<div class='gp-notice" + (notice.error ? " gp-danger" : "") + "'>" + escapeHtml(notice.text) + "</div>" : "") +
            (locked ? "<div class='gp-empty'>Übernehmen geht hier nicht: " + escapeHtml(locked) + ".</div>" : "") +
            "<div class='gp-total'><b>Bleibt offen</b> " + escapeHtml(amounts(uncovered)) + "</div>" +
            (current.tours.tugs.length && !current.tours.tugs.some((t) => t.released)
                ? "<div class='gp-empty'>Mögliche Schlepper: " + current.tours.tugs.length + ", noch keiner freigegeben (ganz unten).</div>" : "") +
            group("Diesen Zug losschicken", now.sort(byScore)) + group("Nach der Ankunft", later.sort((a, b) => a.tours[0].begin - b.tours[0].begin)) +
            group("Ohne Tour", none) + tugsHtml(states);
    }

    // Erste Tour kräftig, weitere blass; Leerflüge gestrichelt.
    function drawTours() {
        if (!compatible || !settings.drawLines || !current || !current.tours || view !== "tours" || !game.ready() || game.inHistory()) return;
        const ctx = game.context();
        ctx.save();
        ctx.lineWidth = 2;
        const line = (a, b, dashed) => {
            const from = game.toScreen(a);
            const to = game.toScreen(b);
            const length = Math.hypot(to.x - from.x, to.y - from.y);
            if (!(length > 1)) return;
            ctx.setLineDash(dashed ? [6, 5] : []);
            ctx.beginPath();
            ctx.moveTo(from.x, from.y);
            ctx.lineTo(to.x, to.y);
            ctx.stroke();
            const angle = Math.atan2(to.y - from.y, to.x - from.x);
            const x = from.x + (to.x - from.x) * 0.55;
            const y = from.y + (to.y - from.y) * 0.55;
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.moveTo(x + 7 * Math.cos(angle), y + 7 * Math.sin(angle));
            ctx.lineTo(x + 6 * Math.cos(angle + 2.5), y + 6 * Math.sin(angle + 2.5));
            ctx.lineTo(x + 6 * Math.cos(angle - 2.5), y + 6 * Math.sin(angle - 2.5));
            ctx.closePath();
            ctx.fill();
        };
        for (const state of current.tours.states) {
            if (state.pairing && state.pairing.leg) { // Anflug des Schleppers
                ctx.globalAlpha = 0.95;
                ctx.strokeStyle = ctx.fillStyle = "#ffcc66";
                let from = state.pairing.tug;
                for (const point of [...state.pairing.leg.via, state.pairing.to]) {
                    line(from, point, true);
                    from = point;
                }
            }
            state.tours.forEach((tour, i) => {
                ctx.globalAlpha = i ? 0.35 : 0.95;
                ctx.strokeStyle = ctx.fillStyle = tour.mines ? "#ff7b7b" : "#7fdc8f";
                const path = (from, hop, to, dashed) => {
                    for (const point of [...hop.via, to]) {
                        line(from, point, dashed);
                        from = point;
                    }
                };
                if (tour.pickup) path(tour.from, tour.approach, tour.pickup, true);
                let from = tour.pickup || tour.from;
                for (const stop of tour.stops) {
                    path(from, stop.leg, stop.place, false);
                    from = stop.place;
                }
            });
        }
        ctx.restore();
    }

    function renderSettings() {
        panel.querySelector("#gp-goal").innerHTML = Object.entries(GOALS).map(([key, g]) =>
            "<option value='" + key + "'" + (key === settings.goal ? " selected" : "") + ">" + escapeHtml(g.label) + "</option>").join("");
        panel.querySelector("#gp-safety").innerHTML = Object.entries(ROUTES).map(([key, way]) =>
            "<option value='" + key + "'" + (key === settings.safety ? " selected" : "") + ">" + escapeHtml(way.label) + "</option>").join("");
        panel.querySelector("#gp-settings").innerHTML = NUMBER_SETTINGS.map(([key, label, min, max]) =>
            "<label>" + escapeHtml(label) + " <input type='number' min='" + min + "' max='" + max + "' data-setting='" + key +
            "' value='" + settings[key] + "'></label>").join("") + FLAG_SETTINGS.map(([key, label]) => "<label>" + escapeHtml(label) + " <input type='checkbox' data-flag='" + key + "'" +
            (settings[key] ? " checked" : "") + "></label>").join("") + "<button id='gp-defaults'>Vorgaben</button>";
    }

    // ---------- gemeinsame Knopfleiste ----------
    // Dieselbe Leiste wie in den Skripten von derblondehans (Minefields 10,
    // MS calc 20, Check turn 30, Turn tasks 40, Send Info 50). Id und
    // Ereignisnamen müssen gleich bleiben.

    const BUTTON_BAR_ID = "planets-addon-bar";
    const PANEL_OPEN_EVENT = "planets-addon-panel-open";
    const GAME_EXIT_EVENT = "planets-addon-game-exit";

    function addToButtonBar(button, order) {
        let bar = document.getElementById(BUTTON_BAR_ID);
        if (!bar) {
            bar = document.createElement("div");
            bar.id = BUTTON_BAR_ID;
            bar.style.cssText = "position: fixed; left: 10px; bottom: 10px; z-index: 10001; display: flex; gap: 8px; " +
                "align-items: flex-end; pointer-events: none;";
            document.body.appendChild(bar);
        }
        button.setAttribute("data-order", String(order));
        button.style.pointerEvents = "auto";
        const next = Array.from(bar.children).find((b) => Number(b.getAttribute("data-order")) > order);
        bar.insertBefore(button, next || null);
    }

    function prepareOpenPanel(panelElement, button) {
        const rect = button.getBoundingClientRect();
        const left = Math.min(rect.left, window.innerWidth - panelElement.offsetWidth - 10);
        if (rect.width > 0) panelElement.style.left = Math.max(0, Math.round(left)) + "px";
        document.dispatchEvent(new CustomEvent(PANEL_OPEN_EVENT, { detail: { id: panelElement.id } }));
    }

    function closeWhenOtherPanelOpens(panelElement, close) {
        document.addEventListener(PANEL_OPEN_EVENT, (e) => {
            if (e.detail && e.detail.id !== panelElement.id && panelElement.style.display === "block") close();
        });
    }

    // Der Client meldet das Verlassen eines Spiels nicht an Plugins. Das
    // erste Skript umhüllt vgap.continueExiting und sendet das Ereignis.
    function onGameExit(callback) {
        document.addEventListener(GAME_EXIT_EVENT, callback);
        if (!isFn(vgap.continueExiting) || vgap.continueExiting.planetsAddonWrapped) return;
        const original = vgap.continueExiting;
        const wrapped = function (...args) {
            try {
                return original.apply(this, args);
            } finally {
                document.dispatchEvent(new CustomEvent(GAME_EXIT_EVENT));
            }
        };
        wrapped.planetsAddonWrapped = true;
        vgap.continueExiting = wrapped;
    }

    // ---------- Panel ----------

    const CSS = `
#gp-toggle { padding: 6px 10px; background: #722f37; color: #fff; border: 1px solid #b5656f; border-radius: 4px;
  font: 13px sans-serif; cursor: pointer; display: none; }
#gp-panel { position: fixed; left: 10px; bottom: 46px; z-index: 10001; width: 470px; max-width: calc(100vw - 20px); max-height: 75vh;
  overflow-y: auto; box-sizing: border-box; background: rgba(20, 26, 38, 0.96); color: #dde; border: 1px solid #7fd4ff;
  border-radius: 4px; padding: 10px; font: 12px/1.45 sans-serif; text-align: left; display: none; }
#gp-panel button, #gp-panel select, #gp-panel input { background: #2b3850; color: #dde; border: 1px solid #556; border-radius: 3px;
  padding: 3px 8px; font: 12px sans-serif; width: auto; height: auto; margin: 0; }
#gp-panel button { cursor: pointer; }
#gp-panel b { color: #aab; font-weight: normal; }
#gp-panel .gp-bar { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
#gp-panel .gp-total { border: 1px solid #445; border-radius: 3px; padding: 6px; margin-bottom: 8px; }
#gp-panel .gp-title { font-weight: bold; margin: 8px 0 2px; color: #7fd4ff; }
#gp-panel .gp-planet { padding: 5px 4px; border-top: 1px solid #334; }
#gp-panel .gp-head { display: flex; align-items: center; gap: 8px; }
#gp-panel .gp-name { flex: 1; font-weight: bold; cursor: pointer; }
#gp-panel .gp-name:hover { text-decoration: underline; }
#gp-panel .gp-gain { color: #7fdc8f; }
#gp-panel .gp-more { padding: 0 7px; }
#gp-panel .gp-danger, #gp-panel .gp-failed { color: #ff7b7b; }
#gp-panel .gp-happy, #gp-panel .gp-need { color: #ffcc66; }
#gp-panel .gp-surplus { color: #7fdc8f; }
#gp-panel .gp-empty { color: #aab; }
#gp-panel .gp-active { border-color: #7fd4ff; color: #7fd4ff; }
#gp-panel .gp-tour { margin-top: 3px; }
#gp-panel .gp-tow { color: #ffcc66; }
#gp-panel .gp-apply { margin-top: 3px; border-color: #7fdc8f; color: #7fdc8f; }
#gp-panel .gp-notice { border: 1px solid #7fdc8f; border-radius: 3px; padding: 6px; margin-bottom: 8px; }
#gp-panel .gp-notice.gp-danger { border-color: #ff7b7b; }
#gp-panel .gp-later { opacity: 0.65; }
#gp-settings { display: none; border: 1px solid #445; border-radius: 3px; padding: 6px; margin-bottom: 8px; }
#gp-settings label { display: flex; justify-content: space-between; margin-bottom: 4px; }
#gp-settings input { width: 60px; }
#gp-compat { display: none; color: #ff7b7b; border: 1px solid #ff7b7b; border-radius: 3px; padding: 4px; margin-bottom: 8px; }
`;

    function createPanel() {
        const style = document.createElement("style");
        style.textContent = CSS;
        document.head.appendChild(style);

        const toggle = document.createElement("button");
        toggle.id = "gp-toggle";
        toggle.textContent = "Logistik";
        addToButtonBar(toggle, BUTTON_ORDER);

        panel = document.createElement("div");
        panel.id = "gp-panel";
        panel.innerHTML = "<div id='gp-compat'></div><div class='gp-bar'><button data-view='planets'>Planeten</button>" +
            "<button data-view='tours'>Touren</button></div><div class='gp-bar'><select id='gp-goal' title='Ziel der Planung'></select>" +
            "<select id='gp-safety' title='Frachterwege: Tempo gegen Sicherheit'></select>" +
            "<button id='gp-refresh'>Neu berechnen</button><button id='gp-settings-toggle'>Einstellungen</button>" +
            "<button id='gp-close'>Schließen</button></div><div id='gp-settings'></div><div id='gp-results'></div>";
        document.body.appendChild(panel);
        renderSettings();

        const close = () => (panel.style.display = "none");
        closeWhenOtherPanelOpens(panel, close);
        toggle.addEventListener("click", () => {
            if (panel.style.display === "block") return void close();
            panel.style.display = "block";
            prepareOpenPanel(panel, toggle);
            renderResults();
        });

        const change = () => {
            saveSettings();
            renderResults();
        };
        panel.addEventListener("change", (e) => {
            if (e.target.id === "gp-goal") {
                settings.goal = e.target.value;
                return change();
            }
            if (e.target.id === "gp-safety") {
                settings.safety = e.target.value;
                return change();
            }
            const flag = e.target.getAttribute("data-flag");
            if (FLAG_SETTINGS.some(([key]) => key === flag)) {
                settings[flag] = e.target.checked;
                return change();
            }
            const row = NUMBER_SETTINGS.find(([key]) => key === e.target.getAttribute("data-setting"));
            if (!row) return;
            const value = parseInt(e.target.value, 10);
            if (Number.isFinite(value)) settings[row[0]] = clamp(value, row[2], row[3]);
            e.target.value = settings[row[0]];
            change();
        });
        panel.addEventListener("click", (e) => {
            const id = e.target.id;
            if (id === "gp-refresh") {
                notice = null;
                return void renderResults();
            }
            if (id === "gp-close") return void close();
            if (id === "gp-settings-toggle") {
                const box = panel.querySelector("#gp-settings");
                box.style.display = box.style.display === "block" ? "none" : "block";
                return;
            }
            if (id === "gp-defaults") {
                settings = { ...DEFAULT_SETTINGS };
                renderSettings();
                return change();
            }
            const wanted = e.target.getAttribute("data-view");
            if (wanted) {
                view = wanted;
                panel.scrollTop = 0;
                return void renderView();
            }
            const item = e.target.closest(".gp-planet");
            if (!item || !compatible) return;
            const shipId = Number(item.getAttribute("data-ship"));
            if (shipId) {
                if (e.target.classList.contains("gp-skip")) {
                    toggleInList("skip", shipId);
                    renderResults();
                } else if (e.target.classList.contains("gp-release")) {
                    toggleInList("tugs", shipId);
                    renderResults();
                } else if (e.target.classList.contains("gp-apply")) {
                    applyTour(shipId);
                } else if (e.target.classList.contains("gp-undo")) {
                    undoTour(shipId);
                } else if (e.target.classList.contains("gp-name")) {
                    try {
                        game.selectShip(shipId);
                    } catch (err) {
                        console.warn("[" + PLUGIN_NAME + "] Schiff " + shipId + " nicht auswählbar", err);
                    }
                }
                return;
            }
            const planetId = Number(item.getAttribute("data-id"));
            if (e.target.classList.contains("gp-more")) {
                if (!opened.delete(planetId)) opened.add(planetId);
                renderResults();
            } else if (e.target.classList.contains("gp-name")) {
                try {
                    game.selectPlanet(planetId);
                } catch (err) {
                    console.warn("[" + PLUGIN_NAME + "] Planet " + planetId + " nicht auswählbar", err);
                }
            }
        });
        return toggle;
    }

    function checkCompatibility() {
        const missing = game.missingFeatures();
        compatible = missing.length === 0;
        const box = panel.querySelector("#gp-compat");
        box.style.display = compatible ? "none" : "block";
        box.textContent = compatible ? "" : "Der Planets.nu-Client hat sich geändert, die Planung ist aus. Es fehlt: " + missing.join(", ") + ".";
    }

    // ---------- Start ----------

    function init() {
        if (!game.loaded()) return void setTimeout(init, 500);
        const toggle = createPanel();
        const show = () => {
            if (!game.ready()) return;
            toggle.style.display = "block";
            checkCompatibility();
        };
        const hide = () => {
            toggle.style.display = "none";
            panel.style.display = "none";
        };
        const newTurn = () => {
            opened.clear();
            current = null; // die alten Touren gelten nicht mehr
            undoable = [];
            notice = null;
            show();
            if (panel.style.display === "block") renderResults();
        };
        const nothing = () => {};
        game.registerPlugin({
            processload: newTurn, loadmap: show, showmap: show, showdashboard: hide,
            loaddashboard: nothing, showsummary: nothing, draw: drawTours,
            loadplanet: nothing, loadstarbase: nothing, loadship: nothing,
        }, PLUGIN_NAME);
        onGameExit(hide);
        show(); // falls schon ein Spiel offen ist
    }

    init();
})();
