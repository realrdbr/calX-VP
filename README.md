# calle Fusion-Stack (Kalender + Vertretungsplan + ntfy)

Dieses Repository betreibt beide Anwendungen gemeinsam:

- Kalender (TypeScript/React + Node)
- Vertretungsplan inkl. Ankündigungen (TypeScript/Node)
- gemeinsame MariaDB
- ntfy für Push/Abos

Beide Node-Anwendungen nutzen dieselbe Datenbank. VP-spezifische Tabellen liegen als `vp_*` in derselben DB, und Kalender-Logins (Benutzername/PIN) werden für VP mitgenutzt.

## 0) Schnellinstallation (optional)

Mit dem Installer `install.mjs` werden Repository, Abhaengigkeiten und eine `.env` automatisch vorbereitet:

Linux/macOS/WSL:

```bash
curl -fsSL -o /tmp/calle-install.mjs https://raw.githubusercontent.com/realrdbr/calle/main/install.mjs
node /tmp/calle-install.mjs
```

Windows PowerShell (startet CALLE ueber WSL):

```powershell
Invoke-WebRequest https://raw.githubusercontent.com/realrdbr/calle/main/install.mjs -OutFile "$env:TEMP\calle-install.mjs"
node "$env:TEMP\calle-install.mjs"
```

In einem bereits vorhandenen Checkout genuegt `node install.mjs`. Der Installer ueberschreibt vorhandene Installationen und `.env`-Dateien nicht. `start-all` kann danach auf jedem Betriebssystem mit `node start-all.mjs` gestartet werden; unter Windows nutzt es WSL oder ein kompatibles Bash. Wenn der aktuelle Ordner oder der Ordner des Skripts bereits eine CALLE-Installation ist, nutzt es diesen Ordner. Sonst installiert es nach  ~/calle  (Home-Verzeichnis des Benutzers).
Mit  --dir ORDNER  kann der Zielordner frei gewählt werden.

## 1) Voraussetzungen

- Docker + Docker Compose Plugin
- Git
- Node.js 22.16+ und npm
- Bash fuer `start-all` (Linux/macOS); unter Windows WSL oder ein kompatibles Bash (z. B. Git Bash)

## 2) Projekt holen

```bash
git clone https://github.com/realrdbr/calX-VP vpcal
cd vpcal
```

## 3) `.env` anlegen

```bash
cp .env.example .env
```

Dann in `.env` mindestens setzen:

- `DB_PASSWORD`
- `DB_ROOT_PASSWORD`
- `APP_ENCRYPTION_KEY`
- `ADMIN_PANEL_PASSWORD`
- `SCHULNUMMER`
- `BENUTZERNAME`
- `PASSWORT`

Den Encryption-Key erzeugst du so:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

## 4) Lokal starten

```bash
npm ci
./start-all.sh docker
```

Die gemeinsamen URLs laufen über den Kalender-Einstieg:

- Kalender: `http://localhost:${CALLE_PORT}/<username>/calendar`
- Vertretungsplan: `http://localhost:${CALLE_PORT}/<username>/vp`
- ntfy: `http://localhost:${CALLE_PORT}/<username>/ntfy`

`DB_HOST=mariadb` ist nur innerhalb des Docker-Netzes erreichbar. Für den Host-Start müssen MariaDB bereits laufen und `DB_HOST=127.0.0.1` sowie `DB_PORT=3306` in `.env` gesetzt sein. Wenn MariaDB aus Compose verwendet werden soll:

```bash
docker compose up -d mariadb
./start-all.sh local
```

Compose überschreibt `DB_HOST` im Container automatisch mit `mariadb`. Stimmen `DB_USER`, `DB_PASSWORD` und `DB_NAME` nicht mit der MariaDB-Konfiguration überein, schlägt die Verbindung fehl.

Für lokalen HTTP-Testbetrieb `CALENDAR_PUBLIC_URL` und
`VERTRETUNGSPLAN_PUBLIC_URL` auf dieselbe Origin `http://localhost:3000`
setzen und `COOKIE_SECURE=false` verwenden. `COOKIE_DOMAIN` bleibt dabei leer.
Für produktiven HTTPS-Betrieb `COOKIE_SECURE=true` verwenden.

Bei einer neu angelegten Datenbank zeigt das App-Log einmalig die Zugangsdaten des ersten Admins:

```bash
docker compose logs app
```

Suche nach `[Database] Erster Admin angelegt`. Bei einer bereits initialisierten Datenbank wird kein neuer Admin angelegt; nutze dort den bestehenden Account. Für Diagnose:

```bash
docker compose ps
docker compose logs --tail=100 mariadb app
```
Hinweise:

