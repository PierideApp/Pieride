import { Calendar, GraduationHat } from "@getpapillon/papicons";
import { describe, expect, it } from "vitest";

import type { AccountService } from "@/hooks/useAccounts";
import { defaultSubjectColor } from "@/lib/subjects";

import { calendarMenuEntry } from "./calendarMenu";

const service = (extra: Partial<AccountService>): AccountService => ({
  id: "s",
  kind: "pronote",
  needsLogin: false,
  authFailure: null,
  hidden: false,
  ...extra,
});

describe("calendarMenuEntry", () => {
  it("liste le service scolaire avec sa couleur et coché", () => {
    const entry = calendarMenuEntry(service({ kind: "pronote" }));
    expect(entry.label).toBe("PRONOTE");
    expect(entry.color).toBe(defaultSubjectColor("PRONOTE"));
    expect(entry.checked).toBe(true);
    expect(entry.hint).toBeUndefined();
    expect(entry.icon).toBe(GraduationHat);
  });

  it("liste un calendrier iCal avec sa couleur choisie et « iCal » à la place de l'adresse", () => {
    // Revue de Zeikrom : la maquette montre « iCal », pas l'adresse du calendrier.
    const entry = calendarMenuEntry(
      service({
        kind: "ical",
        name: "Week-end",
        color: "#7600ca",
        instanceUrl: "https://calendar.google.com",
      })
    );
    expect(entry.label).toBe("Week-end");
    expect(entry.color).toBe("#7600ca");
    expect(entry.hint).toBe("iCal");
    expect(entry.checked).toBe(true);
    expect(entry.icon).toBe(Calendar);
  });

  it("un calendrier masqué est décoché, un calendrier sans couleur en a une", () => {
    const hidden = calendarMenuEntry(
      service({ kind: "ical", name: "Famille", hidden: true })
    );
    expect(hidden.checked).toBe(false);
    expect(hidden.color).toBe(defaultSubjectColor("Famille"));
  });
});
