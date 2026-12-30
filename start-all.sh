#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODE="docker"
BACKUPS=0
RESTORE=""
DETACHED=0
STOP=0
FEATURE_FLAGS_SET=0
FEATURE_VP=""
FEATURE_CALENDAR=""
FEATURE_NOTIFY=""
FEATURE_NOTES=""
FEATURE_CONVERTER=""
FEATURE_BACKGROUND=""

usage() {
  cat <<'EOF'
Nutzung: ./start-all [docker|docker-proxy|calendar-only|vp-only|local] [Optionen] [Feature-Flags]
        ./start-all --stop
        ./start-all -h | --help | --?

Modi:
  docker          Standard; alle Dienste lokal (ohne Proxy)
  docker-proxy    Zusätzlich Caddy-Proxy
  calendar-only   Kalender-Einstieg (VP standardmäßig aus)
  vp-only         Vertretungsplan-Einstieg (Kalender standardmäßig aus)
  local           Entwicklungsmodus (npm run dev bzw. dev:all)

Features (ohne Flag sind standardmäßig alle aktiv):
  --vp, --vertretungsplan        Vertretungsplan aktivieren
  --!vp, --no-vp                 Vertretungsplan deaktivieren
  --calendar, --kalender         Kalender aktivieren
  --!calendar, --no-calendar     Kalender deaktivieren
  --notify, --mitteilungen       Mitteilungen aktivieren
  --!notify, --no-notify         Mitteilungen deaktivieren
  --notes, --notizen             Notizen aktivieren
  --!notes, --no-notes           Notizen deaktivieren; Etherpad wird entfernt, Daten bleiben erhalten
  --converter, --konverter       Dateikonverter aktivieren
  --!converter, --no-converter   Dateikonverter deaktivieren
  --background, --hintergrund    Hintergrundentferner aktivieren
  --!background, --no-background Hintergrundentferner deaktivieren
  Mitteilungen, Notizen, Dateikonverter und Hintergrundentferner sind Extras und benötigen
  mindestens den Vertretungsplan oder den Kalender. Fällt beides weg, werden
  sie automatisch mit abgeschaltet. Nur ein ausdrückliches --notify, --notes,
  --converter oder --background ohne Vertretungsplan und Kalender ist ein Widerspruch.

Optionen:
  -d, --detach     Docker-Dienste und optional Backups SSH-unabhängig starten
  --backups        Backups um Mitternacht und beim geordneten Stoppen
  --restore DATEI  Sicherung nach interaktiver Bestätigung wiederherstellen
  --stop           Mit -d gestarteten Betrieb geordnet beenden (ohne weitere Flags)
  -h, --help, --?  Diese Hilfe anzeigen und nichts starten

Beispiele:
  ./start-all                         Alle Funktionen, ohne Detach und Backups
  ./start-all --!notes                Alle Funktionen außer Notizen/Etherpad
  ./start-all --!calendar             Alle Funktionen außer Kalender
  ./start-all --notes --converter     Alle Funktionen (beide Extras ausdrücklich an)
  ./start-all --!vp --!notify         Kalender, Notizen und Konverter
  ./start-all -d --backups --!notify  Im Hintergrund mit Backups, ohne Mitteilungen
EOF
}

# Help must win before locks, configuration, downloads or container actions.
for arg in "$@"; do
  if [[ "$arg" == "-h" || "$arg" == "--help" || "$arg" == "-?" || "$arg" == "--?" ]]; then
    usage
    exit 0
  fi
done