- Caddy startet dabei **nicht** automatisch.
- Kalender, VP und ntfy werden im Docker-Stack ausschließlich über `CALLE_PORT` veröffentlicht. VP- und ntfy-Backends bleiben im internen Docker-Netz; dieselbe Datenbank-Session ermöglicht den gemeinsamen Login.
- `./start-all.sh calendar-only` schaltet den Vertretungsplan ab (Kalender bleibt an); `./start-all.sh vp-only` schaltet den Kalender ab (Vertretungsplan bleibt an). Die Extras bleiben dabei aktiv und lassen sich mit `--!notify`, `--!notes` und `--!converter` einzeln abschalten. Beide Modi veröffentlichen denselben einzelnen `CALLE_PORT`.
- Nach Codeänderungen den Stack mit `./start-all.sh docker` neu starten; das Skript baut die Container mit `--build` neu. Ein bereits laufender alter Prozess auf Port 3000 muss beendet werden, bevor der neue Stack denselben Port belegen kann.
- Die Host-Systemjournal-Konfiguration wird auf einem passenden Linux-Host eingerichtet; in einer Container-Umgebung wird sie übersprungen.
- `./start-all.sh` synchronisiert beim Start automatisch ntfy-Logins aus der VP-Datenbank (`sync-ntfy-users.sh`), sofern Mitteilungen aktiv sind.
- `./start-all.sh` bezieht Etherpad für die geteilten Notizen aus dem neuesten GitHub-Release (`ether/etherpad`) und prüft einmal pro Woche, ob eine neuere Version vorliegt. Im Repository liegt keine Etherpad-Version und keine Etherpad-Konfiguration; die Laufzeitdateien werden nur lokal unter `.local-state/etherpad/` erzeugt. Bei deaktivierten Notizen (`--!notes`) wird nichts heruntergeladen; ein vorhandener Etherpad-Container wird entfernt, das Datenvolume und die Datenbankdaten bleiben erhalten.
- Der Dateikonverter unter Extras → Dateikonverter nutzt lokale Browser-Engines (ImageMagick, Pandoc, FFmpeg). `./start-all.sh` lädt die Engines passend zur App nach `.local-state/converter/` und prüft wöchentlich auf neue npm-Versionen; Dateien werden nie an den Server übertragen. Bei `--!converter` wird nichts vorbereitet und die Seite ist nicht erreichbar.
- In Notify können Nutzer mehrere Klassen, individuelle Stunden-Uhrzeiten sowie Kalender-Erinnerungen pro Kategorie konfigurieren.

## 5) Nutzer/Benachrichtigungen verwalten

Beispiele:

```bash
npm run admin -- create-user lisa --class 11
npm run admin -- send-test lisa --type morning
npm run admin -- send-test lisa --type change
npm run admin -- send-test lisa --type next --block 1
```

Bei Docker/MariaDB-Setup werden Admin-Aufrufe auf dem Host automatisch in den `app`-Container delegiert.

## 6) Produktion mit Let’s Encrypt + Reverse Proxy (Caddy)

### DNS vorbereiten

Lege einen A/AAAA-Record für `calle.de` auf deinen Server. Kalender, VP und
ntfy werden anschließend über denselben Host und Port erreicht:
`/<username>/calendar`, `/<username>/vp/...` und `/<username>/ntfy/...`.

### Firewall/Ports

- Port `80/tcp` offen (ACME HTTP-Challenge)
- Port `443/tcp` offen (HTTPS)

### `.env` für Produktion setzen

Mindestens:

```dotenv
CALENDAR_PUBLIC_URL=https://calle.de
VERTRETUNGSPLAN_PUBLIC_URL=https://calle.de
NTFY_PUBLIC_URL=https://calle.de/ntfy
# ntfy listens at its internal root; the app exposes it at /<username>/ntfy.
NTFY_BASE_URL=https://calle.de
NTFY_INTERNAL_URL=http://ntfy-delivery
NTFY_AUTH_DEFAULT_ACCESS=deny-all
TLS_EMAIL=deine-mail@beispiel.de
COOKIE_SECURE=true
COOKIE_DOMAIN=
NTFY_BEHIND_PROXY=true
```

### Caddy-Konfiguration prüfen

Die Domain-Zuordnung steht in [Caddyfile](/home/rdbr/PycharmProjects/jahrgangskalender/proxy/Caddyfile).  
Wenn du andere Domains nutzt, passe sie dort an.

### Mit Proxy starten (automatisch)

```bash
./start-all.sh docker-proxy
```

Caddy holt Zertifikate automatisch via Let’s Encrypt. Beim ersten Start kann das 1-2 Minuten dauern.
Bei einem anderen Proxy, musst du das Template nutzen und mit ./start-all.sh docker starten

Prüfen:

```bash
curl -I https://calle.de
curl -I https://calle.de/alice/calendar
curl -I https://calle.de/alice/vp/
curl -I https://calle.de/alice/ntfy/v1/health
```

## 7) Alternative Proxy-Templates

Neben Caddy sind Templates für weitere Proxies vorhanden:

- [proxy/](/home/rdbr/PycharmProjects/jahrgangskalender/proxy/)
- Details in [README.md](/home/rdbr/PycharmProjects/jahrgangskalender/proxy/README.md)

## 8) Sicherheitsrelevante Defaults

