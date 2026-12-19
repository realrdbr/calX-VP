import { createHash } from 'node:crypto';
import {
  COMMON_CSS, createScriptNonce, defaultSchoolDate, escapeHtml, formatDate,
  parseDate, parseHour, renderLegalLinks, renderThemeScript, renderVpNavigation,
} from './web-utils.ts';
import { dateIso, entriesOfWeek } from './schedule-utils.ts';
import type { TimetablePlan, WeekPlans } from './schedule-utils.ts';
import { roomViewSwitch } from './room-schedule-page.ts';
import {
  baseRoomCategory,
  buildFreeRoomDetails,
  parseRoomQualityList,
  sortFreeRoomDetails,
  type FreeRoomDetail,
  type RoomCategory,
} from '../roomCategories.ts';

export type RoomQuality = RoomCategory;
export { parseRoomQualityList };

export interface RoomsPageOptions {
  freeRooms?: readonly number[] | null;
  freeRoomDetails?: readonly FreeRoomDetail[] | null;
  errorMessage?: string | null;
  loading?: boolean;
  planVersion?: string;
  logoutCsrfToken?: string | null;
  canChangePin?: boolean;
  forcePinChange?: boolean;
  isAdmin?: boolean;
  adminMode?: boolean;
  adminModeExpiresAt?: number | null;
  pinModalError?: string | null;
  pinModalChanged?: boolean;
  sessionUsername?: string | null;
  planDescription?: string;
  goodRooms?: ReadonlySet<number>;
  mediumRooms?: ReadonlySet<number>;
  badRooms?: ReadonlySet<number>;
  nonce?: string;
}

export interface RoomPlanDependencies<Plan = TimetablePlan> {
  findFreeRoomsInPlan(plan: Plan, hour: number): readonly number[];
  findOccupiedRoomsInPlan(plan: Plan, period: number): ReadonlySet<number> | readonly number[];
}

const freeRoomCache = new Map<string, readonly number[]>();

export function getRoomPlanVersion<Plan extends { zeitstempel?: Date | string | null }>(
  plan: Plan | null | undefined,
  selectedDate: Date,
  findOccupiedRoomsInPlan: (plan: Plan, period: number) => ReadonlySet<number> | readonly number[],
): string {
  const date = `${selectedDate.getFullYear()}-${String(selectedDate.getMonth() + 1).padStart(2, '0')}-${String(selectedDate.getDate()).padStart(2, '0')}`;
  if (!plan) return `loading:${date}`;
  const occupancy = Array.from({ length: 8 }, (_, index) => {
    const rooms = [...findOccupiedRoomsInPlan(plan, index + 1)].sort((a, b) => a - b);
    return [index + 1, rooms];
  });
  const digest = createHash('sha256').update(JSON.stringify(occupancy)).digest('hex');
  const stamp = plan.zeitstempel instanceof Date ? plan.zeitstempel.toISOString() : plan.zeitstempel ?? '';
  return `${date}:${stamp}:${digest}`;
}

export function describeRoomPlan(plan: { week_type?: string; zeitstempel?: Date | string | null } | null | undefined): string {
  if (!plan) return '';
  if (plan.week_type) return '';
  const stamp = plan.zeitstempel ? new Date(plan.zeitstempel) : null;
  return `Vertretungsplan${stamp && !Number.isNaN(stamp.getTime()) ? ` ${formatDate(stamp, true)} ${String(stamp.getHours()).padStart(2, '0')}:${String(stamp.getMinutes()).padStart(2, '0')}` : ''}`;
}

export function getRoomQuality(room: number, options: Pick<RoomsPageOptions, 'goodRooms' | 'mediumRooms' | 'badRooms'> = {}): RoomQuality {
  return baseRoomCategory(room, {
    goodRooms: options.goodRooms ?? new Set(),
    mediumRooms: options.mediumRooms ?? new Set(),
    badRooms: options.badRooms ?? new Set(),
  });
}

export function sortRoomsByQuality(
  rooms: readonly number[],
  options: Pick<RoomsPageOptions, 'goodRooms' | 'mediumRooms' | 'badRooms'> = {},
): number[] {
  const order: Record<RoomQuality, number> = { sss: 0, good: 1, medium: 2, bad: 3, unknown: 4 };
  return [...rooms].sort((a, b) => order[getRoomQuality(a, options)] - order[getRoomQuality(b, options)] || a - b);
}

