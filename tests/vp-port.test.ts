import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  Parser, Vertretungsplan, VertretungsplanZugang, ResourceNotFound, Unauthorized,
  addDays, monday, todayLocal, fetch_weekly_plans, PlanDataService, Stunde, is_cancelled, detail_signature,
  parse_school_weeks, set_school_weeks, reset_school_weeks, adjacent_school_week, school_week, docker_gateways, client_ip,
  refresh_proxy_hosts, reset_proxy_dns_cache, kurse_from_pages, tutoren_from_pages, find_free_rooms_in_plan,
  toPageCompatiblePlan,
} from '../server/vp';

test('parser expands configured class ranges and preserves malformed ranges', () => {
  const parser = new Parser();
  assert.deepEqual(parser.slice_aufzählung('5a-5c 10a-10b'), ['5a', '5b', '5c', '10a', '10b']);
  assert.deepEqual(parser.clone({ BINDESTRICHE_ALS_BEREICHE_INTERPRETIEREN: false }).slice_aufzählung('5a-5c'), ['5a-5c']);
  assert.deepEqual(parser.slice_aufzählung('Q1-Q3'), ['Q1-Q3']);
  assert.deepEqual(new Parser({ KLASSENBEZEICHNER_PATTERN: String.raw`(?P<stufe>\d+)/(?P<suffix>\d+)` }).slice_aufzählung('5/1-5/3'), ['5/1', '5/2', '5/3']);
});

test('XML model retains cancellation, class merge, timestamp and free-day shapes', () => {
  const plan = Vertretungsplan.from_xml(`<VpMobil><Kopf><planart>K</planart><DatumPlan>Montag, 05. Oktober 2026</DatumPlan><zeitstempel>04.10.2026, 21:03</zeitstempel></Kopf>
    <FreieTage><ft>261006</ft></FreieTage><ZusatzInfo><ZiZeile>Info</ZiZeile><ZiZeile>zweite Zeile</ZiZeile></ZusatzInfo>
    <Klassen><Kl><Kurz>5a</Kurz><Pl><Std><St>1</St><Fa>---</Fa><Le/><Ra/><If>Entfällt</If></Std></Pl></Kl>
    <Kl><Kurz>5b</Kurz><Pl><Std><St>1</St><Fa>---</Fa><Le/><Ra/><If>Entfällt</If></Std></Pl></Kl></Klassen></VpMobil>`);
  assert.equal(plan.datum, '2026-10-05');
  assert.equal(plan.zeitstempel, '2026-10-04T21:03:00');
  assert.deepEqual(plan.freieTage, ['2026-10-06']);
  assert.equal(plan.zusatzinfo, 'Info\nzweite Zeile');
  assert.equal(plan.stunden.length, 2);
  assert.deepEqual(plan.stunden.map(lesson => lesson.klassen), [['5a'], ['5b']]);
  assert.equal(plan.stunden[0].ausfall, true);
  assert.equal(plan.to_xml_string('K').includes('<ft>261006</ft>'), true);
  assert.equal(is_cancelled(plan.stunden[0]), true);
  assert.deepEqual(detail_signature(plan.stunden[0]), [true, true, 'Entfällt']);
});