- PINs werden gehasht (Argon2id im VP-Teil; sichere Prüfung im Kalender-Teil).
- Login-Versuche werden begrenzt (Brute-Force-Schutz).
- Sessions/CSRF serverseitig.
- ntfy-Zugangsdaten sind verschlüsselt in der DB.
- ntfy läuft standardmäßig mit `deny-all`; Nutzer dürfen nur ihr eigenes Topic lesen/schreiben, der Server nutzt einen separaten Systemzugang.
- Für öffentliche Instanzen immer HTTPS + `COOKIE_SECURE=true`.
- Geteilte Notizen laufen über einen internen Etherpad-Container ohne veröffentlichten Host-Port. Der Zugriff ist an die CALLE- oder VP-only-Anmeldung, PIN-Pflicht und Schreibrechte gekoppelt; Etherpad-Sitzungen bleiben im Proxy und werden nicht an den Browser ausgegeben.
- Der Dateikonverter verarbeitet Dateien ausschließlich im Browser. Es gibt keine Upload-API und keine Server- oder Daemon-Verarbeitung; der Server liefert nur die signaturgeprüften Engine-Dateien unter `/api/converter/engine/…` aus.

### Geteilte Notizen (Etherpad)

Unter `/<benutzername>/notes` (und global über `/notes`) steht allen Kalender-Konten mit Schreibrechten sowie VP-only-Konten eine geteilte Notizfunktion zur Verfügung. Die Seite ist bewusst nicht in Sidebar oder Bottom-Dock verlinkt. Jede Person kann bis zu fünf eigene Dokumente erstellen und weitere Personen per Link, Benutzername oder aus den eigenen Kursen einladen. VP-only-Konten wählen ihre Kurse in den Einstellungen; diese Kurse werden auch für Notiz-Einladungen verwendet. Einladungslinks können ohne CALLE-Konto als Gast geöffnet werden, und der Editor bietet einen Vollbild-Button. Die Person, die eine Notiz erstellt hat, kann in der Verwaltung die Bearbeitung für andere sperren, den Beitritt per Link deaktivieren, Mitglieder und Gäste entfernen und entfernte Personen wieder zulassen.

- Etherpad wird nicht im Repository mitgeliefert. `./start-all.sh` fragt das neueste Release von `ether/etherpad` auf GitHub ab, lädt das passende Image `ghcr.io/ether/etherpad:<version>` bei Bedarf per `docker pull` und prüft einmal pro Woche auf eine neuere Version. Die erzeugte Compose-Ergänzung und der Versionsstand liegen nur lokal unter `.local-state/etherpad/` (nicht versioniert).
- `ETHERPAD_API_KEY` in der `.env` setzen (gleicher Wert für App und Etherpad). Ohne Eintrag nutzt Compose einen lokalen Entwicklungsschlüssel.
- Etherpad nutzt eine SQLite-Datenbank im Named Volume `ETHERPAD_VOLUME_NAME` (Standard `calle_etherpad_data`).
- Die Einladungsbenachrichtigungen erscheinen nur auf der Notizen-Seite.
- Beim Löschen eines Kontos werden die eigenen Notizen samt Etherpad-Gruppen aufgeräumt.

### Dateikonverter

Unter `/<benutzername>/converter` (Extras → Dateikonverter) können Bilder, Dokumente, Audio und kleine Videos vollständig lokal im Browser umgewandelt werden. Die Seite ist wie die Notizen über das Extras-Menü in der Sidebar, die mobilen Optionen und die Profilkarte erreichbar. Große Videos und alles, was einen Server-Daemon bräuchte, sind bewusst deaktiviert: Bilder bis 25 MB, Dokumente bis 20 MB, Audio bis 60 MB sowie Videos bis 50 MB und 2 Minuten. Videos können auch nur als Tonspur ausgegeben werden. Größere Dateien werden mit einem Hinweis abgelehnt.

- Die Engines sind npm-Pakete und werden nicht im Repository mitgeliefert: ImageMagick (`@imagemagick/magick-wasm`, x86-WASM), Pandoc (`pandoc-wasm` mit `@bjorn3/browser_wasi_shim`) und FFmpeg (`@ffmpeg/ffmpeg` mit Single-Thread-`@ffmpeg/core`).
- `ops-ts/converter_runtime.ts` löst die neuesten kompatiblen Versionen auf, prüft die SHA-512-Integrität der npm-Tarballs, extrahiert nur die benötigten Dateien samt Lizenzen nach `.local-state/converter/versions/<runtimeId>/`, validiert die Modulstruktur und schreibt den Stand atomar in `.local-state/converter/state.json`. Schlägt ein Update fehl, bleibt die vorhandene Version aktiv.
- Die App liest das Verzeichnis im Container schreibgeschützt unter `/app/.local-state/converter` und liefert die Dateien mit langem Cache über `/api/converter/engine/…` aus. Im Entwicklungsmodus (`npm run dev`) wird die Engine beim ersten Start automatisch im Hintergrund vorbereitet.
- Manuell prüfen oder erzwingen: `node --import tsx ops-ts/converter_runtime.ts --prepare` beziehungsweise `--prepare --force`. Im Docker-Betrieb läuft zusätzlich der stündliche Update-Loop mit wöchentlicher Prüfung; er wird von `./start-all` und `./start-all -d` mitgestartet und mitgestoppt.
- Im Browser laufen die Umwandlungen in Web Workern; FFmpeg nutzt einen lokalen Modul-Worker mit Single-Thread-Core. Die CSP erlaubt dafür `worker-src 'self'` und `'wasm-unsafe-eval'`.
- Metadaten: Bilder werden automatisch gedreht und von Profilen befreit, Audio/Video ohne Metadaten geschrieben. GIF→WebP behält Animationen bei; andere GIF-Ausgaben verwenden das erste Bild.
- Nicht als Eingabe unterstützt: SVG, PDF, AVIF (nur Ausgabe), HEIC, Office-Altformate. Dokumentmedien werden bei Bedarf als ZIP gebündelt.

