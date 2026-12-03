import { Parser } from '../parser';

export const StBennoGymnasium = new Parser({
  AUFZÄHLUNGS_TRENNZEICHEN: ' ',
  KLASSENBEZEICHNER_PATTERN: String.raw`(?P<stufe>[1-9][0-9]?)(?P<suffix>[a-z])`,
  STUNDE_HERVERLEGT_PATTERN: String.raw`verlegt von St\.(?P<periode>\d+);`,
});

export const TolkewitzCampus = new Parser({
  AUFZÄHLUNGS_TRENNZEICHEN: ' ',
  KLASSENBEZEICHNER_PATTERN: String.raw`(?P<stufe>[1-9][0-9]?)/(?P<suffix>[1-9][0-9]?)`,
});

export const TGS6Steigerblick = new Parser({
  KLASSENBEZEICHNER_PATTERN: String.raw`(?P<stufe>0?[1-9][0-9]?)\s+(?P<suffix>[a-zA-Z])`,
});