function validFreeRoomDetails(value: unknown): FreeRoomDetail[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): FreeRoomDetail[] => {
    if (!item || typeof item !== 'object') return [];
    const record = item as Record<string, unknown>;
    const room = Number(record.room);
    const category = String(record.category) as RoomQuality;
    const baseCategory = String(record.baseCategory) as RoomQuality;
    const consecutive = Number(record.consecutive);
    if (!Number.isFinite(room) || !['sss', 'good', 'medium', 'bad', 'unknown'].includes(category)) return [];
    return [{
      room,
      category,
      baseCategory: ['sss', 'good', 'medium', 'bad', 'unknown'].includes(baseCategory) ? baseCategory : category,
      consecutive: Number.isFinite(consecutive) && consecutive > 0 ? consecutive : 1,
      nextLesson: record.nextLesson === true,
    }];
  });
}

export function getFreeRoomsForPage<Plan extends { zeitstempel?: Date | string | null }>(
  plan: Plan,
  selectedDate: Date,
  selectedHour: number,
  dependencies: RoomPlanDependencies<Plan>,
): number[] {
  const version = getRoomPlanVersion(plan, selectedDate, dependencies.findOccupiedRoomsInPlan);
  const key = `${dateIso(selectedDate)}|${version}|${selectedHour}`;
  const cached = freeRoomCache.get(key);
  if (cached) return [...cached];
  const rooms = [...dependencies.findFreeRoomsInPlan(plan, selectedHour)];
  freeRoomCache.set(key, rooms);
  if (freeRoomCache.size > 160) {
    freeRoomCache.clear();
    freeRoomCache.set(key, rooms);
  }
  return rooms;
}

export function clearRoomResultCache(): void {
  freeRoomCache.clear();
}

export function warmFreeRoomResultsFromCache<Plan extends { zeitstempel?: Date | string | null }>(
  dependencies: RoomPlanDependencies<Plan> & { getRoomPlan(date: Date, options: { refresh: false }): Plan | null },
  anchorDate = new Date(),
): number {
  const schoolDay = defaultSchoolDate(anchorDate);
  const monday = new Date(schoolDay);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  let warmed = 0;
  for (const weekOffset of [0, 7]) for (let offset = 0; offset < 5; offset += 1) {
    const date = new Date(monday);
    date.setDate(date.getDate() + weekOffset + offset);
    const plan = dependencies.getRoomPlan(date, { refresh: false });
    if (!plan) continue;
    for (let hour = 1; hour <= 8; hour += 1) {
      getFreeRoomsForPage(plan, date, hour, dependencies);
      warmed += 1;
    }
  }
  return warmed;
}