while (( $# )); do
  case "$1" in
    docker|docker-proxy|calendar-only|vp-only|local) MODE="$1" ;;
    --backups) BACKUPS=1 ;;
    -d|--detach) DETACHED=1 ;;
    --stop) STOP=1 ;;
    --restore)
      if (( $# < 2 )); then echo "--restore benötigt eine Backupdatei." >&2; exit 1; fi
      RESTORE="$2"; shift ;;
    --vp|--vertretungsplan) FEATURE_VP=1; FEATURE_FLAGS_SET=1 ;;
    "--!vp"|--no-vp|--no-vertretungsplan) FEATURE_VP=0; FEATURE_FLAGS_SET=1 ;;
    --calendar|--kalender) FEATURE_CALENDAR=1; FEATURE_FLAGS_SET=1 ;;
    "--!calendar"|"--!kalender"|--no-calendar|--no-kalender) FEATURE_CALENDAR=0; FEATURE_FLAGS_SET=1 ;;
    --notify|--mitteilungen|--benachrichtigungen) FEATURE_NOTIFY=1; FEATURE_FLAGS_SET=1 ;;
    "--!notify"|"--!mitteilungen"|"--!benachrichtigungen"|--no-notify|--no-mitteilungen|--no-benachrichtigungen) FEATURE_NOTIFY=0; FEATURE_FLAGS_SET=1 ;;
    --notes|--notizen) FEATURE_NOTES=1; FEATURE_FLAGS_SET=1 ;;
    "--!notes"|"--!notizen"|--no-notes|--no-notizen) FEATURE_NOTES=0; FEATURE_FLAGS_SET=1 ;;
    --converter|--konverter|--dateikonverter) FEATURE_CONVERTER=1; FEATURE_FLAGS_SET=1 ;;
    "--!converter"|"--!konverter"|"--!dateikonverter"|--no-converter|--no-konverter|--no-dateikonverter) FEATURE_CONVERTER=0; FEATURE_FLAGS_SET=1 ;;
    --background|--hintergrund|--hintergrundentferner) FEATURE_BACKGROUND=1; FEATURE_FLAGS_SET=1 ;;
    "--!background"|"--!hintergrund"|"--!hintergrundentferner"|--no-background|--no-hintergrund|--no-hintergrundentferner) FEATURE_BACKGROUND=0; FEATURE_FLAGS_SET=1 ;;
    *) echo "Unbekannte Option: $1" >&2; usage >&2; exit 1 ;;
  esac
  shift
done