## 9) Tests

```bash
npm test
npm run lint
npm run build
```

### ntfy auf dem Production-Server: Konfiguration und Diagnose

Für `./start-all.sh docker-proxy` (Caddy) beziehungsweise `./start-all.sh docker`
(mit eigenem Reverse Proxy) gehören diese Werte in die `.env` im Projektverzeichnis:

```dotenv
NTFY_PUBLIC_URL=https://calle.de/ntfy
NTFY_INTERNAL_URL=http://ntfy-delivery
NTFY_BEHIND_PROXY=true
NTFY_AUTH_DEFAULT_ACCESS=deny-all
APP_TIMEZONE=Europe/Berlin
NOTIFICATION_INTERVAL_SECONDS=60
NTFY_LOG_LEVEL=INFO
NTFY_VISITOR_REQUEST_LIMIT_BURST=120
NTFY_VISITOR_REQUEST_LIMIT_REPLENISH=5s
NTFY_VISITOR_SUBSCRIPTION_LIMIT=250
COOKIE_SECURE=true
```

Die öffentliche URL muss vom Handy erreichbar sein und mit DNS, TLS und dem
Reverse Proxy übereinstimmen. `proxy/Caddyfile` verwendet `calle.de`; einen
anderen gemeinsamen Host dort ebenfalls anpassen. `TLS_EMAIL` für Caddy setzen.
Der Host-Reverse-Proxy leitet alle Webpfade an den Kalender-Einstieg auf
`127.0.0.1:${CALLE_PORT}`; dieser proxyt VP und ntfy intern. Der VP-Container
sendet über `http://ntfy-delivery` im dedizierten internen Netzwerk, unabhängig
vom öffentlichen Port. Compose setzt diesen Versandweg fest; `NTFY_INTERNAL_URL`
in der `.env` gilt nur für lokale Ausführung/Sonderinstallationen. Ohne externen
Reverse-Proxy `NTFY_BEHIND_PROXY=false` verwenden und die öffentliche URL entsprechend setzen.

`APP_ENCRYPTION_KEY` muss der bestehende gültige Fernet-Schlüssel sein; nicht bei
jedem Start neu erzeugen, da damit gespeicherte Zugangsdaten entschlüsselt werden.
DB-Zugang, `ADMIN_PANEL_PASSWORD` und Schulzugang müssen ebenfalls stimmen.
Compose setzt `NTFY_PROVISIONER_URL`, `NTFY_PROVISIONER_SECRET` (aus dem
Verschlüsselungsschlüssel), Cache-/Auth-Dateien und `NTFY_AUTOSTART=false`
automatisch. `NTFY_COMPOSE_FILE` wird im vollständigen Docker-Stack nicht benötigt.
`NTFY_SERVER_USERNAME` und `NTFY_SERVER_PASSWORD` normalerweise weglassen: Der
Systemzugang wird automatisch abgeleitet und provisioniert. Persönliche Topics
und Passwörter kommen aus der Datenbank, nicht aus der `.env`.

Änderungen mit `docker compose up -d --build` (bei Caddy zusätzlich
`--profile proxy` vor `up`) übernehmen; ein bloßes `restart` übernimmt keine neuen
Container-Umgebungswerte. `start-all.sh` baut ebenfalls neu und synchronisiert
Zugänge, bleibt aber im Vordergrund: **Strg+C beendet den gesamten Stack**.
Für dauerhaften Betrieb stattdessen `docker compose up -d --build` und danach
`bash ./sync-ntfy-users.sh` verwenden. `start-all.sh local` startet VP und Kalender
auf dem Host und benötigt dafür eine passende lokale DB-/ntfy-Konfiguration.

```bash
docker compose logs --since=30m --tail=300 app ntfy ntfy-provisioner
```

