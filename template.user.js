// ==UserScript==
// @name         Planets.nu - Template Plugin
// @namespace    planetsscripts
// @version      0.1.0
// @description  Grundgerüst für ein Planets.nu-Plugin
// @include      https://planets.nu/*
// @include      https://play.planets.nu/*
// @include      https://test.planets.nu/*
// @include      https://mobile.planets.nu/*
// @grant        none
// ==/UserScript==

/*
 * Aufbau nach dem Muster etablierter Plugins (z. B. "Enemy Ship List",
 * "Idle Object Visualizer" auf greasyfork.org):
 *
 * - Der gesamte Plugin-Code steckt in wrapper(). Diese Funktion wird als
 *   <script> in die Seite eingefügt, damit sie Zugriff auf das globale
 *   Objekt "vgap" des Planets.nu-Clients hat.
 * - Das Plugin wird mit vgap.registerPlugin(objekt, "name") angemeldet.
 * - ALLE Hook-Methoden müssen vorhanden sein (auch leer), sonst wirft der
 *   Client Fehler.
 * - Innerhalb der Hooks nicht "this" verwenden, sondern
 *   vgap.plugins[PLUGIN_NAME].
 */

function wrapper() {
    var PLUGIN_NAME = "templatePlugin";
    var STORAGE_KEY = PLUGIN_NAME + ".settings";

    function self() {
        return vgap.plugins[PLUGIN_NAME];
    }

    var plugin = {

        /*************************************************************
         * Hooks (vom Client aufgerufen)
         *************************************************************/

        // Jedes Mal, wenn ein Zug geladen wird (auch über die Time Machine)
        processload: function () {
            var p = self();
            p.loadSettings();
            p.myShips = vgap.ships.filter(function (s) {
                return s.ownerid == vgap.player.id;
            });
            p.log("Runde " + vgap.game.turn + ": " + p.myShips.length + " eigene Schiffe");
        },

        // Dashboard wird nach dem Laden eines Zuges neu aufgebaut
        loaddashboard: function () {},

        // Wechsel von der Sternenkarte zum Dashboard
        showdashboard: function () {},

        // Rückkehr zur Hauptseite des Dashboards
        showsummary: function () {},

        // Einmalig beim Erzeugen der Karte: guter Ort für Kartenwerkzeuge
        loadmap: function () {
            vgap.map.addMapTool("Template", "ShowMinerals", function () {
                var p = self();
                p.settings.enabled = !p.settings.enabled;
                p.saveSettings();
                p.log("Plugin " + (p.settings.enabled ? "aktiviert" : "deaktiviert"));
                vgap.map.draw();
            });
        },

        // Wechsel vom Dashboard zur Sternenkarte
        showmap: function () {},

        // Bei jedem Klick/Ziehen auf der Sternenkarte
        draw: function () {
            if (!self().settings.enabled) return;
            // eigene Zeichnungen auf der Karte
        },

        // Planet / Sternenbasis / Schiff wurde ausgewählt
        loadplanet: function () {},
        loadstarbase: function () {},
        loadship: function () {},

        /*************************************************************
         * Eigene Variablen und Hilfsfunktionen
         *************************************************************/

        version: "0.1.0",
        myShips: [],
        settings: { enabled: true },

        loadSettings: function () {
            var stored = localStorage.getItem(STORAGE_KEY);
            if (stored) {
                try {
                    self().settings = JSON.parse(stored);
                } catch (e) {
                    self().log("Einstellungen konnten nicht gelesen werden: " + e);
                }
            }
        },

        saveSettings: function () {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(self().settings));
        },

        log: function (msg) {
            console.log("[" + PLUGIN_NAME + "] " + msg);
        }
    };

    vgap.registerPlugin(plugin, PLUGIN_NAME);
}

var script = document.createElement("script");
script.type = "application/javascript";
script.textContent = "(" + wrapper + ")();";
document.body.appendChild(script);
document.body.removeChild(script);
