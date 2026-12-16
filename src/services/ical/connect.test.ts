// Tests d'intégration du service iCal (issue #58), écrits AVANT l'optimisation :
// la connexion au calendrier, lien mort ou non, avec `fetcher` moqué (`lib/http.ts`,
// délai de 60 s) : le téléchargement réel n'a jamais lieu ici. Ils demandent `ical.js`
// pour le cas valide : `pnpm add ical.js` avant `pnpm test`.
import { afterEach, describe, expect, it, vi } from "vitest";

import { fetcher } from "@/lib/http";
import { weekStart } from "@/lib/week";

import { AuthenticationError, ServiceUnavailable } from "../shared/errors";
import { connectIcal } from "./index";

vi.mock("@/lib/http", () => ({ fetcher: vi.fn() }));

const mockedFetcher = vi.mocked(fetcher);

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

const mockFetcher = (status: number, content: string) =>
  mockedFetcher.mockResolvedValue({
    status,
    content,
    headers: new Headers(),
  });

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
  mockedFetcher.mockReset();
});

describe("connexion au calendrier iCal", () => {
  it("télécharge la semaine et ne déclare que la capability TIMETABLE", async () => {
    mockFetcher(200, VALID_ICS);
    const plugin = await connect("https://calendar.example.com/cal.ics");
    expect(plugin.kind).toBe("ical");
    expect(Object.keys(plugin.capabilities)).toEqual(["TIMETABLE"]);
    const courses =
      await plugin.capabilities.TIMETABLE?.getWeeklyTimetable(MONDAY);
    expect(courses).toHaveLength(1);
    expect(courses?.[0]?.subject).toBe("Réunion de famille");
    expect(mockedFetcher).toHaveBeenCalledWith({
      url: new URL("https://calendar.example.com/cal.ics"),
    });
  });

  it("convertit webcal:// en https:// avant de télécharger", async () => {
    mockFetcher(200, VALID_ICS);
    const plugin = await connect("webcal://calendar.example.com/cal.ics");
    await plugin.capabilities.TIMETABLE?.getWeeklyTimetable(MONDAY);
    expect(mockedFetcher).toHaveBeenCalledWith({
      url: new URL("https://calendar.example.com/cal.ics"),
    });
  });

  it.each([401, 403, 404])(
    "un lien mort (%s) est un ServiceUnavailable, jamais une AuthenticationError",
    async status => {
      mockFetcher(status, "");
      const plugin = await connect("https://calendar.example.com/mort.ics");
      const error = await plugin.capabilities.TIMETABLE?.getWeeklyTimetable(
        MONDAY
      ).catch(error => error);
      expect(error).toBeInstanceOf(ServiceUnavailable);
      expect(error).not.toBeInstanceOf(AuthenticationError);
    }
  );

  it("une erreur serveur (500) est un ServiceUnavailable", async () => {
    mockFetcher(500, "");
    const plugin = await connect("https://calendar.example.com/cal.ics");
    await expect(
      plugin.capabilities.TIMETABLE?.getWeeklyTimetable(MONDAY)
    ).rejects.toBeInstanceOf(ServiceUnavailable);
  });

  it("un calendrier injoignable (réseau) est un ServiceUnavailable", async () => {
    mockedFetcher.mockRejectedValue(new Error("boom"));
    const plugin = await connect("https://calendar.example.com/cal.ics");
    await expect(
      plugin.capabilities.TIMETABLE?.getWeeklyTimetable(MONDAY)
    ).rejects.toBeInstanceOf(ServiceUnavailable);
  });

  it("un fichier qui n'est pas un calendrier est un ServiceUnavailable", async () => {
    mockFetcher(200, "<html>ceci n'est pas un calendrier</html>");
    const plugin = await connect("https://calendar.example.com/cal.ics");
    await expect(
      plugin.capabilities.TIMETABLE?.getWeeklyTimetable(MONDAY)
    ).rejects.toBeInstanceOf(ServiceUnavailable);
  });

  it("une adresse illisible est un ServiceUnavailable et ne télécharge rien", async () => {
    mockFetcher(200, VALID_ICS);
    await expect(connect("pas une adresse")).rejects.toBeInstanceOf(
      ServiceUnavailable
    );
    expect(mockedFetcher).not.toHaveBeenCalled();
  });

  it("le jeton de l'adresse privée ne sort jamais dans un message d'erreur", async () => {
    mockFetcher(404, "");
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

  it("ne retélécharge pas le fichier pour une autre semaine", async () => {
    // Revue de Zeikrom : le fichier est gardé en mémoire, les autres semaines
    // sont tirées de cette copie (issue #58).
    mockFetcher(200, VALID_ICS);
    const plugin = await connect("https://calendar.example.com/cal.ics");
    const timetable = plugin.capabilities.TIMETABLE?.getWeeklyTimetable;
    expect(timetable).toBeDefined();
    const first = await timetable?.(MONDAY);
    expect(first).toHaveLength(1);
    const second = await timetable?.(new Date(2026, 0, 19));
    expect(second).toHaveLength(0);
    expect(mockedFetcher).toHaveBeenCalledTimes(1);
  });

  it("retélécharge le fichier à chaque synchro de la semaine en cours", async () => {
    // La synchro (toutes les 30 minutes) reprend les changements du
    // calendrier : la semaine en cours est toujours retéléchargée.
    mockFetcher(200, VALID_ICS);
    const plugin = await connect("https://calendar.example.com/cal.ics");
    const timetable = plugin.capabilities.TIMETABLE?.getWeeklyTimetable;
    const currentMonday = weekStart(new Date());
    await timetable?.(currentMonday);
    await timetable?.(currentMonday);
    expect(mockedFetcher).toHaveBeenCalledTimes(2);
  });
});