Die JSON-Logs enthalten UTC-Zeitstempel, beim Worker zusätzlich Ortszeit und
Zeitzone. `ntfy.request_failed` unterscheidet Authentifizierung (401), Topic-Rechte
(403), Rate-Limit (429), Verbindungsfehler und Timeouts; `operation` unterscheidet
persönlichen Test, Systemversand und Provisionierung. Ein erfolgreicher Test
verwendet den persönlichen Zugang, der automatische Versand den System-Publisher.
`ntfy.request_ok` bestätigt die Annahme durch ntfy, nicht die Anzeige am Handy.
Nachrichteninhalte, Topic-Pfade, Passwörter und vollständige Fehler-URLs werden
in diesen Diagnoseereignissen nicht protokolliert.

`ntfy.worker_started` zeigt die wirksame Konfiguration, `ntfy.worker_heartbeat`
alle 15 Minuten Planverfügbarkeit und Versandzahlen des aktuellen Durchlaufs.
`ntfy.worker_slow` zeigt eine Überschreitung des Intervalls. Für eine kurze
Fehlersuche `NTFY_LOG_LEVEL=DEBUG` setzen und VP neu erstellen: Dann erscheinen
pro Durchlauf die Uhrzeit und pro Nutzer-ID die Zeitplaneinstellungen.
Anschließend wieder `INFO` setzen. Die Docker-Logs von VP, ntfy und Provisioner
rotieren mit maximal drei Dateien à 10 MB pro Dienst. Es gibt keine zusätzlichen
Health-Polls oder Datenbankabfragen für das Logging.

Der Versand erfolgt im nächsten Durchlauf (Standard 60 Sekunden, Minimum 15),
bei langsamen Abrufen oder vielen Empfängern später. Die erste konfigurierte
Unterrichtszeit löst die Tagesübersicht aus; spätere Zeiten die nächste
Blockankündigung. Tagesübersichten werden am selben Tag nachgeholt; nächste
Blockankündigungen werden nach mehr als 20 Minuten ausgelassen. Diese Regeln
können ebenfalls erklären, warum eine Nachricht später kommt oder ausbleibt.


### Behebung von HTTP 429 beim ntfy-Versand

Der vollständige Docker-Stack nimmt ausschließlich die feste VP-Adresse im
separaten internen Netz vom ntfy-Request-Limit aus. Testversand, automatischer
Versand und Aufräumen verwenden dieses Netz. Öffentliche Clients und der Proxy
sind nicht ausgenommen; `deny-all` und persönliche Topic-Rechte bleiben wirksam.
Eine Erhöhung von `NTFY_VISITOR_SUBSCRIPTION_LIMIT` hilft bei Publish-429 nicht.
Die IP-Ausnahme bleibt auch nach Container-Neustarts gültig und benötigt keine
DNS-Auflösung des VP-Dienstes beim ntfy-Start.

Standardnetz: `172.30.251.0/29`, ntfy: `.2`, Anwendung: `.3`. Falls dieses Subnetz bereits
verwendet wird, `NTFY_DELIVERY_SUBNET`, `NTFY_DELIVERY_SERVER_IP` und
`NTFY_DELIVERY_APP_IP` gemeinsam auf ein freies Subnetz mit zwei passenden Adressen
setzen. Proxy und weitere Dienste dürfen diesem Netz nicht beitreten. Dafür
sind sonst keine neuen `.env`-Werte nötig. `ntfy-compose.yml` allein beziehungsweise
`start-all.sh local` richtet dieses Anwendungsnetz nicht ein.

Auf Production nach Übernahme der Dateien:

```bash
docker compose up -d --build app ntfy
```

Auch `./start-all.sh docker` beziehungsweise `docker-proxy` übernimmt die Änderung.
Ein bloßes `restart` reicht nicht. Der Server-Test wiederholt einen vorübergehenden
429 einmal nach fünf Sekunden beziehungsweise nach `Retry-After` (höchstens zehn
Sekunden Wartezeit). Längere Limits und bekannte andere ntfy-Limits werden nicht
sofort wiederholt. Bleibt der 429 bestehen, erscheint eine passende Meldung statt
„Prüfe die Verbindung“. Hintergrundzustellungen bleiben beim Fehler unbestätigt
und werden im nächsten regulären Durchlauf erneut geprüft. Logs enthalten jetzt
auch den numerischen `ntfy_code`, etwa `42901` für das Request-Limit.

Verifiziert mit dem Image `binwiederhier/ntfy:v2.25.0`: 20 interne Nachrichten bei
Burst-Limit 3 erfolgreich; öffentliche Anfragen ab Nummer 4 mit 429 abgelehnt;
interner Versand danach weiterhin erfolgreich; fremde Topics und anonyme Zugriffe
mit 403 gesperrt. Die Ausnahme behebt das Request-Limit des eigenen Stacks;
externe Proxy-Limits, globale Servergrenzen und die Push-Zustellung ans Endgerät
sind davon unabhängig.

Zusätzliche Prüfung der Start- und Versandkette:

