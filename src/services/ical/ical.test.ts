// Tests du calendrier iCal (issue #58) : événement simple, répétition, séance déplacée et
// séance supprimée, journée entière, autre fuseau horaire. Ils demandent `ical.js` :
// `pnpm add ical.js` avant `pnpm test`.
import { describe, expect, it } from "vitest";

import i18n from "@/lib/i18n";
import { weekStart } from "@/lib/week";

import { MAX_EXPANDED_OCCURRENCES_TOTAL, parseIcs } from "./parse";

// Semaine du lundi 12 janvier 2026 (heure d'hiver, Europe/Paris : UTC+1).
const MONDAY = new Date(2026, 0, 12);

const wrap = (body: string) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Pieride//Tests//FR",
    body,
    "END:VCALENDAR",
  ].join("\r\n");

describe("calendrier iCal", () => {
  it("lit un événement simple, avec son lieu et sa description", async () => {
    const courses = await parseIcs(
      wrap(
        [
          "BEGIN:VEVENT",
          "UID:reunion@example",
          "DTSTART:20260112T100000Z",
          "DTEND:20260112T110000Z",
          "SUMMARY:Réunion de famille",
          "LOCATION:Chez mamie",
          "DESCRIPTION:Apporter le gâteau.",
          "END:VEVENT",
        ].join("\r\n")
      ),
      MONDAY
    );
    expect(courses).toHaveLength(1);
    const [course] = courses;
    expect(course?.id).toBe("reunion@example@2026-01-12T10:00:00.000Z");
    expect(course?.subject).toBe("Réunion de famille");
    expect(course?.from).toEqual(new Date("2026-01-12T10:00:00.000Z"));
    expect(course?.to).toEqual(new Date("2026-01-12T11:00:00.000Z"));
    expect(course?.room).toBe("Chez mamie");
    expect(course?.description).toBe("Apporter le gâteau.");
    expect(course?.allDay).toBeUndefined();
  });

  it("déplie une répétition hebdomadaire, une occurrence par semaine", async () => {
    const courses = await parseIcs(
      wrap(
        [
          "BEGIN:VEVENT",
          "UID:sport@example",
          "DTSTART:20260112T180000Z",
          "DTEND:20260112T193000Z",
          "RRULE:FREQ=WEEKLY;COUNT=3",
          "SUMMARY:Sport",
          "END:VEVENT",
        ].join("\r\n")
      ),
      MONDAY
    );
    expect(courses).toHaveLength(1);
    expect(courses[0]?.from).toEqual(new Date("2026-01-12T18:00:00.000Z"));
    const next = await parseIcs(
      wrap(
        [
          "BEGIN:VEVENT",
          "UID:sport@example",
          "DTSTART:20260112T180000Z",
          "DTEND:20260112T193000Z",
          "RRULE:FREQ=WEEKLY;COUNT=3",
          "SUMMARY:Sport",
          "END:VEVENT",
        ].join("\r\n")
      ),
      new Date(2026, 0, 19)
    );
    expect(next).toHaveLength(1);
    expect(next[0]?.id).not.toBe(courses[0]?.id);
    expect(next[0]?.from).toEqual(new Date("2026-01-19T18:00:00.000Z"));
  });

  it("déplace une séance (RECURRENCE-ID) sans garder l'ancienne", async () => {
    const courses = await parseIcs(
      wrap(
        [
          "BEGIN:VEVENT",
          "UID:cours@example",
          "DTSTART:20260112T090000Z",
          "DTEND:20260112T100000Z",
          "RRULE:FREQ=WEEKLY;COUNT=2",
          "SUMMARY:Cours déplacé",
          "END:VEVENT",
          "BEGIN:VEVENT",
          "UID:cours@example",
          "RECURRENCE-ID:20260119T090000Z",
          "DTSTART:20260119T140000Z",
          "DTEND:20260119T150000Z",
          "SUMMARY:Cours déplacé",
          "END:VEVENT",
        ].join("\r\n")
      ),
      new Date(2026, 0, 19)
    );
    expect(courses).toHaveLength(1);
    expect(courses[0]?.from).toEqual(new Date("2026-01-19T14:00:00.000Z"));
  });

  it("supprime une séance (EXDATE) et marque une séance annulée", async () => {
    const courses = await parseIcs(
      wrap(
        [
          "BEGIN:VEVENT",
          "UID:annule@example",
          "DTSTART:20260112T090000Z",
          "DTEND:20260112T100000Z",
          "RRULE:FREQ=WEEKLY;COUNT=2",
          "EXDATE:20260119T090000Z",
          "SUMMARY:Séance supprimée",
          "END:VEVENT",
          "BEGIN:VEVENT",
          "UID:seul@example",
          "DTSTART:20260120T090000Z",
          "DTEND:20260120T100000Z",
          "STATUS:CANCELLED",
          "SUMMARY:Séance annulée",
          "END:VEVENT",
        ].join("\r\n")
      ),
      new Date(2026, 0, 19)
    );
    expect(courses).toHaveLength(1);
    expect(courses[0]?.subject).toBe("Séance annulée");
    expect(courses[0]?.status).toBe("canceled");
  });

  it("met une journée entière dans le bandeau, une ligne par jour", async () => {
    const courses = await parseIcs(
      wrap(
        [
          "BEGIN:VEVENT",
          "UID:vacances@example",
          "DTSTART;VALUE=DATE:20260112",
          "DTEND;VALUE=DATE:20260114",
          "SUMMARY:Vacances",
          "END:VEVENT",
        ].join("\r\n")
      ),
      MONDAY
    );
    // DTEND est exclusif : lundi et mardi, pas mercredi.
    expect(courses).toHaveLength(2);
    expect(courses.map(course => course.from)).toEqual([
      new Date(2026, 0, 12),
      new Date(2026, 0, 13),
    ]);
    expect(courses.every(course => course.allDay)).toBe(true);
    expect(new Set(courses.map(course => course.id)).size).toBe(2);
  });

  it("lit un événement dans un autre fuseau horaire (TZID)", async () => {
    const courses = await parseIcs(
      wrap(
        [
          "BEGIN:VTIMEZONE",
          "TZID:America/New_York",
          "BEGIN:STANDARD",
          "DTSTART:19701101T020000",
          "TZOFFSETFROM:-0400",
          "TZOFFSETTO:-0500",
          "END:STANDARD",
          "END:VTIMEZONE",
          "BEGIN:VEVENT",
          "UID:fuseau@example",
          "DTSTART;TZID=America/New_York:20260112T090000",
          "DTEND;TZID=America/New_York:20260112T100000",
          "SUMMARY:Appel à New York",
          "END:VEVENT",
        ].join("\r\n")
      ),
      MONDAY
    );
    expect(courses).toHaveLength(1);
    // 9 h à New York (UTC-5 en janvier) = 14 h UTC.
    expect(courses[0]?.from).toEqual(new Date("2026-01-12T14:00:00.000Z"));
  });

  it("découpe un événement multi-jours en une ligne par jour, avec les bonnes heures", async () => {
    // Cas vu le 12 déc. 2026 : « We équipage récupérer à passy à 18h30 »,
    // samedi 12 déc. 14:00 → dimanche 13 déc. 10:00 (Europe/Paris, UTC+1 en décembre).
    // Le découpage ne change pas : les deux lignes retournent dans la grille, une
    // barre verticale par jour, à leurs heures (voir `placeDay`).
    const courses = await parseIcs(
      wrap(
        [
          "BEGIN:VTIMEZONE",
          "TZID:Europe/Paris",
          "BEGIN:STANDARD",
          "DTSTART:19701025T030000",
          "TZOFFSETFROM:+0200",
          "TZOFFSETTO:+0100",
          "END:STANDARD",
          "END:VTIMEZONE",
          "BEGIN:VEVENT",
          "UID:weekend@example",
          "DTSTART;TZID=Europe/Paris:20261212T140000",
          "DTEND;TZID=Europe/Paris:20261213T100000",
          "SUMMARY:We équipage récupérer à passy à 18h30",
          "END:VEVENT",
        ].join("\r\n")
      ),
      new Date(2026, 11, 7)
    );
    expect(courses).toHaveLength(2);
    // Samedi : 14:00 → minuit (13:00Z → 23:00Z), pas 0:00.
    expect(courses[0]?.from).toEqual(new Date("2026-12-12T13:00:00.000Z"));
    expect(courses[0]?.to).toEqual(new Date("2026-12-12T23:00:00.000Z"));
    // Dimanche : minuit → 10:00 (23:00Z → 09:00Z).
    expect(courses[1]?.from).toEqual(new Date("2026-12-12T23:00:00.000Z"));
    expect(courses[1]?.to).toEqual(new Date("2026-12-13T09:00:00.000Z"));
    expect(courses[0]?.allDay).toBeUndefined();
    expect(courses[1]?.allDay).toBeUndefined();
    expect(new Set(courses.map(course => course.id)).size).toBe(2);
  });

  it("ne découpe pas un événement d'une seule journée qui finit à minuit", async () => {
    // Samedi 20:00 → minuit : une seule ligne, qui reste dans la grille horaire
    // (pas de suite le dimanche, donc pas un événement multi-jours).
    const courses = await parseIcs(
      wrap(
        [
          "BEGIN:VTIMEZONE",
          "TZID:Europe/Paris",
          "BEGIN:STANDARD",
          "DTSTART:19701025T030000",
          "TZOFFSETFROM:+0200",
          "TZOFFSETTO:+0100",
          "END:STANDARD",
          "END:VTIMEZONE",
          "BEGIN:VEVENT",
          "UID:soiree@example",
          "DTSTART;TZID=Europe/Paris:20261212T200000",
          "DTEND;TZID=Europe/Paris:20261213T000000",
          "SUMMARY:Soirée",
          "END:VEVENT",
        ].join("\r\n")
      ),
      new Date(2026, 11, 7)
    );
    expect(courses).toHaveLength(1);
    expect(courses[0]?.from).toEqual(new Date("2026-12-12T19:00:00.000Z"));
    expect(courses[0]?.to).toEqual(new Date("2026-12-12T23:00:00.000Z"));
  });

  it("garde les heures d'Europe/Paris sans décalage (samedi 12 déc. 2026)", async () => {
    const courses = await parseIcs(
      wrap(
        [
          "BEGIN:VTIMEZONE",
          "TZID:Europe/Paris",
          "BEGIN:STANDARD",
          "DTSTART:19701025T030000",
          "TZOFFSETFROM:+0200",
          "TZOFFSETTO:+0100",
          "END:STANDARD",
          "END:VTIMEZONE",
          "BEGIN:VEVENT",
          "UID:soutien@example",
          "DTSTART;TZID=Europe/Paris:20261212T100000",
          "DTEND;TZID=Europe/Paris:20261212T110000",
          "SUMMARY:Cours de soutien Allemand",
          "END:VEVENT",
          "BEGIN:VEVENT",
          "UID:piscine-nath@example",
          "DTSTART;TZID=Europe/Paris:20261212T120000",
          "DTEND;TZID=Europe/Paris:20261212T130000",
          "SUMMARY:Piscine nath",
          "END:VEVENT",
          "BEGIN:VEVENT",
          "UID:piscine-matteo@example",
          "DTSTART;TZID=Europe/Paris:20261212T130000",
          "DTEND;TZID=Europe/Paris:20261212T140000",
          "SUMMARY:Piscine Mattéo",
          "END:VEVENT",
        ].join("\r\n")
      ),
      new Date(2026, 11, 7)
    );
    expect(courses).toHaveLength(3);
    // 10 h, 12 h, 13 h à Paris (UTC+1) = 9 h, 11 h, 12 h UTC.
    expect(courses.map(course => course.from.toISOString())).toEqual([
      "2026-12-12T09:00:00.000Z",
      "2026-12-12T11:00:00.000Z",
      "2026-12-12T12:00:00.000Z",
    ]);
  });

  it("plafonne les récurrences sans fin", async () => {
    const courses = await parseIcs(
      wrap(
        [
          "BEGIN:VEVENT",
          "UID:piege@example",
          "DTSTART:20260112T090000Z",
          "DTEND:20260112T100000Z",
          "RRULE:FREQ=DAILY",
          "SUMMARY:Piégé",
          "END:VEVENT",
        ].join("\r\n")
      ),
      MONDAY
    );
    expect(courses).toHaveLength(7);
  });

  it("plafonne à 366 les occurrences d'une récurrence à la minute sans fin", async () => {
    // Piège : sans plafond, l'itérateur ne s'arrêterait jamais dans la semaine.
    // Le plafond compte les occurrences de la semaine demandée, pas celles
    // depuis le début de la récurrence (voir le test suivant).
    const courses = await parseIcs(
      wrap(
        [
          "BEGIN:VEVENT",
          "UID:minute@example",
          "DTSTART:20260112T090000Z",
          "DTEND:20260112T093000Z",
          "RRULE:FREQ=MINUTELY",
          "SUMMARY:Toutes les minutes",
          "END:VEVENT",
        ].join("\r\n")
      ),
      MONDAY
    );
    expect(courses).toHaveLength(366);
  });

  it("retrouve une répétition quotidienne commencée il y a plus d'un an", async () => {
    // Test d'intégration écrit AVANT l'optimisation : le plafond de 366
    // occurrences comptait les occurrences depuis le DTSTART, donc une
    // répétition quotidienne commencée en 2024 disparaissait de la semaine
    // de janvier 2026 (366 jours scannés avant d'atteindre la semaine).
    // Le plafond ne doit compter que les occurrences de la semaine demandée
    // (avec une marge de 7 jours pour les événements qui la chevauchent).
    const courses = await parseIcs(
      wrap(
        [
          "BEGIN:VEVENT",
          "UID:ancien@example",
          "DTSTART:20240101T090000Z",
          "DTEND:20240101T100000Z",
          "RRULE:FREQ=DAILY",
          "SUMMARY:Quotidien depuis 2024",
          "END:VEVENT",
        ].join("\r\n")
      ),
      MONDAY
    );
    expect(courses).toHaveLength(7);
    expect(courses.map(course => course.from.toISOString())).toEqual([
      "2026-01-12T09:00:00.000Z",
      "2026-01-13T09:00:00.000Z",
      "2026-01-14T09:00:00.000Z",
      "2026-01-15T09:00:00.000Z",
      "2026-01-16T09:00:00.000Z",
      "2026-01-17T09:00:00.000Z",
      "2026-01-18T09:00:00.000Z",
    ]);
  });

  it("retrouve une répétition hebdomadaire commencée il y a plus d'un an", async () => {
    const courses = await parseIcs(
      wrap(
        [
          "BEGIN:VEVENT",
          "UID:hebdo-ancien@example",
          "DTSTART:20240101T090000Z",
          "DTEND:20240101T100000Z",
          "RRULE:FREQ=WEEKLY;BYDAY=MO",
          "SUMMARY:Hebdo depuis 2024",
          "END:VEVENT",
        ].join("\r\n")
      ),
      MONDAY
    );
    expect(courses).toHaveLength(1);
    expect(courses[0]?.from).toEqual(new Date("2026-01-12T09:00:00.000Z"));
  });

  it("ajoute une séance en plus de la répétition (RDATE)", async () => {
    const courses = await parseIcs(
      wrap(
        [
          "BEGIN:VEVENT",
          "UID:rdate@example",
          "DTSTART:20260112T180000Z",
          "DTEND:20260112T190000Z",
          "RRULE:FREQ=WEEKLY;COUNT=1",
          "RDATE:20260114T180000Z",
          "SUMMARY:Avec une séance en plus",
          "END:VEVENT",
        ].join("\r\n")
      ),
      MONDAY
    );
    expect(courses).toHaveLength(2);
    expect(courses.map(course => course.from.toISOString())).toEqual([
      "2026-01-12T18:00:00.000Z",
      "2026-01-14T18:00:00.000Z",
    ]);
  });

  it("ne rend rien d'une répétition terminée avant la semaine", async () => {
    const courses = await parseIcs(
      wrap(
        [
          "BEGIN:VEVENT",
          "UID:fini@example",
          "DTSTART:20260105T090000Z",
          "DTEND:20260105T100000Z",
          "RRULE:FREQ=WEEKLY;COUNT=1",
          "SUMMARY:Terminée",
          "END:VEVENT",
        ].join("\r\n")
      ),
      MONDAY
    );
    expect(courses).toEqual([]);
  });

  it("garde le bout d'un événement qui commence la veille de la semaine", async () => {
    // Dimanche 11 janvier 23:00 UTC = lundi 12 janvier 00:00 à Paris :
    // l'événement chevauche la semaine, son bout du lundi doit apparaître.
    const courses = await parseIcs(
      wrap(
        [
          "BEGIN:VEVENT",
          "UID:chevauche@example",
          "DTSTART:20260111T230000Z",
          "DTEND:20260112T010000Z",
          "SUMMARY:Fin de soirée",
          "END:VEVENT",
        ].join("\r\n")
      ),
      MONDAY
    );
    expect(courses).toHaveLength(1);
    expect(courses[0]?.from).toEqual(new Date("2026-01-11T23:00:00.000Z"));
    expect(courses[0]?.to).toEqual(new Date("2026-01-12T01:00:00.000Z"));
  });

  it("garde un événement sans date de fin, à son heure de début", async () => {
    const courses = await parseIcs(
      wrap(
        [
          "BEGIN:VEVENT",
          "UID:sansfin@example",
          "DTSTART:20260112T090000Z",
          "SUMMARY:Sans fin",
          "END:VEVENT",
        ].join("\r\n")
      ),
      MONDAY
    );
    expect(courses).toHaveLength(1);
    expect(courses[0]?.from).toEqual(new Date("2026-01-12T09:00:00.000Z"));
    expect(courses[0]?.to).toEqual(new Date("2026-01-12T09:00:00.000Z"));
  });

  it("refuse un texte qui n'est pas un calendrier", async () => {
    await expect(
      parseIcs("ceci n'est pas un calendrier", MONDAY)
    ).rejects.toThrow("not_a_calendar");
  });

  it("ignore un événement sans date de début", async () => {
    const courses = await parseIcs(
      wrap(
        [
          "BEGIN:VEVENT",
          "UID:sansdate@example",
          "SUMMARY:Sans date",
          "END:VEVENT",
        ].join("\r\n")
      ),
      MONDAY
    );
    expect(courses).toEqual([]);
  });

  it("nomme « événement » un événement sans titre, dans la langue de l'interface", async () => {
    // Revue de Zeikrom : le titre de secours ne doit pas être écrit en dur.
    const courses = await parseIcs(
      wrap(
        [
          "BEGIN:VEVENT",
          "UID:sanstitre@example",
          "DTSTART:20260112T100000Z",
          "DTEND:20260112T110000Z",
          "END:VEVENT",
        ].join("\r\n")
      ),
      MONDAY
    );
    expect(courses).toHaveLength(1);
    expect(courses[0]?.subject).toBe(i18n.t("cours.untitledEvent"));
  });

  it("retrouve une séance de la semaine prochaine avancée à cette semaine", async () => {
    // Revue de Zeikrom : une exception est un événement à part : sa date
    // d'origine peut être hors de la semaine demandée.
    const courses = await parseIcs(
      wrap(
        [
          "BEGIN:VEVENT",
          "UID:avancee@example",
          "DTSTART:20260112T090000Z",
          "DTEND:20260112T100000Z",
          "RRULE:FREQ=WEEKLY;COUNT=2",
          "SUMMARY:Séance avancée",
          "END:VEVENT",
          "BEGIN:VEVENT",
          "UID:avancee@example",
          "RECURRENCE-ID:20260119T090000Z",
          "DTSTART:20260112T140000Z",
          "DTEND:20260112T150000Z",
          "SUMMARY:Séance avancée",
          "END:VEVENT",
        ].join("\r\n")
      ),
      MONDAY
    );
    // La séance du 19 janvier à 9 h a été avancée au 12 janvier à 14 h :
    // elle apparaît cette semaine, à sa nouvelle heure, sans doublon.
    expect(courses.map(course => course.from.toISOString())).toEqual([
      "2026-01-12T09:00:00.000Z",
      "2026-01-12T14:00:00.000Z",
    ]);
  });

  it("retrouve une séance reportée de trois semaines, et ne la garde pas dans sa semaine d'origine", async () => {
    const ics = wrap(
      [
        "BEGIN:VEVENT",
        "UID:reportee@example",
        "DTSTART:20260112T090000Z",
        "DTEND:20260112T100000Z",
        "RRULE:FREQ=WEEKLY;COUNT=2",
        "SUMMARY:Séance reportée",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "UID:reportee@example",
        "RECURRENCE-ID:20260112T090000Z",
        "DTSTART:20260202T090000Z",
        "DTEND:20260202T100000Z",
        "SUMMARY:Séance reportée",
        "END:VEVENT",
      ].join("\r\n")
    );
    // Semaine du 12 janvier : la séance a été reportée, elle n'y est plus.
    expect(await parseIcs(ics, MONDAY)).toEqual([]);
    // Semaine du 2 février : elle y est, à sa nouvelle date.
    const moved = await parseIcs(ics, new Date(2026, 1, 2));
    expect(moved).toHaveLength(1);
    expect(moved[0]?.from).toEqual(new Date("2026-02-02T09:00:00.000Z"));
  });

  it("retrouve une invitation à une seule séance d'une série", async () => {
    // L'invitation ne porte que sur une séance qui n'existe pas dans la série
    // (RECURRENCE-ID hors de la répétition) : elle est traitée comme un
    // événement à part, même sans séance d'origine dans la semaine.
    const courses = await parseIcs(
      wrap(
        [
          "BEGIN:VEVENT",
          "UID:invitation@example",
          "DTSTART:20260112T090000Z",
          "DTEND:20260112T100000Z",
          "RRULE:FREQ=WEEKLY;COUNT=2",
          "SUMMARY:Série",
          "END:VEVENT",
          "BEGIN:VEVENT",
          "UID:invitation@example",
          "RECURRENCE-ID:20260202T090000Z",
          "DTSTART:20260202T140000Z",
          "DTEND:20260202T150000Z",
          "SUMMARY:Séance invitée",
          "END:VEVENT",
        ].join("\r\n")
      ),
      new Date(2026, 1, 2)
    );
    expect(courses).toHaveLength(1);
    expect(courses[0]?.subject).toBe("Séance invitée");
    expect(courses[0]?.from).toEqual(new Date("2026-02-02T14:00:00.000Z"));
  });

  it("plafonne le scan pour tout le fichier, pas par événement", async () => {
    // Revue de Zeikrom : le plafond était par événement : 20 répétitions à la
    // seconde bloquaient l'app 53 s. Le plafond de scan est maintenant pour
    // tout le fichier : sans lui, ce test dépasserait le délai de vitest
    // (l'ancien code scannait 100 000 occurrences par événement).
    const events = Array.from({ length: 20 }, (_, index) =>
      [
        "BEGIN:VEVENT",
        `UID:seconde-${index}@example`,
        "DTSTART:20200101T090000Z",
        "DTEND:20200101T090100Z",
        "RRULE:FREQ=SECONDLY",
        "SUMMARY:Toutes les secondes",
        "END:VEVENT",
      ].join("\r\n")
    );
    const courses = await parseIcs(wrap(events.join("\r\n")), MONDAY);
    expect(courses.length).toBeLessThanOrEqual(MAX_EXPANDED_OCCURRENCES_TOTAL);
  }, 10_000);
});

