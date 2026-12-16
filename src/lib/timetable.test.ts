import { describe, expect, it } from "vitest";

import {
  hourRange,
  inBanner,
  minutesOfEnd,
  placeDay,
  withBreaks,
} from "./timetable";

const at = (hour: number, minute = 0) => new Date(2026, 9, 15, hour, minute);
const course = (id: string, from: Date, to: Date) => ({ id, from, to });

describe("minutesOfEnd", () => {
  it("vaut 24 h pour une fin à minuit, sinon l'heure de fin", () => {
    expect(minutesOfEnd(at(14), new Date(2026, 9, 16, 0))).toBe(24 * 60);
    expect(minutesOfEnd(at(8), at(10))).toBe(600);
    // Durée nulle à minuit : pas 24 h.
    expect(minutesOfEnd(at(0), at(0))).toBe(0);
  });
});

describe("inBanner", () => {
  const event = (from: Date, to: Date) => ({
    from,
    to,
    service: "ical" as const,
  });
  const midnight = new Date(2026, 9, 16);

  it("sort de la grille chaque morceau d'un événement de plusieurs jours", () => {
    const first = event(at(14), midnight);
    const last = event(midnight, new Date(2026, 9, 16, 10));
    const lesson = event(at(9), at(10));
    expect([first, last, lesson].map(inBanner)).toEqual([true, true, false]);
    expect(
      hourRange([first, last, lesson].filter(item => !inBanner(item)))
    ).toEqual({ first: 8, last: 17 });
  });

  it("prend une journée entière, jamais un cours", () => {
    expect(inBanner({ ...event(midnight, midnight), allDay: true })).toBe(true);
    expect(inBanner({ ...event(at(20), midnight), service: "pronote" })).toBe(
      false
    );
  });
});

describe("hourRange", () => {
  it("garde 8 h à 17 h, élargi aux cours qui dépassent", () => {
    expect(hourRange([])).toEqual({ first: 8, last: 17 });
    expect(
      hourRange([
        course("a", at(7, 30), at(9)),
        course("b", at(17), at(18, 15)),
      ])
    ).toEqual({
      first: 7,
      last: 19,
    });
  });

  it("couvre jusqu'à minuit un événement qui finit à minuit", () => {
    expect(
      hourRange([course("soiree", at(14), new Date(2026, 9, 16, 0))])
    ).toEqual({ first: 8, last: 24 });
  });
});

describe("placeDay", () => {
  it("met côte à côte les cours qui se chevauchent, et eux seuls", () => {
    const placed = placeDay([
      course("maths", at(8), at(10)),
      course("anglais", at(9), at(10)),
      course("ses", at(10), at(11)),
    ]);
    const byId = Object.fromEntries(placed.map(p => [p.item.id, p]));
    expect(byId.maths).toMatchObject({
      start: 480,
      end: 600,
      column: 0,
      columns: 2,
    });
    expect(byId.anglais).toMatchObject({ column: 1, columns: 2 });
    expect(byId.ses).toMatchObject({ start: 600, column: 0, columns: 1 });
  });

  it("réutilise une colonne libérée dans un même groupe", () => {
    const placed = placeDay([
      course("long", at(8), at(11)),
      course("premier", at(8), at(9)),
      course("second", at(9), at(10)),
    ]);
    const byId = Object.fromEntries(placed.map(p => [p.item.id, p]));
    expect(byId.second).toMatchObject({ column: 1, columns: 2 });
  });

  it("donne au moins un quart d'heure à un cours de durée nulle", () => {
    const [placed] = placeDay([course("vide", at(8), at(8))]);
    expect(placed?.end).toBe(495);
  });

  it("garde sa demi-heure à un événement court, sans l'étirer à une heure", () => {
    // les petits événements ont le titre tronqué. Leur placement,
    // lui, ne doit pas les étirer : 30 minutes
    // restent 30 minutes, et deux événements courts qui se chevauchent se
    // partagent la largeur comme les longs.
    const placed = placeDay([
      course("court", at(17), at(17, 30)),
      course("voisin", at(17, 15), at(17, 45)),
    ]);
    const byId = Object.fromEntries(placed.map(p => [p.item.id, p]));
    expect(byId.court).toMatchObject({
      start: 1020,
      end: 1050,
      column: 0,
      columns: 2,
    });
    expect(byId.voisin).toMatchObject({
      start: 1035,
      end: 1065,
      column: 1,
      columns: 2,
    });
  });

  it("place de 14 h à minuit le segment du samedi d'un événement multi-jours", () => {
    // Une fin à minuit vaut 24 h, pas 0 h (voir `minutesOfEnd`) : sans le
    // correctif, le segment était écrasé à 14 h – 14 h 15 et devenait invisible
    // dans la grille.
    const placed = placeDay([
      course("piscine", at(12), at(13)),
      course("soiree", at(14), new Date(2026, 9, 16, 0)),
    ]);
    const byId = Object.fromEntries(placed.map(p => [p.item.id, p]));
    expect(byId.soiree).toMatchObject({
      start: 840,
      end: 1440,
      column: 0,
      columns: 1,
    });
    expect(byId.piscine).toMatchObject({ start: 720, end: 780 });
  });

  it("place de minuit à 10 h le segment du dimanche d'un événement multi-jours", () => {
    const [placed] = placeDay([
      course("soiree", new Date(2026, 9, 16, 0), new Date(2026, 9, 16, 10)),
    ]);
    expect(placed).toMatchObject({ start: 0, end: 600 });
  });
});

describe("withBreaks", () => {
  it("ajoute la récréation et la pause méridienne, pas un simple changement de salle", () => {
    const entries = withBreaks([
      course("maths", at(10, 15), at(11, 15)),
      course("français", at(8), at(10)),
      course("physique", at(11, 20), at(12, 15)),
      course("ses", at(13, 30), at(14, 30)),
    ]);
    expect(
      entries.map(entry =>
        entry.kind === "course"
          ? entry.item.id
          : `pause${entry.lunch ? " midi" : ""}`
      )
    ).toEqual(["français", "pause", "maths", "physique", "pause midi", "ses"]);
  });

  it("ne classe pas en pause méridienne l'espace entre un cours et un événement ical", () => {
    const entries = withBreaks([
      course("maths", at(8), at(12)),
      { ...course("club", at(17), at(18)), service: "ical" as const },
    ]);
    expect(
      entries.map(entry =>
        entry.kind === "course"
          ? entry.item.id
          : `pause${entry.lunch ? " midi" : ""}`
      )
    ).toEqual(["maths", "pause", "club"]);
  });

  it("ne classe pas en pause méridienne l'espace entre une journée entière et un cours à 13 h", () => {
    const entries = withBreaks([
      { ...course("ferie", at(0), at(0)), service: "ical" as const },
      course("maths", at(13), at(14)),
    ]);
    expect(
      entries.map(entry =>
        entry.kind === "course"
          ? entry.item.id
          : `pause${entry.lunch ? " midi" : ""}`
      )
    ).toEqual(["ferie", "pause", "maths"]);
  });
});
