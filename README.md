# 🏁 Question Race — Online Multiplayer

Ein Online-Partyspiel für **4–10 Spieler** in zwei Teams (Blau & Rot).
Jeder spielt am **eigenen Gerät**, verbunden über einen **Lobby-Code**.
Beide Teams antworten **gleichzeitig**, danach werden die Antworten **nacheinander gemeinsam bewertet**.

---

## Schnellstart (lokal testen)

Voraussetzung: **Node.js 18+** ist installiert. ([nodejs.org](https://nodejs.org))

```bash
# 1. In den Ordner wechseln
cd question-race-online

# 2. Abhängigkeiten installieren (nur beim ersten Mal)
npm install

# 3. Server starten
npm start
```

Danach im Browser öffnen: **http://localhost:3000**

Zum Testen auf einem Gerät: einfach mehrere Browser-Tabs/Fenster öffnen
(jeder Tab ist ein Spieler). Einer erstellt die Lobby, die anderen treten
mit dem angezeigten Code bei.

---

## Mit Freunden im selben WLAN spielen

1. Server wie oben starten.
2. Die lokale IP-Adresse deines Rechners herausfinden:
   - **Windows:** `ipconfig` → „IPv4-Adresse" (z.B. `192.168.1.42`)
   - **Mac/Linux:** `ifconfig` oder `ip addr` (z.B. `192.168.1.42`)
3. Freunde im selben WLAN öffnen im Browser:
   **`http://192.168.1.42:3000`** (deine IP einsetzen).

> Tipp: Eventuell muss die Firewall Port 3000 für eingehende Verbindungen erlauben.

---

## Über das Internet spielen (Hosting)

Damit auch Leute außerhalb deines WLANs mitspielen können, brauchst du einen
öffentlich erreichbaren Server. Einfache Optionen:

### Variante A — Schnelltunnel (ohne Hosting-Account)
Mit dem Server lokal laufend, in einem zweiten Terminal:

```bash
# Beispiel mit Cloudflare Tunnel (cloudflared installiert):
cloudflared tunnel --url http://localhost:3000

# oder mit ngrok (ngrok installiert):
ngrok http 3000
```

Du bekommst eine öffentliche URL (z.B. `https://xyz.trycloudflare.com`),
die du mit deinen Freunden teilst.

### Variante B — Dauerhaftes Hosting
Das Projekt läuft auf jeder Plattform, die Node.js + WebSockets unterstützt,
z.B. **Render**, **Railway**, **Fly.io**, **Heroku** oder ein eigener VPS.

- Startbefehl: `npm start`
- Der Server nutzt automatisch den `PORT` aus der Umgebungsvariable
  (`process.env.PORT`), sonst Port 3000.

---

## Spielablauf

1. **Lobby:** Host erstellt eine Lobby → Code wird angezeigt. Alle treten mit dem
   Code bei (ab 4 Spielern). Der **Host stellt 5–15 Runden** ein.
2. **Auslosung:** Beim Start werden die **Teams zufällig ausgelost** 🎲 — eine
   Animation teilt die Spieler Stück für Stück Team Blau und Team Rot zu.
3. **Antworten (ohne Zeitdruck):** Jede Runde bekommt **jedes Team eine eigene
   Frage** (über einen zufälligen Namen aus dem gegnerischen Team). Alle antworten
   **privat** am eigenen Gerät — kein Timer. Oben siehst du, wie viele schon
   abgegeben haben; fehlt nur noch einer, steht dessen Name dort.
4. **Bewerten (nacheinander):** Erst werden Team Blaus Antworten aufgedeckt, dann
   Team Rots. Jeder Spieler des **Gegnerteams** wählt einzeln aus, **wer die
   gleiche Antwort** hatte (mind. 2 Spieler). Pro gleicher Antwort gibt es 1 Punkt;
   alle Stimmen werden **zusammengezählt**. Alle sehen live, wen jeder angetippt
   hat. Die markierten Spieler sammeln die Punkte (→ MVP).
5. **Der Host drückt alles weiter** (Auslosung, jede nächste Runde). Am Ende:
   **Sieger-Team** + **Spiel-MVP** (meiste Einzelpunkte) + Rangliste.

---

## Dateien

| Datei          | Zweck                                                      |
|----------------|-----------------------------------------------------------|
| `server.js`    | Node.js-Server (WebSockets, Lobby- & Spiellogik)          |
| `index.html`   | Spiel-Client (wird vom Server ausgeliefert)               |
| `questions.js` | Alle Fragen (173 Stück)                                    |
| `package.json` | Projektkonfiguration & Abhängigkeiten                     |

---

## Hinweise

- Verbindungsabbrüche werden abgefangen: Bei einem Reload kann man derselben
  Lobby automatisch wieder beitreten (solange das Spiel noch läuft).
- Jedes Team bekommt fast immer **unterschiedliche Fragen**; nur ganz selten
  zufällig dieselbe.
- Beim Antworten gibt es einen **Emoji-Knopf** 😀 — man kann auch komplett mit
  Emojis antworten.
- Die Fragen sind als Erwachsenen-Partyspiel gedacht und teils derb. Passt auf,
  dass die Runde dazu passt.
