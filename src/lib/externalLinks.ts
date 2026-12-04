const browserOrigin = typeof window !== 'undefined' ? window.location.origin : '';

export const KALENDER_URL =
  browserOrigin || 'http://127.0.0.1:3000';
export const VERTRETUNGSPLAN_URL = '/vertretungsplan/';