test('page getter converts Map-based SDK plans to Records without changing the model API', async () => {
  const cacheDir = '.vp-port-page-shape-test';
  fs.rmSync(cacheDir, { recursive: true, force: true });
  const sdkPlan = Vertretungsplan.from_xml(`<VpMobil><Kopf><planart>K</planart><DatumPlan>Montag, 05. Oktober 2026</DatumPlan>
    <zeitstempel>04.10.2026, 21:03</zeitstempel></Kopf><Klassen><Kl><Kurz>11</Kurz>
    <Pl><Std><St>1</St><Beginn>08:00</Beginn><Ende>08:45</Ende><Fa>MA</Fa><Le>AB</Le><Ra>101</Ra></Std></Pl>
    <KlStunden><KlSt ZeitVon="08:00" ZeitBis="08:45">1</KlSt></KlStunden>
    <Unterricht><Ue><UeNr UeLe="AB" UeGr="MA" UeFa="Mathe">42</UeNr></Ue></Unterricht>
    </Kl></Klassen></VpMobil>`);
  const service = new PlanDataService({ cacheDir, dailyFetcher: async () => sdkPlan, weeklyFetcher: async () => new Map() });
  try {
    const pagePlan = await service.get_plan_for_page(todayLocal());
    const pageClasses = pagePlan.klassen as Record<string, { stunden: Record<string, Array<{ fach: string }>>; kurse: Record<string, unknown> }>;
    assert.equal(sdkPlan.klassen instanceof Map, true);
    assert.equal(sdkPlan.klassen.get('11')?.stunden instanceof Map, true);
    assert.equal(pagePlan.datum, '2026-10-05');
    assert.equal(pagePlan.zeitplan instanceof Map, false);
    assert.deepEqual(pagePlan.zeitplan?.['1'], ['08:00', '08:45']);
    assert.equal(pageClasses['11'].stunden['1'][0].fach, 'MA');
    assert.equal(typeof pageClasses['11'].kurse, 'object');
    assert.equal(pagePlan.klassen instanceof Map, false);
    assert.equal(toPageCompatiblePlan(sdkPlan).klassen instanceof Map, false);
    assert.equal((await service.get_cached_plan_for_page(todayLocal()))?.klassen instanceof Map, false);
    assert.equal((await service.get_room_plan_for_page(todayLocal(), false))?.zeitplan instanceof Map, false);
    assert.equal(service.get_cached_plan_for_worker(todayLocal())?.klassen instanceof Map, false);
  } finally { fs.rmSync(cacheDir, { recursive: true, force: true }); service.reset_memory_caches(); }
});

test('VpMobil access uses Basic auth and maps 401 and 404 to SDK errors', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; auth: string | null }> = [];
  globalThis.fetch = (async (input, init) => {
    calls.push({ url: String(input), auth: new Headers(init?.headers).get('authorization') });
    return new Response('<VpMobil><Kopf/></VpMobil>', { status: 200 });
  }) as typeof fetch;
  try {
    const access = new VertretungsplanZugang(123, 'name', 'secret');
    await access.fetch('2026-10-05');
    assert.equal(calls[0].url, 'https://stundenplan24.de/123/mobil/mobdaten/PlanKl20261005.xml');
    assert.equal(calls[0].auth, `Basic ${Buffer.from('name:secret').toString('base64')}`);
    globalThis.fetch = (async () => new Response('', { status: 401 })) as typeof fetch;
    await assert.rejects(access.fetch('2026-10-05'), Unauthorized);
    globalThis.fetch = (async () => new Response('', { status: 404 })) as typeof fetch;
    await assert.rejects(access.fetch('2026-10-05'), ResourceNotFound);
  } finally { globalThis.fetch = originalFetch; }
});

test('weekly client chooses the nearest available XML after a 404 and filters A/B week', async () => {
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = (async input => {
    const url = String(input); requests.push(url);
    if (url.endsWith('SPlanKl_Basis.xml')) return new Response(`<splan><Sw SwDatumVon="24.08.2026" SwDatumBis="28.08.2026" SwWo="B">2</Sw><Sw SwDatumVon="17.08.2026" SwDatumBis="21.08.2026" SwWo="A">1</Sw></splan>`);
    if (url.endsWith('SPlanKl_Sw2.xml')) return new Response('', { status: 404 });
    return new Response(`<splan><Klassen><Kl><Kurz>11</Kurz><Stunden><St StZeit="08:00" StZeitBis="08:45">1</St></Stunden><Pl>
      <Std><PlTg>1</PlTg><PlSt>1</PlSt><PlFa>MA1</PlFa><PlLe>Kön</PlLe><PlWo>B</PlWo></Std>
      <Std><PlTg>1</PlTg><PlSt>1</PlSt><PlFa>MA2</PlFa><PlWo>A</PlWo></Std>
    </Pl></Kl></Klassen></splan>`);
  }) as typeof fetch;
  try {
    const plans = await fetch_weekly_plans({ schulnummer: 1, benutzername: 'user', passwort: 'pw' }, '2026-08-24');
    const plan = plans.get('2026-08-24')!;
    assert.equal(plan.week_type, 'B');
    assert.equal(plan.klassen.get('11')?.stunden.get(1)?.[0].fach, 'MA1');
    assert.equal(plan.klassen.get('11')?.stunden.get(1)?.[0].lehrer[0], 'Kön');
    const pagePlan = toPageCompatiblePlan(plan);
    assert.equal(pagePlan.klassen instanceof Map, false);
    assert.equal((pagePlan.klassen as Record<string, { stunden: Record<string, unknown> }>)['11'].stunden instanceof Map, false);
    assert.deepEqual(pagePlan.zeitplan?.['1'], ['08:00', '08:45']);
    assert.equal(requests.length, 3);
  } finally { globalThis.fetch = originalFetch; }
});

