// ==UserScript==
// @name         Planets.nu - Growth Planner
// @namespace    planetsscripts
// @version      0.1.1
// @description  Zeigt pro Planet, was das Wachstum bremst, was fehlt, was übrig ist, und schlägt Steuern, Fabriken und Minen vor. Ändert nichts am Zug.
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
 * Stufe 1: Bedarfsliste. Das Skript liest nur. Es ändert, speichert und
 * sendet keine Spieldaten.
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
                megacredits: hasBase ? 0 : show(built.megacredits - credits),
            };
            // Eine Sternenbasis braucht ihre Mineralien und MC selbst.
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
            rows.sort((a, b) => DANGER_FIRST(b) - DANGER_FIRST(a) || b.gain - a.gain || a.planet.id - b.planet.id);
            const totals = { need: {}, surplus: {} };
            for (const r of rows)
                for (const part of ["need", "surplus"])
                    for (const [key, n] of Object.entries(r[part])) totals[part][key] = (totals[part][key] || 0) + n;
            return { rows, totals, nextBase, failed };
        }

        return { analyse, analyseAll, simulate, bestTaxPlan, buildPlan, usefulMines, targetClans };
    }

    // Für Tests in Node; im Browser gibt es kein "module".
    if (typeof module !== "undefined" && module.exports) {
        module.exports = { createPlanner, DEFAULT_SETTINGS, GOALS };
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
        ["vgap.map.selectPlanet", () => !!vgap.map && isFn(vgap.map.selectPlanet)],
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
        registerPlugin(hooks, name) {
            vgap.registerPlugin(hooks, name);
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
    ];

    function loadSettings() {
        const merged = { ...DEFAULT_SETTINGS };
        try {
            const stored = JSON.parse(localStorage.getItem(STORAGE_PREFIX + "settings")) || {};
            if (Object.prototype.hasOwnProperty.call(GOALS, stored.goal)) merged.goal = stored.goal;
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
    const opened = new Set(); // aufgeklappte Planeten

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

    function rowHtml(row) {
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

    function renderResults() {
        const box = panel.querySelector("#gp-results");
        const say = (text) => (box.innerHTML = "<div class='gp-empty'>" + escapeHtml(text) + "</div>");
        if (!compatible) return void (box.innerHTML = "");
        if (!game.ready()) return void say("Erst ein Spiel öffnen.");
        if (game.inHistory()) return void say("Ein vergangener Zug ist offen. Die Planung gilt nur für den aktuellen Zug.");
        if (game.isHorwasp()) return void say("Die Horwasp wirtschaften anders (keine Steuern, Fabriken und Minen). Dafür rechnet das Skript nicht.");

        const { rows, totals, nextBase, failed } = createPlanner(formulas, settings).analyseAll(game.planets());
        for (const f of failed) console.warn("[" + PLUGIN_NAME + "] Planet " + f.planet.id, f.error);
        const needy = rows.filter((r) => r.gain > 0 || r.brakes.some((b) => b.kind === "danger" || b.kind === "happy") ||
            Object.values(r.need).some((n) => n > 0));
        const rest = rows.filter((r) => !needy.includes(r));

        let html = "<div class='gp-total'><div><b>Fehlt insgesamt</b> " + escapeHtml(amounts(totals.need)) + "</div>" +
            "<div><b>Übrig insgesamt</b> " + escapeHtml(amounts(totals.surplus)) + "</div>";
        if (nextBase)
            html += "<div><b>Nächste Sternenbasis</b> " + escapeHtml(nextBase.planet.id + " " + nextBase.planet.name + ", fehlt: " + amounts(nextBase.base)) + "</div>";
        html += "</div>";
        const group = (title, list) => (list.length ? "<div class='gp-title'>" + title + " (" + list.length + ")</div>" + list.map(rowHtml).join("") : "");
        html += group("Braucht etwas", needy) + group("Läuft", rest);
        if (!rows.length && !failed.length) html += "<div class='gp-empty'>Keine eigenen Planeten.</div>";
        if (failed.length)
            html += "<div class='gp-failed'>Nicht berechnet: " + escapeHtml(failed.map((f) => f.planet.id).join(", ")) + " (siehe Browser-Konsole).</div>";
        box.innerHTML = html;
    }

    function renderSettings() {
        panel.querySelector("#gp-goal").innerHTML = Object.entries(GOALS).map(([key, g]) =>
            "<option value='" + key + "'" + (key === settings.goal ? " selected" : "") + ">" + escapeHtml(g.label) + "</option>").join("");
        panel.querySelector("#gp-settings").innerHTML = NUMBER_SETTINGS.map(([key, label, min, max]) =>
            "<label>" + escapeHtml(label) + " <input type='number' min='" + min + "' max='" + max + "' data-setting='" + key +
            "' value='" + settings[key] + "'></label>").join("") + "<button id='gp-defaults'>Vorgaben</button>";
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
#gp-toggle { padding: 6px 10px; background: #1d2533; color: #7fd4ff; border: 1px solid #7fd4ff; border-radius: 4px;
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
        toggle.textContent = "Wachstum";
        addToButtonBar(toggle, BUTTON_ORDER);

        panel = document.createElement("div");
        panel.id = "gp-panel";
        panel.innerHTML = "<div id='gp-compat'></div><div class='gp-bar'><select id='gp-goal' title='Ziel der Planung'></select>" +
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
            const row = NUMBER_SETTINGS.find(([key]) => key === e.target.getAttribute("data-setting"));
            if (!row) return;
            const value = parseInt(e.target.value, 10);
            if (Number.isFinite(value)) settings[row[0]] = clamp(value, row[2], row[3]);
            e.target.value = settings[row[0]];
            change();
        });
        panel.addEventListener("click", (e) => {
            const id = e.target.id;
            if (id === "gp-refresh") return void renderResults();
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
            const item = e.target.closest(".gp-planet");
            if (!item || !compatible) return;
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
            show();
            if (panel.style.display === "block") renderResults();
        };
        const nothing = () => {};
        game.registerPlugin({
            processload: newTurn, loadmap: show, showmap: show, showdashboard: hide,
            loaddashboard: nothing, showsummary: nothing, draw: nothing,
            loadplanet: nothing, loadstarbase: nothing, loadship: nothing,
        }, PLUGIN_NAME);
        onGameExit(hide);
        show(); // falls schon ein Spiel offen ist
    }

    init();
})();