- Compose wartet vor dem Start der Anwendung auf erfolgreiche Healthchecks von ntfy und
  Provisioner. Die Prüfungen laufen alle 30 Sekunden und lesen nur den lokalen
  Health-Endpunkt.
- `sync-ntfy-users.sh` synchronisiert im App-Container über den signierten
  Provisioner. Es verwendet die DB-Startwiederholungen der Anwendung; DB- oder
  Provisionierungsfehler führen zu einem Fehlerstatus statt einem falschen Erfolg.
- Fehlgeschlagene Planänderungsnachrichten werden im nächsten Durchlauf erneut
  versucht. Bereits erfolgreich belieferte Nutzer bleiben persistent dedupliziert.
- `npm test` prüft ntfy-Provisionierung, ACL-Isolation, Versandplanung,
  Deduplizierung und Fehlerbehandlung mit isolierten Daten und injizierten
  HTTP-Clients. Es greift nicht auf Produktionskonten oder externe Push-Dienste zu.

Diese Prüfungen bestätigen die korrekte Annahme und Speicherung durch ntfy.
Die Anzeige auf einem konkreten Handy erfordert zusätzlich das richtige Abo,
Netzverbindung und funktionierende Push-/Geräteeinstellungen. Hier wird keine
sekundengenaue Anzeige auf Endgeräten garantiert.

Auch nach vollständiger Neuerstellung der isolierten Testcontainer wurden erneut
20 persönliche Tests und eine Nachricht des System-Publishers angenommen; zuvor
veröffentlichte Nachrichten und Zugangsdaten blieben erhalten.

Wenn `start-all.sh` bereits beim Start oder bei der Zugangssynchronisierung
scheitert, bleiben die Container zur Diagnose erhalten. Das Skript gibt den
Containerstatus, die letzten Dienst-Logs und die ntfy-Healthcheck-Ergebnisse aus.
Nach einem erfolgreichen Start gilt weiterhin: Strg+C fährt den Stack herunter.


### Uploads und Proxy absichern (September 2026)

Kalenderdateien liegen dauerhaft im Host-Verzeichnis `uploads/`, eingebunden als
`/app/uploads`. Beim Upgrade über `start-all.sh` werden Dateien aus dem bisherigen
App-Container vor dessen Neuerstellung kopiert; bereits vorhandene Host-Dateien
bleiben erhalten. Beim ersten Upgrade deshalb `start-all.sh` benutzen, bevor der
alte App-Container entfernt wird. Bereits verlorene Dateien benötigen ein Backup
oder einen erneuten Upload. Das Verzeichnis gehört in die Datensicherung.
Fehlende Dateien liefern jetzt HTTP 404 statt der HTML-Startseite. Downloads
behalten ihre Dateinamen und werden ohne MIME-Sniffing ausgeliefert.

Für einen Proxy auf demselben Host in `.env` setzen:

```dotenv
APP_BIND_HOST=127.0.0.1
NTFY_BIND_HOST=127.0.0.1
NTFY_BEHIND_PROXY=true
COOKIE_SECURE=true
```

Bestehende `.env`-Einträge überschreiben Compose-Defaults. Ein externer Proxy auf
einem anderen Host braucht gezielt freigegebene private Bind-Adressen/Firewallregeln.
`start-all.sh docker-proxy` aktiviert die ntfy-Proxy-Auswertung automatisch.
Beim Host-nginx bleibt es bei `start-all.sh docker` mit obigen Einstellungen.
Das nginx-Beispiel ersetzt eingehende Forwarded-For-Header durch die tatsächliche
Client-IP; andernfalls könnten Clients die IP-basierte Begrenzung manipulieren.
Die 15-MB-Proxygrenze berücksichtigt Base64 für maximal 10 MB Dateidaten.
Nach Änderungen nginx-Konfiguration mit `nginx -t` prüfen und neu laden.

`.env`, Datenbanken und Uploads werden aus dem
Docker-Build-Kontext ausgeschlossen. Bereits gebaute alte Images werden dadurch
nicht nachträglich bereinigt. Lokale `.env`-Dateirechte: `chmod 600 .env`.

HTTP 429 allein belegt keinen Angriff oder Passwortdiebstahl. Für die Ursache
werden ntfy-Fehlercode und Proxy-/VP-Protokolle vom betroffenen Zeitpunkt benötigt.
Ein DNS-Fehler beim Upstream `ntfy.sh` kann zusätzlich iOS-Push verhindern, obwohl
der eigene ntfy-Server die Nachricht angenommen hat.

Der öffentliche Web-Einstieg ist der einzige veröffentlichte App-Port.
Der Caddy-Container erreicht den Kalender-Einstieg über `calle_net`; Host-nginx
erreicht ihn über `127.0.0.1`. VP und ntfy haben im Docker-Stack keine
Host-Portfreigabe. Die Anmeldung, Schlüssel und
persönlichen ntfy-Zugangsdaten werden durch diese Änderung nicht ersetzt.
Öffentliche Health-/Login-Prüfungen beweisen keine interne Produktionsroute
und keine Push-Anzeige auf einem bestimmten Endgerät.

