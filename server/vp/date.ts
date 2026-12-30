import type { LocalDate } from './models';

export function todayLocal(): LocalDate {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function addDays(day: LocalDate, count: number): LocalDate {
  const date = new Date(`${day}T12:00:00`);
  date.setDate(date.getDate() + count);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function weekday(day: LocalDate): number { return new Date(`${day}T12:00:00`).getDay(); }
export function monday(day: LocalDate): LocalDate { return addDays(day, -((weekday(day) + 6) % 7)); }
export function dateFromGerman(value: string): LocalDate {
  const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(value);
  if (!match) throw new RangeError(`Invalid date: ${value}`);
  return `${match[3]}-${match[2]}-${match[1]}`;
}
export function formatDate(day: LocalDate, format: string): string {
  const date = new Date(`${day}T12:00:00Z`);
  const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const values: Record<string, string> = {
    Y: day.slice(0, 4), y: day.slice(2, 4), m: day.slice(5, 7), d: day.slice(8, 10),
    A: weekdays[date.getUTCDay()], a: weekdays[date.getUTCDay()].slice(0, 3),
    B: months[date.getUTCMonth()], b: months[date.getUTCMonth()].slice(0, 3),
    w: String(date.getUTCDay()), j: String(Math.floor((date.getTime() - Date.UTC(date.getUTCFullYear(), 0, 1)) / 86_400_000) + 1).padStart(3, '0'),
    '%': '%',
  };
  return format.replace(/%([%YymdAaBbwj])/g, (_, directive: string) => values[directive]);
}
export function weekDates(day: LocalDate): LocalDate[] { return Array.from({ length: 5 }, (_, offset) => addDays(monday(day), offset)); }
