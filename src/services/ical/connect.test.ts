// Tests d'intégration du service iCal (issue #58), écrits AVANT l'optimisation :
// la connexion au calendrier, lien mort ou non, avec le `fetch` moqué — le
// téléchargement réel n'a jamais lieu ici. Ils demandent `ical.js` pour le cas
// valide : `pnpm add ical.js` avant `pnpm test`.
import { afterEach, describe, expect, it, vi } from "vitest";

import { AuthenticationError, ServiceUnavailable } from "../shared/errors";
import { connectIcal } from "./index";

// Semaine du lundi 12 janvier 2026.
const MONDAY = new Date(2026, 0, 12);

const wrap = (body: string) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Pieride//Tests//FR",
    body,
    "END:VCALENDAR",
  ].join("\r\n");

const VALID_ICS = wrap(
  [
    "BEGIN:VEVENT",
    "UID:reunion@example",
    "DTSTART:20260112T100000Z",
    "DTEND:20260112T110000Z",
    "SUMMARY:Réunion de famille",
    "END:VEVENT",
  ].join("\r\n")
);

const mockFetch = (status: number, text: string) =>
  vi.fn().mockResolvedValue({
    status,
    ok: status >= 200 && status < 300,
    text: async () => text,
  } as Response);

// `connectIcal` ne sauvegarde jamais le secret (l'adresse est déjà au
// trousseau) : le mock ne fait que consigner les secrets qu'on lui confie.
const savedSecrets: string[] = [];
const saveSecret = async (secret: string) => {
  savedSecrets.push(secret);
};

const connect = (secret: string) =>
  connectIcal(undefined as never, secret, saveSecret, undefined as never);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("connexion au calendrier iCal", () => {
  it("télécharge la semaine et ne déclare que la capability TIMETABLE", async () => {
    const fetch = mockFetch(200, VALID_ICS);
    vi.stubGlobal("fetch", fetch);
    const plugin = await connect("https://calendar.example.com/cal.ics");
    expect(plugin.kind).toBe("ical");
    expect(Object.keys(plugin.capabilities)).toEqual(["TIMETABLE"]);
    const courses =
      await plugin.capabilities.TIMETABLE?.getWeeklyTimetable(MONDAY);
    expect(courses).toHaveLength(1);
    expect(courses?.[0]?.subject).toBe("Réunion de famille");
    expect(fetch).toHaveBeenCalledWith("https://calendar.example.com/cal.ics");
  });

  it("convertit webcal:// en https:// avant de télécharger", async () => {
    const fetch = mockFetch(200, VALID_ICS);
    vi.stubGlobal("fetch", fetch);
    const plugin = await connect("webcal://calendar.example.com/cal.ics");
    await plugin.capabilities.TIMETABLE?.getWeeklyTimetable(MONDAY);
    expect(fetch).toHaveBeenCalledWith("https://calendar.example.com/cal.ics");
  });

  it.each([401, 403, 404])(
    "un lien mort (%s) est un ServiceUnavailable, jamais une AuthenticationError",
    async status => {
      vi.stubGlobal("fetch", mockFetch(status, ""));
      const plugin = await connect("https://calendar.example.com/mort.ics");
      const error = await plugin.capabilities.TIMETABLE?.getWeeklyTimetable(
        MONDAY
      ).catch(error => error);
      expect(error).toBeInstanceOf(ServiceUnavailable);
      expect(error).not.toBeInstanceOf(AuthenticationError);
    }
  );

  it("une erreur serveur (500) est un ServiceUnavailable", async () => {
    vi.stubGlobal("fetch", mockFetch(500, ""));
    const plugin = await connect("https://calendar.example.com/cal.ics");
    await expect(
      plugin.capabilities.TIMETABLE?.getWeeklyTimetable(MONDAY)
    ).rejects.toBeInstanceOf(ServiceUnavailable);
  });

  it("un calendrier injoignable (réseau) est un ServiceUnavailable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("boom")));
    const plugin = await connect("https://calendar.example.com/cal.ics");
    await expect(
      plugin.capabilities.TIMETABLE?.getWeeklyTimetable(MONDAY)
    ).rejects.toBeInstanceOf(ServiceUnavailable);
  });

  it("un fichier qui n'est pas un calendrier est un ServiceUnavailable", async () => {
    vi.stubGlobal(
      "fetch",
      mockFetch(200, "<html>ceci n'est pas un calendrier</html>")
    );
    const plugin = await connect("https://calendar.example.com/cal.ics");
    await expect(
      plugin.capabilities.TIMETABLE?.getWeeklyTimetable(MONDAY)
    ).rejects.toBeInstanceOf(ServiceUnavailable);
  });

  it("une adresse illisible est un ServiceUnavailable et ne télécharge rien", async () => {
    const fetch = mockFetch(200, VALID_ICS);
    vi.stubGlobal("fetch", fetch);
    await expect(connect("pas une adresse")).rejects.toBeInstanceOf(
      ServiceUnavailable
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("le jeton de l'adresse privée ne sort jamais dans un message d'erreur", async () => {
    vi.stubGlobal("fetch", mockFetch(404, ""));
    const plugin = await connect(
      "https://calendar.google.com/calendar/ical/family%40group.calendar.google.com/private-token-abc123/basic.ics"
    );
    const error = await plugin.capabilities.TIMETABLE?.getWeeklyTimetable(
      MONDAY
    ).catch(error => error);
    expect(error).toBeInstanceOf(ServiceUnavailable);
    expect(String(error.message)).not.toContain("private-token-abc123");
    expect(String(error.message)).not.toContain("family");
  });
});
