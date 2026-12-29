# planetsscripts

Userscripts / Plugins für [Planets.nu](https://planets.nu).

## Installation

1. Browser-Erweiterung [Tampermonkey](https://www.tampermonkey.net/) installieren
   (Chrome, Edge, Firefox, Opera; Internet Explorer wird nicht unterstützt).
2. Die gewünschte `*.user.js`-Datei öffnen (auf GitHub „Raw“) – Tampermonkey bietet
   die Installation an. Alternativ in Tampermonkey ein neues Skript anlegen und den
   Inhalt einfügen.
3. Ein Spiel auf planets.nu öffnen bzw. neu laden.

## Growth Planner

`growth-planner.user.js` fügt unten links auf der Karte den Knopf **Logistik** hinzu. Er zeigt für
jeden eigenen Planeten, was das Wachstum bremst, was fehlt und was übrig ist, und schlägt Steuersätze,
Fabriken und Minen vor. Die Ansicht **Touren** verteilt den Überschuss mit den vorhandenen Frachtern.
Das Skript
**liest nur**. Einzige Ausnahme ist der Knopf **Übernehmen** an einer Tour (und **rückgängig**).

**[Installieren](https://raw.githubusercontent.com/FrankS68/planetsscripts/main/growth-planner.user.js)**: Mit Tampermonkey im Browser öffnet der Link die
Installationsseite. Neue Versionen holt Tampermonkey danach selbst. Beides klappt nur, solange dieses Repository
öffentlich ist. In Chrome muss bei Tampermonkey „Nutzerskripts zulassen“ eingeschaltet sein
(`chrome://extensions` → Details). Für ein Update muss `@version` im Skriptkopf erhöht werden.

- **Reihenfolge:** Planeten in Gefahr zuerst, dann nach Mehrertrag je Zug (MC + Supplies + kt Mineralien,
  1:1 gezählt), wenn der Bedarf gedeckt wäre.
- **Fehlt:** Clans bis zum Ziel (Fabriken und Minen besetzt, Eingeborenensteuer ganz eingesammelt) und das
  Baumaterial dafür. Was der Planet in 3 Zügen selbst schafft, zählt nicht.
- **Übrig:** was abgeholt werden kann. Bei Clans nur, was in einem Zug nachwächst oder über dem Klimalimit
  liegt. Planeten mit Sternenbasis behalten ihre Mineralien und 2000 MC (einstellbar).
- **Steuern:** Das Skript spielt drei Pläne (keine Steuer, Zufriedenheit halten, bis 100 steigen lassen und
  dann kräftig) 20 Züge weiter und nimmt den besten für das gewählte Ziel. Unter 70 Zufriedenheit fällt es
  dabei nicht.
- **Ziel:** Ausgewogen, Bevölkerung, Megacredits oder Mineralien / Sternenbasis. Wie viel ein Clan in MC
  zählt, sind Faustwerte (`GOALS` im Skript).
- Klick auf den Namen wählt den Planeten auf der Karte, **+** zeigt Einzelheiten.

### Touren

- **Vorschlag je Schiff:** wo laden, wie viel Neutronium tanken, wohin fliegen, was abladen. Bis zu drei Touren
  hintereinander mit je bis zu vier Halten. „Diesen Zug losschicken“ steht oben.
- **Frachter** sind unbewaffnete eigene Schiffe mit mindestens 20 kt Laderaum. Merlin, Raffinerie und Schiffe, die
  schleppen, laden selbst nichts. Bewaffnete lassen sich in den Einstellungen dazunehmen. **auslassen** nimmt ein
  Schiff dauerhaft aus der Planung (je Spiel gemerkt).
- **Schleppen:** Zieht ein eigenes Schiff mit mindestens zwei Triebwerken den Frachter (Auftrag „Tow“, beide am selben
  Ort), plant das Skript beide als Einheit: Tempo, Tank und Verbrauch des Schleppers, Laderaum des Frachters. BR4, BR5
  und Meteor fliegen doppelt so weit (Warp 9: 162 Lj).
- **Schlepper vorschlagen:** BR4, BR5 und Meteore stehen ganz unten unter „Schlepper“. Nur dort mit **freigeben**
  markierte benutzt das Skript (je Spiel gemerkt, anfangs keiner). Es schlägt einen vor, wenn die Tour damit
  mindestens 15 % mehr Nutzen je Zug bringt. Steht der Schlepper woanders, fliegt er zuerst zum Frachter, der solange
  wartet. Erst am selben Ort setzt **Übernehmen** den Auftrag „Tow“ und ersetzt damit den bisherigen Auftrag. Das
  Gespann bleibt zusammen, bis du den Auftrag im Spiel änderst.
- **Unterwegs:** Laufende Flugbefehle bleiben gültig. Die Fracht zählt am Ziel als geliefert, geplant wird erst ab
  der Ankunft. Fliegt ein Schiff zu einem Ziel ohne eigenen Planeten, wird es nicht verplant.
- **Auswahl:** Eingeplant wird immer die Tour mit dem größten Nutzen je Flugzug (Mehrertrag bis zum Ende des
  Planungszeitraums, dazu Faustwerte für Mineralien und MC an einer Sternenbasis). Das ist eine gute Näherung,
  kein bewiesenes Optimum.
- **Flug:** höchster sparsamer Warp des Antriebs, Verbrauch aus dem Spielclient, Reserve von 2 kt. Am Ziel muss der
  Tank für den leeren Rückflug reichen oder sich dort füllen lassen. Strecken durch Sternhaufen, Schwarze Löcher und
  (bei schweren Schiffen) Trümmerfelder sind gesperrt, bekannte fremde Minenfelder zählen halb und werden gemeldet.
- **Tempo oder Sicherheit** (Auswahl oben im Panel): Im freien Raum sehen Gegner ein Schiff auf dem Scanner, an einem
  Planeten nur dessen Besitzer und wer selbst ein Schiff dort hat.
  - *Schnell*: kürzester Weg.
  - *Ausgewogen* (Vorgabe): Ein Zugende im freien Raum zählt wie ein Zug länger. Umwege über Planeten nimmt das Skript
    also, wenn sie wenig kosten.
  - *Sicher*: jeder Zug endet an einem Planeten. Ziele ohne solchen Weg werden nicht angeflogen. Nur wer schon im
    Raum steht, darf bis zum ersten Planeten zwei Züge brauchen.

  Zwischenhalte sind eigene, verbündete und unbesetzte Planeten ohne bekannte fremde Schiffe. Ob ein unbesetzt
  gemeldeter Planet inzwischen einem Gegner gehört, kann das Skript nicht wissen. Jede Tour zeigt, wie viele Züge das
  Schiff im Raum sichtbar ist. **Übernehmen** setzt die Zwischenhalte als Wegpunkte.
- **Karte:** Linien in der Ansicht „Touren“, gestrichelt = Anflug zum Ladeplatz, blass = spätere Tour, rot =
  Minenfeld.

### Übernehmen

- Führt genau die Zeile **Jetzt** aus: umladen, tanken, Ziel und Warp setzen, dann speichern wie der Client selbst.
  Vorhandene Wegpunkte des Schiffs werden dabei ersetzt. Steuern, Fabriken und Minen setzt es nicht.
- Eine Tour über mehrere Züge braucht je Zug einen Klick: Nach der Ankunft schlägt das Skript das Abladen und die
  nächste Etappe vor, neu gerechnet mit dem aktuellen Stand.
- Vor dem Ändern wird neu gerechnet. Weicht der Vorschlag vom angezeigten ab oder fehlen Ladung, Platz oder
  Treibstoff, bleibt alles, wie es ist.
- Gesperrt bei: vergangenem Zug, beendetem oder nur zum Ansehen geöffnetem Spiel, Academy, offenem Umladefenster,
  Autopilot, Weg über den Kartenrand und den Aufträgen Landen, Schleppen und Abfangen.
- Im Schlepp geht die Fracht an den Frachter, Treibstoff, Ziel und Warp an den Schlepper. Der Frachter bekommt Warp 0,
  damit er sich nicht losreißt.
- **rückgängig** geht bis zum Neuladen des Zugs, solange am Schiff nichts weiter geändert wurde.

**Grenzen:** Der Treibstoff geht in die Machbarkeit ein, nicht in den Nutzen. Die Sicherheit richtet sich nur nach der
Sichtbarkeit, nicht danach, wie nah Gegner sind. Neue Planeten zu besiedeln plant das
Skript nicht: Clans, die dafür an Bord sind, verteilt es an eigene Planeten (solche Schiffe auslassen). Feindliche
Schiffe berücksichtigt es nicht. Spätere Touren rechnen mit den heutigen Beständen. Verteidigung wird nicht
vorgeschlagen. Neu entstehende Mineralien im Boden sind nicht eingerechnet. Für die Horwasp rechnet das
Skript nicht. Für den Knopf muss ein Spiel mit aktuellem Zug offen sein.

Die Formeln kommen aus dem Spielclient (`vgap.pred`, `vgap.pl` und andere). Fehlt nach einem Client-Update
etwas, meldet das Panel es und die Planung schaltet sich ab.

Tests: `node --test` (ohne Browser, mit vereinfachten Formeln).

Lizenz dieses Skripts: Apache 2.0 (`licenses/Apache-2.0.txt`). Gerüst und Knopfleiste stammen aus dem
[Planets Turn Checker](https://github.com/derblondehans/Planets-Turn-Checker) von derblondehans, die Änderungen
stehen im Kopf des Skripts.

## Neues Plugin anlegen

1. `template.user.js` kopieren, z. B. nach `mein-plugin.user.js`.
2. Im Kopf `@name`, `@description`, `@version` anpassen.
3. `PLUGIN_NAME` auf einen eindeutigen Namen setzen.
4. Logik in die passenden Hooks schreiben.

### Wie ein Plugin funktioniert

- Der Code steckt in `wrapper()` und wird als `<script>` in die Seite eingefügt,
  damit er auf das globale Objekt `vgap` des Clients zugreifen kann.
- Anmeldung mit `vgap.registerPlugin(plugin, "name")`.
- **Alle** Hooks müssen definiert sein (auch leer), sonst gibt es Fehler.
- In Hooks nicht `this` verwenden, sondern `vgap.plugins["name"]`.

| Hook | Wird aufgerufen … |
|---|---|
| `processload` | bei jedem geladenen Zug (auch Time Machine) |
| `loaddashboard` | wenn das Dashboard nach dem Laden neu aufgebaut wird |
| `showdashboard` | beim Wechsel Karte → Dashboard |
| `showsummary` | bei Rückkehr zur Dashboard-Hauptseite |
| `loadmap` | einmal beim Erzeugen der Karte (z. B. `vgap.map.addMapTool(...)`) |
| `showmap` | beim Wechsel Dashboard → Karte |
| `draw` | bei jedem Klick/Ziehen auf der Karte |
| `loadplanet` / `loadstarbase` / `loadship` | bei Auswahl eines Objekts |

Häufig genutzt: `vgap.player.id`, `vgap.game.turn`, `vgap.ships`, `vgap.planets`,
`vgap.getPlanet(id)`, `vgap.getHull(id)`, `vgap.getPlayer(id)`, `vgap.map.draw()`;
Einstellungen werden üblicherweise in `localStorage` gespeichert.

Eine offizielle API-Dokumentation gibt es nicht. Am besten lernt man am Quellcode
bestehender Plugins, z. B.:

- [Idle Object Visualizer](https://greasyfork.org/en/scripts/6442-planets-nu-idle-object-visualizer-plugin) (gut kommentierte Hooks)
- [Enemy Ship List](https://greasyfork.org/en/scripts/5994-planets-nu-enemy-ship-list-plugin)
- Übersicht: [help.planets.nu/addons](https://help.planets.nu/addons)

## Debugging

Browser-Konsole (F12) öffnen: Das Template schreibt Meldungen mit dem Präfix
`[templatePlugin]`. In der Konsole lässt sich auch `vgap` direkt untersuchen.