### Datenschutz, Impressum und Logaufbewahrung

Die öffentlichen Seiten `/datenschutz` und `/impressum` sowie das gemeinsame Info-Popup sind auch vor der Anmeldung erreichbar. Name, Anschrift, Hostingangaben und Supportadresse werden aus `PRIVACY_CONTROLLER`, `PRIVACY_ADDRESS`, `PRIVACY_PROCESSORS`, `PRIVACY_TOOLS`, `PRIVACY_RETENTION` und `SUPPORT_MAIL` in der lokalen `.env` gelesen. Persönliche Angaben nicht in die `.env.example` übernehmen.

Docker verwendet den nativen `journald`-Treiber. `docker logs` und `docker compose logs` bleiben verfügbar; ein zusätzlicher Port oder eine nginx-Änderung ist nicht erforderlich. Die zeitliche Aufbewahrung wird einmal auf dem Linux-Server mit `sudo node --import tsx ops-ts/configure_journal.ts --install` eingerichtet (aus `LOG_RETENTION_DAYS` in `.env`, Standard 7 Tage). Diese Frist gilt für das gesamte Systemjournal. Separate nginx-Dateilogs bleiben bei ihrer bisherigen Hostrotation. Datenbank-Anmeldeprotokolle werden weiterhin stündlich nach 30 Tagen gelöscht.

Details zu Einrichtung, Grenzen und noch zu konfigurierenden Backupfristen: [Datenschutz im Betrieb](docs/datenschutz-betrieb.md).

### Startskript: Modi und Optionen

`./start-all` und `./start-all.sh` akzeptieren dieselben Optionen:

```sh
./start-all [docker|docker-proxy|calendar-only|vp-only|local] [Feature-Flags] [-d] [--backups] [--restore DATEI]
./start-all --stop
```

| Option / Modus | Wirkung |
| --- | --- |
| `docker` | Standard: Docker-Dienste ohne mitgelieferten Caddy-Proxy starten. Auch für nginx auf dem Host. |
| `docker-proxy` | Docker-Dienste einschließlich Caddy starten. |
| `calendar-only` | Nur den Kalender-Einstieg starten; VP-Routen sind nicht verfügbar. |
| `vp-only` | Den VP-Einstieg starten; Kalender-Routen sind nicht verfügbar. |
| `local` | VP und Kalender für die lokale Entwicklung starten; unterstützt weder `-d` noch Backups/Wiederherstellung. |
| `-d`, `--detach` | Startmeldungen und die letzten 100 Logzeilen je Dienst anzeigen, dann das Terminal freigeben. Dienste und optionale Backups laufen unabhängig von der SSH-Verbindung weiter. |
| `--backups` | Backups um 00:00 Uhr in `APP_TIMEZONE` und ein Abschlussbackup beim geordneten Stoppen aktivieren. Mit `-d` kombinierbar. |
| `--restore DATEI` | Verschlüsselte Sicherung nach interaktiver Bestätigung und Sicherheitsbackup wiederherstellen, anschließend starten. Auch mit `-d` bleibt die Bestätigung im Terminal. |
| `--stop` | Den mit `-d` gestarteten Betrieb beenden: Backup-Worker stoppen, gegebenenfalls Abschlussbackup erstellen, dann Docker-Dienste herunterfahren. Ohne weitere Optionen verwenden. |
| `-h`, `--help`, `--?` | Kurze Hilfe anzeigen und nichts starten. |

Ohne Feature-Flags sind alle fünf Funktionen aktiv. Einzelne Funktionen lassen sich
mit `--vp`/`--!vp`, `--calendar`/`--!calendar`, `--notify`/`--!notify`,
`--notes`/`--!notes` und `--converter`/`--!converter` (jeweils auch `--no-…`)
gezielt schalten (in interaktiven Shells `--!…` in Anführungszeichen setzen oder
`--no-…` verwenden). Vertretungsplan und Kalender sind unabhängig voneinander.
Mitteilungen, Notizen und Dateikonverter sind Extras und benötigen mindestens
einen der beiden: Fällt beides weg (`--!vp --!calendar`), werden sie automatisch
mit abgeschaltet; nur ein ausdrückliches `--notify`, `--notes` oder `--converter`
ohne Vertretungsplan und Kalender meldet einen Widerspruch. `--!vp` deaktiviert
nur den Vertretungsplan, `--!calendar` nur den Kalender. `-d`/`--backups` bleiben
unabhängig; die Hilfe wird vor Sperre und Startaktionen ausgegeben.
Deaktivierte Funktionen liefern keine Routen oder Menüeinträge, erzeugen keine
Fehler und laden keine externen Inhalte (bei `--!notes` insbesondere kein Etherpad).
Vorhandene Benutzerdaten bleiben immer erhalten; die Oberfläche blendet Menüs
erst nach dem Laden der Sitzung und Feature-Freigaben ein.

Für einen Server mit nginx und SSH beispielsweise:

