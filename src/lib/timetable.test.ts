import { describe, expect, it } from "vitest";

import {
  hourRange,
  minutesOfEnd,
  multiDaySegmentIds,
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

describe("multiDaySegmentIds", () => {
  // L'id d'une ligne découpée par jour est `<uid>@<début ISO>` : deux lignes du
  // même événement se reconnaissent à leur uid, et à la jonction à minuit.
  const weekend = [
    course(
      "weekend@example@2026-12-12T13:00:00.000Z",
      new Date(2026, 11, 12, 14),
      new Date(2026, 11, 13, 0)
    ),
    course(
      "weekend@example@2026-12-13T00:00:00.000Z",
      new Date(2026, 11, 13, 0),
      new Date(2026, 11, 13, 10)
    ),
  ];

  it("repère les deux lignes d'un événement multi-jours", () => {
    expect(multiDaySegmentIds(weekend)).toEqual(
      new Set([
        "weekend@example@2026-12-12T13:00:00.000Z",
        "weekend@example@2026-12-13T00:00:00.000Z",
      ])
    );
  });

  it("repère les trois lignes d'un événement sur trois jours", () => {
    const three = [
      course(
        "fete@example@a",
        new Date(2026, 11, 12, 10),
        new Date(2026, 11, 13, 0)
      ),
      course(
        "fete@example@b",
        new Date(2026, 11, 13, 0),
        new Date(2026, 11, 14, 0)
      ),
      course(
        "fete@example@c",
        new Date(2026, 11, 14, 0),
        new Date(2026, 11, 14, 12)
      ),
    ];
    expect(multiDaySegmentIds(three)).toEqual(
      new Set(["fete@example@a", "fete@example@b", "fete@example@c"])
    );
  });

  it("ne repère pas un événement d'une seule journée qui finit à minuit", () => {
    // Une seule ligne (samedi 20:00 → minuit) : pas de suite le lendemain,
    // il reste dans la grille horaire.
    expect(
      multiDaySegmentIds([
        course(
          "soiree@example@a",
          new Date(2026, 11, 12, 20),
          new Date(2026, 11, 13, 0)
        ),
      ])
    ).toEqual(new Set());
  });

  it("ne repère pas une récurrence, même avec le même uid deux jours", () => {
    expect(
      multiDaySegmentIds([
        course(
          "sport@example@a",
          new Date(2026, 0, 12, 9),
          new Date(2026, 0, 12, 10)
        ),
        course(
          "sport@example@b",
          new Date(2026, 0, 14, 9),
          new Date(2026, 0, 14, 10)
        ),
      ])
    ).toEqual(new Set());
  });

  it("ne repère pas une journée entière, déjà dans le bandeau par allDay", () => {
    expect(
      multiDaySegmentIds([
        course(
          "vacances@example@a",
          new Date(2026, 0, 12, 0),
          new Date(2026, 0, 12, 0)
        ),
        course(
          "vacances@example@b",
          new Date(2026, 0, 13, 0),
          new Date(2026, 0, 13, 0)
        ),
      ])
    ).toEqual(new Set());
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
    // Segment du samedi d'un événement multi-jours (14 h → minuit) : il est
    // dans la grille, donc la plage horaire s'élargit jusqu'à minuit.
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
    // Question ouverte de Nathanaël (12 déc.) : les petits événements ont le
    // titre tronqué. Leur placement, lui, ne doit pas les étirer : 30 minutes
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
});