describe("adresse du calendrier", () => {
  it("convertit webcal:// en https:// et garde l'origine seule", async () => {
    const { normalizeCalendarUrl, calendarOrigin } = await import("./parse");
    expect(
      normalizeCalendarUrl(
        "webcal://calendar.google.com/calendar/ical/abc/basic.ics"
      )
    ).toBe("https://calendar.google.com/calendar/ical/abc/basic.ics");
    expect(
      calendarOrigin(
        "https://calendar.google.com/calendar/ical/abc%40gmail.com/private-xyz/basic.ics"
      )
    ).toBe("https://calendar.google.com");
  });

  it("ne garde que l'origine d'une adresse avec un jeton en query", async () => {
    const { calendarOrigin } = await import("./parse");
    // Adresse privée Google (famille) : le jeton est dans la query, il ne doit
    // jamais sortir du trousseau — ni en base, ni dans les journaux.
    expect(
      calendarOrigin(
        "https://calendar.google.com/calendar/ical/family170578097269633%40group.calendar.google.com/private-abcdef1234567890/basic.ics"
      )
    ).toBe("https://calendar.google.com");
  });

  it("refuse http:// et les adresses invalides", async () => {
    const { normalizeCalendarUrl } = await import("./parse");
    expect(() => normalizeCalendarUrl("http://example.com/cal.ics")).toThrow(
      "http_not_allowed"
    );
    expect(() => normalizeCalendarUrl("pas une adresse")).toThrow(
      "invalid_calendar_url"
    );
  });

  it("garde la semaine demandée, pas les autres", async () => {
    const courses = await parseIcs(
      wrap(
        [
          "BEGIN:VEVENT",
          "UID:semaine@example",
          "DTSTART:20260105T090000Z",
          "DTEND:20260105T100000Z",
          "SUMMARY:La semaine dernière",
          "END:VEVENT",
        ].join("\r\n")
      ),
      MONDAY
    );
    expect(courses).toEqual([]);
    expect(weekStart(MONDAY).getDay()).toBe(1);
  });
});
