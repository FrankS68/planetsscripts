# planetsscripts

Userscripts / Plugins für [Planets.nu](https://planets.nu).

## Installation

1. Browser-Erweiterung [Tampermonkey](https://www.tampermonkey.net/) installieren
   (Chrome, Edge, Firefox, Opera; Internet Explorer wird nicht unterstützt).
2. Die gewünschte `*.user.js`-Datei öffnen (auf GitHub „Raw“) – Tampermonkey bietet
   die Installation an. Alternativ in Tampermonkey ein neues Skript anlegen und den
   Inhalt einfügen.
3. Ein Spiel auf planets.nu öffnen bzw. neu laden.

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