```sh
./start-all -d --backups
# Später, auch nach erneuter SSH-Anmeldung, im Projektverzeichnis:
docker compose logs -f --tail=100
# Nur einzelne Dienste:
docker compose logs -f --tail=100 app
# Geordnet beenden:
./start-all --stop
```

Ein erneutes Attach ist nicht nötig. `docker compose logs -f` zeigt neue Logs live;
Strg+C beendet dabei nur die Loganzeige. Für den Caddy-Modus kann
`docker compose --profile proxy logs -f --tail=100` verwendet werden.
Ohne `-d` bleibt das bisherige Verhalten bestehen: Das Skript folgt den Logs und
fährt beim Beenden die Dienste herunter.

Ein laufender start-all-Betrieb sperrt weitere Starts im selben Projektverzeichnis.
Vor einem Update oder Wechsel der Backupoption zunächst `./start-all --stop`
ausführen (im Vordergrund stattdessen Strg+C), danach mit den gewünschten Optionen
neu starten. Direktes `docker compose down` umgeht die Hintergrundsteuerung und
deren Abschlussbackup; dafür `--stop` verwenden.

Die Hintergrundsteuerung benötigt kein zusätzliches Netzwerkport und läuft unter
dem aufrufenden Benutzer. Ihr lokaler Steuersocket, die Startsperre und ihr Log
liegen im bereits ignorierten, privaten Verzeichnis `.local-state/`.
Diagnose von Backup-/Stoppfehlern: `tail -n 100 .local-state/start-all.log`.
Das Log wird beim nächsten Hintergrundstart ersetzt; Containerlogs bleiben über
Docker mit der eingerichteten Journalaufbewahrung verfügbar.
`-d` übersteht den SSH-Verbindungsabbruch, richtet aber keinen automatischen Start
der Backupsteuerung nach einem Serverneustart ein. Nach einem Neustart erneut mit
den gewünschten Optionen starten. Bei `kill -9`, Stromausfall oder einer Hostregel,
die beim Abmelden sämtliche Benutzerprozesse beendet, kann die Hintergrundsteuerung
kein geordnetes Abschlussbackup garantieren.

Backups sind nur mit `./start-all --backups` beziehungsweise `./start-all -d --backups` aktiv (täglich um 00:00 Uhr in `APP_TIMEZONE` und beim regulären Beenden).
`./start-all --restore backups/JJJJ-MM-TT/DATEI.tar.gz.enc` stellt eine Sicherung nach Bestätigung
wieder her. Ohne `--backups` läuft kein Backup-Worker. Details und Schlüsselaufbewahrung:
[Backups und Wiederherstellung](docs/backups.md).

### Raumplan und freie Räume

Der Navigationspunkt **Räume** öffnet unter `/raeume` einen Wochenplan mit Raumauswahl,
Wochennavigation, optionaler Blockdarstellung sowie Tages- und Stundeninformationen.
Die Auswahl enthält Räume aus der gewählten und der nächsten veröffentlichten Unterrichtswoche,
einschließlich der normalen Stundenpläne. Tagespläne haben in der angezeigten Woche
Vorrang; fehlende Tage werden wie beim Lehrerplan durch normale Stundenpläne ergänzt.
Räume ohne Belegung in der angezeigten Woche behalten ein leeres Stundenraster.

**Freie Räume** schaltet auf derselben Route zur bisherigen Suche nach Datum
und Stunde um (`/raeume?frei=1`). Das Ausschalten führt innerhalb des Raumbereichs zum
Wochenplan zurück. Die Raumauswahl wird getrennt von der Lehrerauswahl gespeichert.
Bestehende Links mit `datum` und `stunde` funktionieren weiterhin als Freiraumsuche.
Auch der Raumplan unterliegt der bestehenden Anmeldung und verpflichtenden PIN-Einrichtung.


Die Wochennavigation von Vertretungs-, Lehrer- und Raumplan richtet sich nach dem
Schulwochenindex `SPlanKl_Basis.xml` der Schule. Nicht gelistete Wochen werden
übersprungen; direkte Wochenlinks werden auf die nächste gelistete Woche angepasst.
An den Grenzen des veröffentlichten Index bleibt die Auswahl innerhalb dieses
Zeitraums. Lehrer- und Raumkataloge verwenden ebenfalls die nächste Unterrichtswoche.
Der Index wird fünf Minuten zwischengespeichert und lokal unter
`.vp_cache/school-weeks.json` (bzw. `VPMOBIL_CACHE_DIR`) gesichert. Bei Abruffehlern
bleibt der letzte gültige Index erhalten; ohne verfügbaren Index bleibt die bisherige
Kalendernavigation aktiv. Fehlende Tagesdateien werden nicht als Ferien interpretiert.
Teilweise unterrichtsfreie Wochen bleiben entsprechend der Veröffentlichung der Schule
wählbar. Die Freiraumsuche nutzt einheitlich `/raeume?frei=1&datum=JJJJ-MM-TT&stunde=N`.
