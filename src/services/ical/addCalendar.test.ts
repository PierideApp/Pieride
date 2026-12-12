// Tests de la logique de la pop-up « Ajouter un calendrier » (issue #58),
// écrits AVANT l'optimisation : la validation et le contrôle de doublon sont
// testés ici sans rendu React (le projet n'a pas de bibliothèque de test de
// composants) — la pop-up délègue à ces fonctions pures.
import { describe, expect, it } from "vitest";

import {
  CALENDAR_COLORS,
  calendarErrorField,
  isDuplicateCalendar,
  validateNewCalendar,
} from "./addCalendar";

describe("validation de la pop-up « Ajouter un calendrier »", () => {
  it("accepte un nom et une adresse https, et ne garde que l'origine en base", () => {
    expect(
      validateNewCalendar(
        "Emploi du temps L2 Informatique",
        "https://planning.univ-rennes.fr/anonymous_cal.jsp?id=42"
      )
    ).toEqual({
      name: "Emploi du temps L2 Informatique",
      fullUrl: "https://planning.univ-rennes.fr/anonymous_cal.jsp?id=42",
      origin: "https://planning.univ-rennes.fr",
    });
  });

  it("enlève les espaces du nom et de l'adresse", () => {
    expect(
      validateNewCalendar("  Test  ", "  https://example.com/cal.ics  ")
    ).toEqual({
      name: "Test",
      fullUrl: "https://example.com/cal.ics",
      origin: "https://example.com",
    });
  });

  it("convertit webcal:// en https:// (lien Google, Outlook, iCloud)", () => {
    expect(
      validateNewCalendar("Famille", "webcal://calendar.google.com/cal.ics")
    ).toEqual({
      name: "Famille",
      fullUrl: "https://calendar.google.com/cal.ics",
      origin: "https://calendar.google.com",
    });
  });

  it("refuse un nom vide ou que des espaces", () => {
    expect(validateNewCalendar("", "https://example.com/cal.ics")).toEqual({
      error: "emptyName",
    });
    expect(validateNewCalendar("   ", "https://example.com/cal.ics")).toEqual({
      error: "emptyName",
    });
  });

  it("refuse http:// et les adresses invalides, sans appel réseau", () => {
    expect(validateNewCalendar("Test", "http://example.com/cal.ics")).toEqual({
      error: "httpNotAllowed",
    });
    expect(validateNewCalendar("Test", "pas une adresse")).toEqual({
      error: "invalidUrl",
    });
  });

  it("ne fait pas de différence entre « Lien iCal » et « Google, Outlook, iCloud »", () => {
    // Les deux choix de la pop-up aboutissent au même ajout : la validation
    // ne dépend pas de la source, juste du nom et de l'adresse.
    expect(
      validateNewCalendar("Famille", "https://calendar.google.com/cal.ics")
    ).toEqual(
      validateNewCalendar("Famille", "webcal://calendar.google.com/cal.ics")
    );
  });
});

describe("calendrier déjà ajouté", () => {
  const added = [
    "https://calendar.google.com/calendar/ical/abc/private-token-1/basic.ics",
    "https://planning.univ-rennes.fr/anonymous_cal.jsp?id=42",
  ];

  it("reconnaît la même adresse complète", () => {
    expect(isDuplicateCalendar(added, added[0]!)).toBe(true);
  });

  it("ne confond pas deux calendriers du même domaine", () => {
    expect(
      isDuplicateCalendar(
        added,
        "https://calendar.google.com/calendar/ical/xyz/private-token-2/basic.ics"
      )
    ).toBe(false);
    expect(
      isDuplicateCalendar(
        added,
        "https://planning.univ-rennes.fr/anonymous_cal.jsp?id=43"
      )
    ).toBe(false);
  });

  it("ne confond pas une adresse dont seul le jeton a changé", () => {
    expect(
      isDuplicateCalendar(
        added,
        "https://calendar.google.com/calendar/ical/abc/private-token-9/basic.ics"
      )
    ).toBe(false);
  });
});

describe("couleurs de la pop-up", () => {
  it("propose 8 couleurs uniques, violet par défaut", () => {
    expect(CALENDAR_COLORS).toHaveLength(8);
    expect(new Set(CALENDAR_COLORS).size).toBe(8);
    expect(CALENDAR_COLORS[0]).toBe("#7600ca");
    expect(CALENDAR_COLORS.every(color => /^#[0-9a-f]{6}$/.test(color))).toBe(
      true
    );
  });
});

describe("placement des erreurs de la pop-up (charte Pieride)", () => {
  it("met l'erreur de nom vide juste sous le champ « Nom »", () => {
    expect(calendarErrorField("ical.emptyName")).toBe("name");
  });

  it("met les erreurs d'adresse juste sous le champ « Adresse du calendrier »", () => {
    expect(calendarErrorField("ical.invalidUrl")).toBe("url");
    expect(calendarErrorField("ical.httpNotAllowed")).toBe("url");
    expect(calendarErrorField("ical.alreadyAdded")).toBe("url");
    expect(calendarErrorField("ical.unreachable")).toBe("url");
    // Le cas de la capture de Nathanaël : le lien ne répond pas ou ce n'est
    // pas un calendrier — il va sous le champ Adresse, pas en bas à gauche.
    expect(calendarErrorField("ical.checkFailed")).toBe("url");
  });

  it("garde en bas du formulaire les erreurs qui ne concernent aucun champ", () => {
    expect(calendarErrorField("ical.noAccount")).toBe("form");
    expect(calendarErrorField("ical.failed")).toBe("form");
  });
});
