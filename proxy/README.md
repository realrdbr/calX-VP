# Gemeinsamer Reverse-Proxy-Einstieg

Der Proxy stellt Kalender, Vertretungsplan und ntfy über einen öffentlichen
Host und Port bereit:

- `https://calle.de/<username>/calendar`
- `https://calle.de/<username>/vp/` (Klassen)
- `https://calle.de/<username>/vp/lehrer`
- `https://calle.de/<username>/vp/raeume`
- `https://calle.de/<username>/vp/abos`
- `https://calle.de/<username>/notify/<topic>`

Kalender, VP und ntfy bleiben interne Dienste. Sämtliche Web-Routen durchlaufen
den Kalender-Einstieg; der VP- und Kalender-Login teilt Sessions, während
VP-only-Konten weiterhin auf den Vertretungsplan beschränkt bleiben.

## Konfiguration

In `.env` dieselbe öffentliche Origin für Kalender und VP sowie den
ntfy-Basispfad setzen:

```dotenv
CALENDAR_PUBLIC_URL=https://calle.de
VERTRETUNGSPLAN_PUBLIC_URL=https://calle.de
NTFY_PUBLIC_URL=https://calle.de/notify
NTFY_BASE_URL=https://calle.de
NTFY_BEHIND_PROXY=true
APP_BIND_HOST=127.0.0.1
COOKIE_SECURE=true
COOKIE_DOMAIN=
```

`COOKIE_DOMAIN` bleibt leer: alle Anwendungen laufen auf demselben Host.
Setze `TLS_EMAIL` für Caddy. Die
mitgelieferten Proxydateien verwenden `calle.de` als Beispielhostname; bei
einem anderen Host müssen sie entsprechend angepasst und die TLS-Zertifikate
für genau diesen Host eingerichtet werden.
`NTFY_PUBLIC_URL` enthält den öffentlichen `/notify`-Pfad der App; `NTFY_BASE_URL`
ist dagegen nur die Origin, da ntfy selbst keine Pfade in dieser URL unterstützt.

Der Proxy reicht `/<username>/vp/...` unverändert an den VP-Dienst weiter.
Für ntfy entfernt er den Benutzerpräfix sowie `/notify`; ntfy selbst verwendet
`/notify` als Basispfad. Die ntfy-ACLs und Topic-Zugangsdaten bleiben aktiv.
Die ntfy-App benötigt weiterhin die eigenen Zugangsdaten des Nutzers.

## Ports und Start

Die öffentlichen Hostports 80/443 gehören ausschließlich dem Reverse Proxy.
Alle Webpfade werden an denselben App-Einstieg auf `CALLE_PORT` weitergereicht.
Die App proxyt VP und ntfy im internen Docker-Netz; Compose veröffentlicht
keine direkten Host-Ports für diese Backends.

Alle Backend-Ports müssen von außen unzugänglich sein (`APP_BIND_HOST` und
`NTFY_BIND_HOST` jeweils `127.0.0.1`). Andernfalls kann bei Docker-Portweiterleitung
die Herkunft eines direkten Aufrufs nicht sicher vom Hostproxy unterschieden werden.
nginx, Caddy und Apache überschreiben eingehende Forwarding-Header. Traefik muss mit
der ergänzten `traefik-static.yml` beziehungsweise deren `forwardedHeaders`-Einstellungen
betrieben werden; `insecure` bleibt `false`, ohne pauschale `trustedIPs`. Bei einem
zusätzlichen vorgeschalteten CDN sind dessen konkrete Vertrauensgrenzen gesondert
zu konfigurieren; die Beispiele behandeln den direkt erreichbaren Edge-Proxy.

Mit dem mitgelieferten Caddy:

```sh
./start-all.sh docker-proxy
```

Für einen Host-nginx `./start-all.sh docker` verwenden und die
`proxy/nginx.conf`-Regeln in die bestehende HTTPS-Site übernehmen. Dabei die
TLS-Zertifikate, Upload-Grenze und `proxy_request_buffering off` für
Kalender-Uploads sowie WebSocket- und Streaming-Einstellungen beibehalten.
Vor dem Reload `nginx -t` ausführen. `.env.example` und
Repositoryvorlagen ändern keine außerhalb des Projekts installierte
nginx-Konfiguration automatisch.

Der interne VP-Versand muss in Compose weiterhin `http://ntfy-delivery` über
das separate interne Docker-Netz verwenden. Er darf nicht auf die öffentliche
ntfy-URL umgestellt werden.

Kalender und VP vertrauen weitergeleiteten Client-Adressen nur über die
konfigurierten Proxy-Adressen. Caddy wird über `TRUSTED_PROXY_HOSTS=proxy`
aufgelöst; für Host-nginx bleibt die konkrete Docker-Gateway-Adresse
freigegeben. Proxy und CDN müssen eingehende Forwarding-Header überschreiben;
keine ganzen privaten Netze pauschal als vertrauenswürdig konfigurieren.

Die bisherigen öffentlichen Hosts `vp.calle.de` und `notify.calle.de` sind
nicht mehr Teil der Proxyvorlagen. Alte URLs werden gemäß Migrationsvorgabe
nicht weitergeleitet.

Automatisierte Tests prüfen Proxy-Vertrauen, Sitzungsschutz und
Anwendungsrouten:

```sh
npm test
```

Tests ersetzen keinen Live-Test der installierten Proxykonfiguration. Vor
Produktivbetrieb die aktualisierten Container übernehmen, die installierte
Konfiguration testen und anschließend den Proxy neu laden.