if (( STOP )); then
  if (( DETACHED || BACKUPS || FEATURE_FLAGS_SET || ${#RESTORE} )) || [[ "$MODE" != docker ]]; then
    echo "--stop bitte ohne weitere Optionen verwenden." >&2; exit 1
  fi
  exec node --import tsx "$ROOT_DIR/ops-ts/detached_start.ts" --stop
fi
if [[ "$MODE" == local ]] && (( DETACHED )); then
  echo "-d benötigt docker oder docker-proxy; local bleibt ein Entwicklungsmodus." >&2; exit 1
fi
if [[ "$MODE" == local ]] && (( BACKUPS || ${#RESTORE} )); then
  echo "Backups und Wiederherstellung benötigen den Docker-Modus." >&2; exit 1
fi

# Effective feature set: mode defaults, then explicit --feature / --!feature flags.
# The legacy modes calendar-only|vp-only remain valid shorthands.
case "$MODE" in
  docker|docker-proxy|local)
    ENABLE_VP=1; ENABLE_CALENDAR=1; ENABLE_NOTIFY=1; ENABLE_NOTES=1; ENABLE_CONVERTER=1; ENABLE_BACKGROUND=1 ;;
  calendar-only)
    ENABLE_VP=0; ENABLE_CALENDAR=1; ENABLE_NOTIFY=1; ENABLE_NOTES=1; ENABLE_CONVERTER=1; ENABLE_BACKGROUND=1 ;;
  vp-only)
    ENABLE_VP=1; ENABLE_CALENDAR=0; ENABLE_NOTIFY=1; ENABLE_NOTES=1; ENABLE_CONVERTER=1; ENABLE_BACKGROUND=1 ;;
esac
[[ -n "$FEATURE_VP" ]] && ENABLE_VP=$FEATURE_VP
[[ -n "$FEATURE_CALENDAR" ]] && ENABLE_CALENDAR=$FEATURE_CALENDAR
[[ -n "$FEATURE_NOTIFY" ]] && ENABLE_NOTIFY=$FEATURE_NOTIFY
[[ -n "$FEATURE_NOTES" ]] && ENABLE_NOTES=$FEATURE_NOTES
[[ -n "$FEATURE_CONVERTER" ]] && ENABLE_CONVERTER=$FEATURE_CONVERTER
[[ -n "$FEATURE_BACKGROUND" ]] && ENABLE_BACKGROUND=$FEATURE_BACKGROUND

# Dependencies: VP and calendar are independent. Notify, notes and converter
# are extras and need at least one main feature (VP or calendar). Disabling one
# main feature never disables anything else. Only when both main features are
# off are the extras switched off automatically (or rejected if explicit).
if (( ! ENABLE_VP && ! ENABLE_CALENDAR )); then
  if (( ENABLE_NOTIFY )); then
    if [[ "$FEATURE_NOTIFY" == "1" ]]; then
      echo "Mitteilungen benötigen den Vertretungsplan oder den Kalender (--vp/--calendar)." >&2; exit 1
    fi
    ENABLE_NOTIFY=0
  fi
  if (( ENABLE_NOTES )); then
    if [[ "$FEATURE_NOTES" == "1" ]]; then
      echo "Notizen benötigen den Vertretungsplan oder den Kalender (--vp/--calendar)." >&2; exit 1
    fi
    ENABLE_NOTES=0
  fi
  if (( ENABLE_CONVERTER )); then
    if [[ "$FEATURE_CONVERTER" == "1" ]]; then
      echo "Der Dateikonverter benötigt den Vertretungsplan oder den Kalender (--vp/--calendar)." >&2; exit 1
    fi
    ENABLE_CONVERTER=0
  fi
  if (( ENABLE_BACKGROUND )); then
    if [[ "$FEATURE_BACKGROUND" == "1" ]]; then
      echo "Der Hintergrundentferner benötigt den Vertretungsplan oder den Kalender (--vp/--calendar)." >&2; exit 1
    fi
    ENABLE_BACKGROUND=0
  fi
fi

# Derive the Compose profile from the effective feature set. The VP container
# also serves notifications, so it runs whenever VP or notify is enabled.
if (( ENABLE_VP || ENABLE_NOTIFY )); then
  if (( ENABLE_CALENDAR )); then
    COMPOSE_PROFILE="full"
  else
    COMPOSE_PROFILE="vp-only"
  fi
else
  COMPOSE_PROFILE="calendar-only"
fi

COMPOSE_OPTIONS=(--profile "$COMPOSE_PROFILE")
if [[ "$MODE" == docker-proxy ]]; then
  COMPOSE_OPTIONS+=(--profile proxy)
fi

ETHERPAD_ENABLED=0
CONVERTER_ENABLED=0
BACKGROUND_ENABLED=0
if [[ "$MODE" != local ]]; then
  if (( ENABLE_NOTES )); then ETHERPAD_ENABLED=1; fi
fi
if (( ENABLE_CONVERTER )); then CONVERTER_ENABLED=1; fi
if (( ENABLE_BACKGROUND )); then BACKGROUND_ENABLED=1; fi

COMPOSE_FILES=(-f "$ROOT_DIR/docker-compose.yml")

# Export the effective feature state for Compose, the app/vp containers and the
# detached supervisor. Exported values override .env interpolation.
export VP_APP_ENABLED=$([[ $ENABLE_VP == 1 ]] && echo true || echo false)
export CALENDAR_APP_ENABLED=$([[ $ENABLE_CALENDAR == 1 ]] && echo true || echo false)
export NOTIFY_APP_ENABLED=$([[ $ENABLE_NOTIFY == 1 ]] && echo true || echo false)
export NOTES_APP_ENABLED=$([[ $ENABLE_NOTES == 1 ]] && echo true || echo false)
export CONVERTER_APP_ENABLED=$([[ $ENABLE_CONVERTER == 1 ]] && echo true || echo false)
export BACKGROUND_APP_ENABLED=$([[ $ENABLE_BACKGROUND == 1 ]] && echo true || echo false)
export CALLE_COMPOSE_PROFILE="$COMPOSE_PROFILE"

BACKUP_PID=""
ETHERPAD_PID=""
CONVERTER_PID=""
CHILD_PID=""
SHUTTING_DOWN=0
STARTUP_COMPLETE=0

cd "$ROOT_DIR"
# Portable lock: mkdir is atomic on every supported OS and needs no flock.
mkdir -p .local-state
chmod 700 .local-state
LOCK_DIR="$ROOT_DIR/.local-state/start-all.lock"
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  old_pid="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
  if [[ -n "$old_pid" ]] && kill -0 "$old_pid" 2>/dev/null; then
    echo "[start-all] Bereits aktiv. Hintergrundbetrieb zuerst mit ./start-all --stop beenden."
    exit 1
  fi
  rm -rf -- "$LOCK_DIR"
  if ! mkdir "$LOCK_DIR" 2>/dev/null; then
    echo "[start-all] Lock konnte nicht erstellt werden." >&2
    exit 1
  fi
fi
echo $$ >"$LOCK_DIR/pid"

launch_bg() {
  if command -v setsid >/dev/null 2>&1; then
    setsid "$@" &
  else
    "$@" &
  fi
  LAST_BG_PID=$!
}

shutdown() {
  local exit_code=$?
  if (( SHUTTING_DOWN )); then
    return
  fi
  SHUTTING_DOWN=1
  trap - INT TERM EXIT
  echo
  if [[ -n "$BACKUP_PID" ]]; then
    kill -TERM -- "-$BACKUP_PID" 2>/dev/null || kill -TERM "$BACKUP_PID" 2>/dev/null || true
    wait "$BACKUP_PID" 2>/dev/null || true
  fi
  if [[ -n "$ETHERPAD_PID" ]]; then
    kill -TERM -- "-$ETHERPAD_PID" 2>/dev/null || kill -TERM "$ETHERPAD_PID" 2>/dev/null || true
    wait "$ETHERPAD_PID" 2>/dev/null || true
  fi
  if [[ -n "$CONVERTER_PID" ]]; then
    kill -TERM -- "-$CONVERTER_PID" 2>/dev/null || kill -TERM "$CONVERTER_PID" 2>/dev/null || true
    wait "$CONVERTER_PID" 2>/dev/null || true
  fi
  if (( exit_code != 0 && STARTUP_COMPLETE == 0 )) && [[ "$MODE" != local ]]; then
    echo "[start-all] Start fehlgeschlagen (Exit $exit_code). Container bleiben für die Diagnose erhalten."
    docker compose "${COMPOSE_FILES[@]}" "${COMPOSE_OPTIONS[@]}" ps -a || true
    docker compose "${COMPOSE_FILES[@]}" "${COMPOSE_OPTIONS[@]}" logs --no-color --tail=100 || true
    local ntfy_id
    ntfy_id="$(docker compose "${COMPOSE_FILES[@]}" "${COMPOSE_OPTIONS[@]}" ps -a -q ntfy 2>/dev/null)" || ntfy_id=""
    if [[ -n "$ntfy_id" ]]; then
      echo "[start-all] Letzte ntfy-Healthchecks:"
      docker inspect --format '{{if .State.Health}}{{range .State.Health.Log}}{{.End}} exit={{.ExitCode}} {{.Output}}{{end}}{{else}}Kein Healthcheck vorhanden.{{end}}' "$ntfy_id" || true
    fi
    echo "[start-all] Nach Behebung erneut starten. Manuell beenden: docker compose down"
    exit "$exit_code"
  fi
  if (( BACKUPS && STARTUP_COMPLETE )); then
    echo "[start-all] Erstelle Abschlussbackup vor dem Herunterfahren..."
    if ! node --import tsx "$ROOT_DIR/ops-ts/backup.ts"; then
      echo "[start-all] WARNUNG: Abschlussbackup fehlgeschlagen. Vorhandene Sicherungen bleiben erhalten." >&2
      exit_code=1
    fi
  fi
  echo "[start-all] Fahre alle Dienste herunter..."

  if [[ -n "$CHILD_PID" ]] && kill -0 "$CHILD_PID" 2>/dev/null; then
    kill -TERM -- "-$CHILD_PID" 2>/dev/null || kill -TERM "$CHILD_PID" 2>/dev/null || true
    wait "$CHILD_PID" 2>/dev/null || true
  fi

  if [[ "$MODE" != local ]]; then
    docker compose "${COMPOSE_FILES[@]}" "${COMPOSE_OPTIONS[@]}" down || true
  fi

  echo "[start-all] Alle Dienste wurden beendet."
  rm -rf -- "$LOCK_DIR"
  exit "$exit_code"
}

# Remove Etherpad when notes are disabled. No image is downloaded and no
# volume is deleted: the Etherpad data volume and database data stay intact.
remove_etherpad_runtime() {
  local etherpad_compose="$ROOT_DIR/.local-state/etherpad/compose.yml"
  if [[ -f "$etherpad_compose" ]]; then
    echo "[start-all] Notizen sind deaktiviert; Etherpad wird entfernt (Daten bleiben erhalten)."
    if command -v docker >/dev/null 2>&1; then
      docker compose -f "$ROOT_DIR/docker-compose.yml" -f "$etherpad_compose" --profile full \
        rm --stop --force etherpad >/dev/null 2>&1 || true
    fi
    # Keep state.json (version cache) and the named data volume; only the
    # generated compose wiring is removed so Etherpad is never started again.
    rm -f -- "$etherpad_compose"
  fi
}

# Configure retention before touching containers or installing shutdown traps.
if [[ "$MODE" != local ]]; then
  if [[ "$(uname -s 2>/dev/null || true)" == "Linux" ]]; then
    node --import tsx "$ROOT_DIR/ops-ts/configure_journal.ts" --ensure --env-file "$ROOT_DIR/.env"
  fi
fi

if [[ -n "$RESTORE" ]]; then
  node --import tsx "$ROOT_DIR/ops-ts/restore.ts" "$RESTORE"
fi

trap shutdown INT TERM EXIT

if [[ "$MODE" != local ]] && (( ! ENABLE_NOTES )); then
  remove_etherpad_runtime
fi

if (( ETHERPAD_ENABLED )); then
  if ! node --import tsx "$ROOT_DIR/ops-ts/etherpad_runtime.ts" --prepare --mode "$MODE"; then
    echo "[start-all] Etherpad-Release konnte nicht vorbereitet werden. Start abgebrochen." >&2
    exit 1
  fi
  COMPOSE_FILES+=(-f "$ROOT_DIR/.local-state/etherpad/compose.yml")
fi

if (( CONVERTER_ENABLED )); then
  mkdir -p "$ROOT_DIR/.local-state/converter"
  chmod 700 "$ROOT_DIR/.local-state/converter"
  if ! node --import tsx "$ROOT_DIR/ops-ts/converter_runtime.ts" --prepare; then
    echo "[start-all] WARNUNG: Konverter-Engines konnten nicht vorbereitet werden. CALLE startet trotzdem; der Dateikonverter bleibt ggf. nicht verfügbar." >&2
  fi
fi

# Preserve attachments from older containers before Compose recreates them.
# Copy only missing files; never replace files already persisted on the host.
preserve_uploads() {
  local app_id staging
  app_id="$(docker compose "${COMPOSE_FILES[@]}" "${COMPOSE_OPTIONS[@]}" ps -a -q app)"
  mkdir -p "$ROOT_DIR/uploads"
  if [[ -n "$app_id" ]]; then
    staging="$(mktemp -d)"
    if docker cp "$app_id:/app/uploads/." "$staging/"; then
      cp -an "$staging/." "$ROOT_DIR/uploads/"
    else
      echo "[start-all] Upload-Sicherung fehlgeschlagen. Start abgebrochen, alter Container bleibt erhalten." >&2
      rm -rf -- "$staging"
      return 1
    fi
    rm -rf -- "$staging"
  fi
}

finish_docker_start() {
  if (( DETACHED )); then
    local options=()
    if (( BACKUPS )); then options+=(--backups); fi
    node --import tsx "$ROOT_DIR/ops-ts/detached_start.ts" --launch --mode "$MODE" "${options[@]}"
    # The supervisor owns shutdown and backups from here on.
    trap - INT TERM EXIT
    trap 'rm -rf -- "$LOCK_DIR"' EXIT
    docker compose "${COMPOSE_FILES[@]}" "${COMPOSE_OPTIONS[@]}" logs --tail=100 || true
    echo "[start-all] Läuft im Hintergrund. Die SSH-Verbindung kann geschlossen werden."
    echo "[start-all] Logs: docker compose ${COMPOSE_OPTIONS[*]} logs -f --tail=100"
    echo "[start-all] Beenden (inkl. Abschlussbackup bei --backups): ./start-all --stop"
    exit 0
  fi
  if (( BACKUPS )); then
    launch_bg node --import tsx "$ROOT_DIR/ops-ts/backup.ts" --loop
    BACKUP_PID=$LAST_BG_PID
  fi
  if (( ETHERPAD_ENABLED )); then
    launch_bg node --import tsx "$ROOT_DIR/ops-ts/etherpad_runtime.ts" --loop --mode "$MODE"
    ETHERPAD_PID=$LAST_BG_PID
  fi
  if (( CONVERTER_ENABLED )); then
    launch_bg node --import tsx "$ROOT_DIR/ops-ts/converter_runtime.ts" --loop
    CONVERTER_PID=$LAST_BG_PID
  fi
  STARTUP_COMPLETE=1
}

feature_summary() {
  echo "[start-all] Features: VP=$ENABLE_VP Kalender=$ENABLE_CALENDAR Mitteilungen=$ENABLE_NOTIFY Notizen=$ENABLE_NOTES Konverter=$ENABLE_CONVERTER Hintergrund=$ENABLE_BACKGROUND (Profil: $COMPOSE_PROFILE)"
}

case "$MODE" in
  docker|docker-proxy)
    feature_summary
    if [[ "$MODE" == docker-proxy ]]; then
      echo "[start-all] Starte Stack inkl. Caddy-Proxy-Profil..."
      export NTFY_BEHIND_PROXY=true
    else
      echo "[start-all] Starte Stack ohne Proxy (localhost-Testing)..."
    fi
    preserve_uploads
    docker compose "${COMPOSE_FILES[@]}" "${COMPOSE_OPTIONS[@]}" up -d --build
    if (( ENABLE_NOTIFY )); then
      bash ./sync-ntfy-users.sh "$COMPOSE_PROFILE"
    fi
    finish_docker_start
    docker compose "${COMPOSE_FILES[@]}" "${COMPOSE_OPTIONS[@]}" logs -f
    ;;
  calendar-only|vp-only)
    feature_summary
    preserve_uploads
    docker compose "${COMPOSE_FILES[@]}" "${COMPOSE_OPTIONS[@]}" up -d --build
    if (( ENABLE_NOTIFY )); then
      bash ./sync-ntfy-users.sh "$COMPOSE_PROFILE"
    fi
    finish_docker_start
    docker compose "${COMPOSE_FILES[@]}" "${COMPOSE_OPTIONS[@]}" logs -f
    ;;
  local)
    feature_summary
    echo "[start-all] Starte Entwicklungsmodus..."
    if (( CONVERTER_ENABLED )); then
      mkdir -p "$ROOT_DIR/.local-state/converter"
      chmod 700 "$ROOT_DIR/.local-state/converter"
      launch_bg node --import tsx "$ROOT_DIR/ops-ts/converter_runtime.ts" --loop
      CONVERTER_PID=$LAST_BG_PID
    fi
    if (( ENABLE_VP || ENABLE_NOTIFY )); then
      launch_bg npm run dev:all
    else
      launch_bg npm run dev
    fi
    CHILD_PID=$LAST_BG_PID
    wait "$CHILD_PID"
    ;;
  *)
    echo "Nutzung: ./start-all.sh [docker|docker-proxy|calendar-only|vp-only|local]" >&2
    exit 1
    ;;
esac