export function renderRoomsPage(selectedDate: Date, selectedHour: number, options: RoomsPageOptions = {}): string {
  const nonce = options.nonce ?? createScriptNonce();
  const roomSwitch = roomViewSwitch(selectedDate, undefined, { free: true });
  const roomSets = {
    goodRooms: options.goodRooms ?? new Set<number>(),
    mediumRooms: options.mediumRooms ?? new Set<number>(),
    badRooms: options.badRooms ?? new Set<number>(),
  };
  const providedDetails = validFreeRoomDetails(options.freeRoomDetails);
  const roomDetails = options.freeRooms == null
    ? []
    : providedDetails.length
      ? sortFreeRoomDetails(providedDetails)
      : buildFreeRoomDetails({
        freeRoomsByHour: { [selectedHour]: [...options.freeRooms] },
        selectedPeriod: selectedHour,
        categories: roomSets,
      });
  const labelForCategory = (category: RoomQuality): string => (
    category === 'sss' ? 'SSS'
      : category === 'good' ? 'Gut'
        : category === 'medium' ? 'Mittel gut'
          : category === 'bad' ? 'Schlecht' : 'Ohne Kategorie'
  );
  const roomCards = roomDetails.length
    ? roomDetails.map(detail => {
      const room = detail.room;
      const target = `/raeume?${new URLSearchParams({ woche: dateIso(selectedDate), raum: String(room) }).toString()}`;
      const title = detail.nextLesson
        ? `${labelForCategory(detail.category)} · In der Folgestunde Unterricht`
        : `${labelForCategory(detail.category)} · Raumplan öffnen`;
      return `<a class="room-card room-card--${detail.category}${detail.nextLesson ? ' room-card--next-lesson' : ''}" href="${escapeHtml(target)}" title="${escapeHtml(title)}">${room}${detail.nextLesson ? '<span class="room-next-marker">Folgestunde</span>' : ''}</a>`;
    }).join('\n')
    : options.freeRooms == null ? '' : '<p class="empty">In dieser Stunde wurde kein freier Raum gefunden.</p>';
  const freeRoomsCount = options.freeRooms == null ? null : roomDetails.length;
  let result = '';
  if (options.errorMessage) {
    result = `<section class="message message--error"><h2>Keine Daten verfügbar</h2><p>${escapeHtml(options.errorMessage)}</p></section>`;
  } else if (options.loading) {
    result = '<section class="message"><h2>Plandaten werden aktualisiert</h2><p>Gespeicherte Daten sind noch nicht vorhanden. Die Ansicht aktualisiert sich automatisch, sobald der Plan geladen wurde.</p></section>';
  } else if (freeRoomsCount !== null) {
    const hasNextLesson = roomDetails.some(detail => detail.nextLesson);
    const legend = `<div class="legend"><span><span class="legend-dot legend-dot--sss"></span>SSS</span><span><span class="legend-dot legend-dot--good"></span>Gut</span><span><span class="legend-dot legend-dot--medium"></span>Mittel gut</span><span><span class="legend-dot legend-dot--bad"></span>Schlecht</span><span><span class="legend-dot legend-dot--unknown"></span>Ohne Kategorie</span>${hasNextLesson ? '<span><span class="legend-next"></span>Unterricht in der Folgestunde</span>' : ''}</div>`;
    result = `<section class="result"><h2>Freie Räume in der ${selectedHour}. Stunde</h2><p class="summary">Datum: ${formatDate(selectedDate, true)} · Anzahl freier Räume: ${freeRoomsCount}</p><p class="summary">${escapeHtml(options.planDescription ?? '')}</p>${legend}<div class="room-grid">${roomCards}</div></section>`;
  }
  const hours = Array.from({ length: 8 }, (_, index) => index + 1)
    .map(hour => `<option value="${hour}"${hour === selectedHour ? ' selected' : ''}>${hour}. Stunde</option>`).join('');
  const safePlanVersion = JSON.stringify(options.planVersion ?? '').replace(/</g, '\\u003c');
  const versionScript = options.planVersion
    ? `<script nonce="${escapeHtml(nonce)}">(()=>{const initialVersion=${safePlanVersion};let uncertain=false;setInterval(()=>fetch("/api/room-version?datum=${dateIso(selectedDate)}",{cache:"no-store"}).then(response=>{if(!response.ok)throw new Error("Plandaten nicht erreichbar");return response.json()}).then(data=>{if(uncertain||data.version!==initialVersion)location.reload()}).catch(()=>{uncertain=true;const result=document.querySelector(".result");if(result)result.innerHTML="<h2>Raumbelegung derzeit nicht überprüfbar</h2><p>Die Verbindung wird erneut geprüft.</p>"}),5000)})();</script>`
    : '';
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="/icons/favicon.png" type="image/png"><title>Freie Räume</title><style>${COMMON_CSS}

        main {
            width: min(1320px, calc(100% - 24px));
        }

        .result {
            padding: 22px;
            background: var(--surface);
            border: 1px solid var(--border);
            border-radius: 8px;
        }

        .result h2 {
            margin: 0 0 8px;
        }

        .summary {
            margin: 0 0 16px;
            color: var(--muted);
        }

        .legend {
            display: flex;
            flex-wrap: wrap;
            gap: 14px;
            margin-bottom: 20px;
            color: var(--muted);
            font-size: 0.95rem;
            font-weight: 700;
        }

        .legend span {
            display: inline-flex;
            align-items: center;
            gap: 7px;
        }

        .legend-dot {
            width: 12px;
            height: 12px;
            border-radius: 999px;
            border: 1px solid transparent;
        }

        .legend-dot--good {
            background: var(--good-bg);
            border-color: var(--good-border);
        }

        .legend-dot--medium {
            background: var(--medium-bg);
            border-color: var(--medium-border);
        }

        .legend-dot--bad {
            background: var(--bad-bg);
            border-color: var(--bad-border);
        }

        .legend-dot--sss {
            background: var(--sss-bg);
            border-color: var(--sss-border);
        }

        .legend-dot--unknown {
            background: var(--unknown-bg);
            border-color: var(--unknown-border);
        }

        .legend-next {
            width: 0;
            height: 0;
            border-top: 5px solid transparent;
            border-bottom: 5px solid transparent;
            border-left: 8px solid var(--primary);
        }

        .room-grid {
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(86px, 1fr));
            gap: 12px;
        }

        .room-card {
            display: block;
            padding: 14px 10px;
            text-align: center;
            border-radius: 6px;
            font-size: 1.15rem;
            font-weight: 900;
            border: 1px solid transparent;
            text-decoration: none;
        }

        .room-card:hover {
            filter: brightness(.97);
        }

        .room-card--sss {
            background: var(--sss-bg);
            border-color: var(--sss-border);
            color: var(--sss-text);
        }

        .room-card--good {
            background: var(--good-bg);
            border-color: var(--good-border);
            color: var(--good-text);
        }

        .room-card--next-lesson {
            box-shadow: inset 0 0 0 2px var(--primary);
        }

        .room-next-marker {
            display: block;
            margin-top: 4px;
            font-size: .58rem;
            font-weight: 750;
            letter-spacing: .04em;
            line-height: 1.15;
            text-transform: uppercase;
        }

        .room-card--medium {
            background: var(--medium-bg);
            border-color: var(--medium-border);
            color: var(--medium-text);
        }

        .room-card--bad {
            background: var(--bad-bg);
            border-color: var(--bad-border);
            color: var(--bad-text);
        }

        .room-card--unknown {
            background: var(--unknown-bg);
            border-color: var(--unknown-border);
            color: var(--unknown-text);
        }

        @media (max-width: 620px) {
            .room-grid {
                grid-template-columns: repeat(auto-fill, minmax(72px, 1fr));
                gap: 10px;
            }

            .room-card {
                padding: 12px 8px;
                font-size: 1rem;
            }
        }
    </style></head><body><main><header class="topbar"><div class="brand"><h1>Raumplan</h1>${renderIdentity(options.sessionUsername)}</div>${renderNavigation(options, nonce)}</header><section class="panel"><div class="free-room-controls"><form method="get" action="/raeume" class="form-row"><input type="hidden" name="frei" value="1"><label>Datum<input type="date" name="datum" value="${dateIso(selectedDate)}"></label><label>Stunde<select name="stunde">${hours}</select></label><button type="submit">Anzeigen</button></form>${roomSwitch}</div></section>${result}</main>${renderThemeScript(nonce)}${versionScript}</body></html>`;
}

export interface FreeRoomRequest {
  date?: string | null;
  hour?: string | null;
}

export function parseFreeRoomRequest(request: FreeRoomRequest, now = new Date()): { date: Date; hour: number } {
  return { date: parseDate(request.date, now), hour: parseHour(request.hour) };
}

function renderIdentity(username?: string | null): string {
  return username ? `<div class="session-user-identity"><span>${escapeHtml(username)}</span></div>` : '';
}

function renderNavigation(options: RoomsPageOptions, nonce: string): string {
  const csrf = options.logoutCsrfToken;
  const canChangePin = Boolean(options.canChangePin && csrf);
  const pinModal = canChangePin
    ? `<dialog class="pin-modal"${options.forcePinChange || options.pinModalError || options.pinModalChanged ? ' open' : ''} data-pin-modal data-force-pin-change="${options.forcePinChange ? '1' : '0'}"><form method="post" action="/pin-aendern"><input type="hidden" name="csrf_token" value="${escapeHtml(csrf!)}"><h2>Persönliche PIN festlegen</h2>${options.pinModalError ? `<p>${escapeHtml(options.pinModalError)}</p>` : options.pinModalChanged ? '<p>Deine PIN wurde geändert.</p>' : ''}<label>Neue PIN<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{4}" minlength="4" maxlength="4" required autocomplete="new-password"></label><label>Neue PIN wiederholen<input name="pin_confirm" type="password" inputmode="numeric" pattern="[0-9]{4}" minlength="4" maxlength="4" required autocomplete="new-password"></label><button type="submit">PIN speichern</button>${options.forcePinChange ? '<button type="submit" formaction="/logout" formnovalidate>Abmelden</button>' : '<button type="button" data-pin-modal-close>Schließen</button>'}${renderLegalLinks()}</form></dialog><script nonce="${escapeHtml(nonce)}">(()=>{const dialog=document.querySelector('[data-pin-modal]');if(!dialog)return;const force=dialog.dataset.forcePinChange==='1';document.querySelectorAll('[data-pin-modal-open]').forEach(button=>button.addEventListener('click',()=>dialog.showModal()));document.querySelectorAll('[data-pin-modal-close]').forEach(button=>button.addEventListener('click',()=>{if(!force)dialog.close()}));dialog.addEventListener('cancel',event=>{if(force)event.preventDefault()});dialog.querySelectorAll('input[type=password]').forEach(input=>input.addEventListener('input',()=>input.value=input.value.replace(/\\D/g,'').slice(0,4)))})();</script>`
    : '';
  return renderVpNavigation({
    active: 'rooms',
    sessionUsername: options.sessionUsername,
    csrfToken: csrf,
    canChangePin,
    isAdmin: options.isAdmin,
    adminMode: options.adminMode,
    adminModeExpiresAt: options.adminModeExpiresAt,
    pinModal,
  });
}

export { entriesOfWeek };
export type { WeekPlans };