test('daily cache keeps cached plan on network errors and respects timestamp freshness', async () => {
  const cacheDir = '.vp-port-cache-test';
  fs.rmSync(cacheDir, { recursive: true, force: true });
  const service = new PlanDataService({ cacheDir, dailyFetcher: async () => { throw new Error('offline'); }, logger: () => {} });
  const day = todayLocal();
  const cached = { zeitstempel: `${day}T08:00:00` };
  service.save_plan_to_cache(day, cached);
  try {
    assert.deepEqual(await service.fetch_plan(day), cached);
    assert.equal((await service.get_plan_for_page(day) as { zeitstempel: string }).zeitstempel, cached.zeitstempel);
  } finally { fs.rmSync(cacheDir, { recursive: true, force: true }); service.reset_memory_caches(); }
});

test('room availability excludes cancellations, expands room intervals and rejects mismatched dates', async () => {
  const plan = Vertretungsplan.from_xml(`<VpMobil><Kopf><planart>K</planart></Kopf><Klassen><Kl><Kurz>11</Kurz><Pl>
    <Std><St>1</St><Fa>MA</Fa><Le>AB</Le><Ra>101-103</Ra></Std>
    <Std><St>1</St><Fa>---</Fa><Le/><Ra/><If>Entfällt</If></Std>
  </Pl></Kl></Klassen></VpMobil>`);
  assert.deepEqual(find_free_rooms_in_plan(plan, 1, [101, 102, 103, 104]), [104]);
  const wrongDay = new PlanDataService({ dailyFetcher: async () => ({ datum: '2026-10-06' }), weeklyFetcher: async () => new Map() });
  await assert.rejects(wrongDay.fetch_room_plan('2026-10-05'), /Plandatum/);
});

test('school-week index validates ranges and navigation skips unpublished weeks', () => {
  const basis = `<splan><Sw SwDatumVon="05.10.2026" SwDatumBis="09.10.2026">8</Sw><Sw SwDatumVon="26.10.2026" SwDatumBis="30.10.2026">9</Sw></splan>`;
  const parsed = parse_school_weeks(basis);
  assert.deepEqual(parsed, ['2026-10-05', '2026-10-26']);
  set_school_weeks(parsed);
  assert.equal(adjacent_school_week(parsed[0]), parsed[1]);
  assert.equal(school_week('2026-10-12', '2026-10-01'), parsed[1]);
  assert.throws(() => parse_school_weeks('<splan/>'), /Empty school week index/);
  reset_school_weeks();
});

test('proxy trust follows forwarded chain from the peer and trusts one Docker gateway', async () => {
  assert.deepEqual([...docker_gateways('eth0 00000000 010012AC 0003\neth1 00FB1EAC 00000000 0001')], ['172.18.0.1']);
  const trusted = (value: string) => ['127.0.0.1', '172.18.0.1'].includes(value);
  assert.equal(client_ip('::ffff:127.0.0.1', '1.2.3.4, 198.51.100.8', trusted), '198.51.100.8');
  assert.equal(client_ip('127.0.0.1', 'bad-ip, 198.51.100.8', trusted), '127.0.0.1');
  assert.equal(client_ip('172.18.0.9', '198.51.100.8', trusted), '172.18.0.9');
  reset_proxy_dns_cache();
  await refresh_proxy_hosts(['proxy'], async () => ['::ffff:c633:6408']);
  assert.equal(client_ip('::ffff:198.51.100.8', '', trusted), '198.51.100.8');
});

test('Einzplaene parser validates tables and extracts course/tutor names', () => {
  const pages = [{
    text: 'Schulname Beispiel\nPlan für Schülerin: Vulliet, Élise Tutor: Ah',
    extractTables: () => [[['Stunde', 'Montag'], ['1', 'MA LK']]],
  }];
  assert.deepEqual(kurse_from_pages(pages), { MA: [['Élise', 'Vulliet']] });
  assert.deepEqual(tutoren_from_pages(pages), { Ah: [['Élise', 'Vulliet']] });
  assert.throws(() => tutoren_from_pages([{ text: 'not a pdf' }]), /unbekannte Weise/);
});

test('date helpers use local ISO calendar values', () => {
  assert.equal(monday('2026-10-07'), '2026-10-05');
  assert.equal(addDays('2026-10-05', 1), '2026-10-06');
});
