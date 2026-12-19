import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFreeRoomDetails,
  findClassLessonRoomsInPlan,
  parseRoomQualityList,
  promoteRoomCategory,
  roomCategoryForConsecutive,
} from '../server/vp/roomCategories.ts';
import { renderRoomsPage } from '../server/vp/pages/rooms-page.ts';

const categories = {
  goodRooms: parseRoomQualityList('["109","118"]'),
  mediumRooms: parseRoomQualityList('[101]'),
  badRooms: parseRoomQualityList('[105]'),
};

test('room details promote only at 4, 6 or 8 consecutive hours and sort by category, streak and room number', () => {
  assert.deepEqual([...categories.goodRooms], [109, 118]);
  assert.equal(promoteRoomCategory('bad'), 'medium');
  assert.equal(promoteRoomCategory('medium'), 'good');
  assert.equal(promoteRoomCategory('good'), 'sss');
  assert.equal(promoteRoomCategory('unknown'), 'unknown');

  assert.equal(roomCategoryForConsecutive('bad', 2), 'bad');
  assert.equal(roomCategoryForConsecutive('medium', 2), 'medium');
  assert.equal(roomCategoryForConsecutive('good', 2), 'good');
  assert.equal(roomCategoryForConsecutive('bad', 4), 'medium');
  assert.equal(roomCategoryForConsecutive('medium', 4), 'medium');
  assert.equal(roomCategoryForConsecutive('good', 4), 'good');
  assert.equal(roomCategoryForConsecutive('bad', 6), 'medium');
  assert.equal(roomCategoryForConsecutive('medium', 6), 'good');
  assert.equal(roomCategoryForConsecutive('good', 6), 'good');
  assert.equal(roomCategoryForConsecutive('bad', 8), 'medium');
  assert.equal(roomCategoryForConsecutive('medium', 8), 'good');
  assert.equal(roomCategoryForConsecutive('good', 8), 'sss');
  assert.equal(roomCategoryForConsecutive('unknown', 8), 'unknown');

  const details = buildFreeRoomDetails({
    freeRoomsByHour: {
      1: [105, 101, 118, 109, 199],
      2: [105, 101, 118, 109],
      3: [105, 101, 118],
      4: [105, 101, 118],
      5: [101, 118],
      6: [101, 118],
      7: [118],
      8: [118],
    },
    selectedPeriod: 1,
    categories,
    nextLessonRooms: new Set([118, 109, 105]),
  });

  assert.deepEqual(details.map(detail => detail.room), [118, 101, 109, 105, 199]);
  assert.deepEqual(details.map(detail => detail.category), ['sss', 'good', 'good', 'medium', 'unknown']);
  assert.deepEqual(details.map(detail => detail.consecutive), [8, 6, 2, 4, 1]);
  assert.deepEqual(details.map(detail => detail.nextLesson), [true, false, true, true, false]);
  assert.equal(details[0].baseCategory, 'good');
  assert.equal(details[1].baseCategory, 'medium');
  assert.equal(details[2].baseCategory, 'good');
  assert.equal(details[3].baseCategory, 'bad');
});

test('next lesson room detection follows the session class and ignores cancelled lessons', () => {
  const plan = {
    klassen: {
      '10a': {
        stunden: {
          4: [
            { fach: 'Mathe', lehrer: ['AB'], räume: ['109', '201-203'] },
            { fach: '', lehrer: [], räume: [], info: 'Entfall' },
          ],
          5: [{ fach: 'Bio', lehrer: ['CD'], räume: ['A118'] }],
        },
      },
      '10b': { stunden: { 4: [{ fach: 'Deutsch', lehrer: ['EF'], räume: ['105'] }] } },
    },
  };
  assert.deepEqual([...findClassLessonRoomsInPlan(plan, '10A', 4)].sort((a, b) => a - b), [109, 201, 202, 203]);
  assert.deepEqual([...findClassLessonRoomsInPlan(plan, '10a', 5)], [118]);
  assert.deepEqual([...findClassLessonRoomsInPlan(plan, '11c', 4)], []);
  assert.deepEqual([...findClassLessonRoomsInPlan(plan, '10', 4)].sort((a, b) => a - b), [109, 201, 202, 203]);
  assert.deepEqual(
    [...findClassLessonRoomsInPlan(plan, '10a', 4, { subjectKeys: new Set(['subject:Mathe']) })].sort((a, b) => a - b),
    [109, 201, 202, 203],
  );
  assert.deepEqual([...findClassLessonRoomsInPlan(plan, '10a', 4, { subjectKeys: new Set(['subject:Bio']) })], []);
  assert.deepEqual(
    [...findClassLessonRoomsInPlan(plan, '10a', 4, { subjectKeys: new Set() })].sort((a, b) => a - b),
    [109, 201, 202, 203],
  );
  assert.deepEqual([...findClassLessonRoomsInPlan(plan, '10a', 5, { courseIds: new Set(['Bio']) })], [118]);
  assert.deepEqual([...findClassLessonRoomsInPlan(plan, '10a', 5, { courseIds: new Set(['Mathe']) })], []);
});

test('legacy free-room page renders SSS colors, next-lesson marker and room-plan links', () => {
  const html = renderRoomsPage(new Date(2026, 8, 14), 1, {
    freeRooms: [118, 101, 109],
    freeRoomDetails: buildFreeRoomDetails({
      freeRoomsByHour: {
        1: [118, 101, 109],
        2: [118, 101, 109],
        3: [118, 101, 109],
        4: [118, 101, 109],
        5: [118, 101],
        6: [118, 101],
        7: [118],
        8: [118],
      },
      selectedPeriod: 1,
      categories,
      nextLessonRooms: new Set([109]),
    }),
    ...categories,
    planVersion: 'v1',
    nonce: 'roomnonce',
  });
  assert.match(html, /room-card--sss/);
  assert.match(html, /room-card--next-lesson/);
  assert.match(html, /Folgestunde/);
  assert.match(html, /href="\/raeume\?woche=2026-09-14&amp;raum=118"/);
  assert.match(html, /legend-dot--sss/);
});
