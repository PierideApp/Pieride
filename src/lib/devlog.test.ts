import { isTauri } from "@tauri-apps/api/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SchoolServicePlugin } from "@/services/shared/plugin";

import {
  devExchange,
  devOrigin,
  devPlugin,
  devRequest,
  devResult,
} from "./devlog";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: vi.fn(() => true) }));

const PRONOTE = new URL(
  "https://0000000a.index-education.net/pronote/appelfonction/3/123456/abcdef"
);
/** Le corps qui part chez PRONOTE : le nom en clair, les données souvent chiffrées. */
const body = (nom: string) =>
  JSON.stringify({
    session: 123456,
    numeroOrdre: "abcdef",
    nom,
    donneesSec: "a1b2c3",
  });

const answer = (body: unknown, type = "application/json", status = 200) => ({
  status,
  headers: new Headers({ "Content-Type": type, "Set-Cookie": "id=biscuit" }),
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});

let log: ReturnType<typeof vi.spyOn>;
let group: ReturnType<typeof vi.spyOn>;
const shown = (label: string) =>
  log.mock.calls.find(([first]: unknown[]) => first === label)?.[1];
/** Tout ce qui est passé à la console, en texte. */
const printed = () => JSON.stringify([...log.mock.calls, ...group.mock.calls]);

beforeEach(() => {
  log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  group = vi
    .spyOn(console, "groupCollapsed")
    .mockImplementation(() => undefined);
  vi.spyOn(console, "groupEnd").mockImplementation(() => undefined);
  vi.mocked(isTauri).mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("devExchange", () => {
  it("montre la fonction, son état, sa durée, puis l'envoyé et le reçu déchiffrés", async () => {
    await devRequest({
      url: PRONOTE,
      method: "POST",
      body: body("PageActualites"),
      response: answer("chiffré"),
      duration: 121.4,
    });
    expect(log).not.toHaveBeenCalled();
    devExchange({
      name: "PageActualites",
      request: { donnees: { modesAffActus: [0] } },
      response: { donnees: { listeModesAff: [] } },
    });
    expect(group).toHaveBeenCalledWith(
      "[pronote] PageActualites · 200 · 121 ms"
    );
    expect(log).toHaveBeenCalledWith("envoyé", {
      donnees: { modesAffActus: [0] },
    });
    expect(log).toHaveBeenCalledWith("reçu", {
      donnees: { listeModesAff: [] },
    });
  });

  it("lit le nom de la fonction avec les clés de PRONOTE 2025.1.3", async () => {
    await devRequest({
      url: PRONOTE,
      method: "POST",
      body: JSON.stringify({
        session: 1,
        no: "x",
        id: "DernieresNotes",
        dataSec: "a1",
      }),
      response: answer("chiffré"),
      duration: 5,
    });
    devExchange({ name: "DernieresNotes", request: {}, response: {} });
    expect(group).toHaveBeenCalledWith("[pronote] DernieresNotes · 200 · 5 ms");
  });

  it("montre l'erreur quand pawnote refuse la réponse", () => {
    const error = new Error("La page a expiré");
    devExchange({ name: "DernieresNotes", request: {}, error });
    expect(group).toHaveBeenCalledWith(
      "[pronote] DernieresNotes · réponse refusée"
    );
    expect(log).toHaveBeenCalledWith("erreur", error);
  });

  it.each([
    "Identification",
    "Authentification",
    "SecurisationCompteDoubleAuth",
  ])("ne montre jamais le contenu de %s", name => {
    devExchange({
      name,
      request: { donnees: { identifiant: "camille" } },
      response: { donnees: { jetonConnexionAppliMobile: "secret" } },
    });
    expect(log).toHaveBeenCalledWith(
      `[pronote] ${name} (contenu masqué : connexion)`
    );
    expect(printed()).not.toContain("camille");
    expect(printed()).not.toContain("secret");
  });
});

describe("devRequest", () => {
  it("signale une requête PRONOTE restée sans réponse", async () => {
    await devRequest({
      url: PRONOTE,
      method: "POST",
      body: body("PageEmploiDuTemps"),
      failure: "timeout",
      duration: 60_000,
    });
    expect(log).toHaveBeenCalledWith(
      "[pronote] PageEmploiDuTemps · échec · 60000 ms · timeout"
    );
  });

  it("détaille une requête d'un service non déclaré, jetons masqués", async () => {
    await devRequest({
      url: new URL("https://api.exemple.fr/eleves/4821/repas?jour=2&jeton=abc"),
      method: "POST",
      headers: { "User-Agent": "Piéride", Authorization: "Bearer abc" },
      body: JSON.stringify({ midi: true, apiKey: "abc" }),
      response: answer({
        repas: [{ id: 12, plat: "Gratin" }],
        session: { id: "abc", numero: 99, vide: "", absent: null },
        photo: "https://exemple.fr/p.jpg?taille=2&token=abc",
        brut: JSON.stringify({ jeton: "abc", jour: 2 }),
      }),
      duration: 12,
    });
    expect(group).toHaveBeenCalledWith(
      "[http] POST api.exemple.fr/eleves/:id/repas · 200 · 12 ms"
    );
    expect(shown("paramètres")).toEqual({ jour: "2", jeton: "***" });
    expect(shown("en-têtes")).toEqual({
      envoyés: { "user-agent": "Piéride", authorization: "***" },
      reçus: { "content-type": "application/json", "set-cookie": "***" },
    });
    expect(shown("envoyé")).toEqual({ midi: true, apiKey: "***" });
    expect(shown("reçu")).toEqual({
      repas: [{ id: 12, plat: "Gratin" }],
      session: { id: "***", numero: "***", vide: "", absent: null },
      photo: "https://exemple.fr/p.jpg?taille=2&token=***",
      brut: '{"jeton":"***","jour":2}',
    });
    expect(printed()).not.toContain("abc");
    expect(printed()).not.toContain("biscuit");
  });

  it("garde lisibles les clés qui ressemblent à un secret sans en être un", async () => {
    const data = {
      listePossessionsMessages: ["a"],
      author: "Mme Roux",
      passage: "12:05",
      annonce: "Sortie",
      secretariat: "B12",
    };
    devResult("pronote", "test", data);
    expect(shown("[pronote] ↳ test")).toEqual(data);
  });

  it.each([
    ["https://api.exemple.fr/v1/auth/login", JSON.stringify({ pin: "0000" })],
    ["https://api.exemple.fr/v1/entrer", JSON.stringify({ password: "0000" })],
    [
      "https://api.exemple.fr/v1/entrer",
      new URLSearchParams({ data: JSON.stringify({ motdepasse: "0000" }) }),
    ],
    ["https://api.exemple.fr/soap", "<a><userPassword>0000</userPassword></a>"],
  ])(
    "masque toute la connexion d'un service non déclaré : %s",
    async (url, sent) => {
      await devRequest({
        url: new URL(url),
        method: "POST",
        body: sent,
        response: answer({ nom: "Camille" }),
        duration: 1,
      });
      expect(group).not.toHaveBeenCalled();
      expect(printed()).toContain("contenu masqué");
      expect(printed()).not.toContain("0000");
      expect(printed()).not.toContain("Camille");
    }
  );

  it("masque les secrets d'une réponse en texte", async () => {
    await devRequest({
      url: new URL("https://api.exemple.fr/page"),
      method: "GET",
      response: answer(
        '<PIN>1234</PIN><session id="1">xyz</session><input value="0123456789abcdef0123456789"><p>token: xyz</p><b>Menu</b>',
        "text/html; charset=utf-8"
      ),
      duration: 1,
    });
    expect(shown("reçu")).toBe(
      '<PIN>***</PIN><session id="1">***</session><input value="***"><p>token: ***</p><b>Menu</b>'
    );
  });

  it.each([
    ["XML échappé", "&lt;TOKEN&gt;abc&lt;/TOKEN&gt;&lt;B&gt;Menu&lt;/B&gt;"],
    ["CDATA", "<token a='1'><![CDATA[abc]]></token><b>Menu</b>"],
    [
      "champ caché",
      '<input type="hidden" name="pid" value="abc"><input name="q" value="Menu">',
    ],
    ["JWT", "<b>Menu</b> eyJhbc.eyJz.abc"],
  ])("masque un secret dans un texte : %s", async (_, text) => {
    await devRequest({
      url: new URL("https://api.exemple.fr/page"),
      method: "GET",
      response: answer(text, "text/html"),
      duration: 1,
    });
    expect(shown("reçu")).toContain("Menu");
    expect(shown("reçu")).toContain("***");
    expect(printed()).not.toMatch(/abc|camille/);
  });

  it.each([
    ["eyJhbc.eyJz.abc", "***"],
    ["https://camille:abc@exemple.fr/a", "https://exemple.fr/a"],
    ["https://exemple.fr/a#jeton=abc", "https://exemple.fr/a"],
  ])("masque un secret dans un champ ordinaire : %s", (lien, expected) => {
    devResult("pronote", "test", { lien });
    expect(shown("[pronote] ↳ test")).toEqual({ lien: expected });
  });

  it("montre où mène une redirection, sans son jeton", async () => {
    await devRequest({
      url: new URL("https://api.exemple.fr/fichier"),
      method: "GET",
      response: {
        status: 302,
        headers: new Headers({
          Location: "https://docs.exemple.fr/a.pdf?page=2&token=abc",
        }),
        text: async () => "",
      },
      duration: 1,
    });
    expect(shown("en-têtes")).toEqual({
      envoyés: {},
      reçus: { location: "https://docs.exemple.fr/a.pdf?page=2&token=***" },
    });
  });

  it("résume un fichier sans le lire", async () => {
    const text = vi.fn(async () => "%PDF");
    const headers = new Headers({
      "Content-Type": "application/octet-stream",
      "Content-Length": "48000",
    });
    await devRequest({
      url: new URL("https://api.exemple.fr/fichier"),
      method: "GET",
      response: { status: 200, headers, text },
      duration: 1,
    });
    expect(text).not.toHaveBeenCalled();
    expect(shown("reçu")).toEqual({
      fichier: "application/octet-stream",
      ko: 47,
    });
  });

  it("signale une réponse coupée ou un refus HTTP", async () => {
    const url = new URL("https://api.exemple.fr/notes");
    const cut = {
      ...answer(""),
      text: () => Promise.reject(new Error("coupé")),
    };
    await devRequest({ url, method: "GET", response: cut, duration: 1 });
    await devRequest({
      url,
      method: "GET",
      response: answer({}, "application/json", 403),
      duration: 1,
    });
    expect(group.mock.calls.flat()).toEqual([
      "[http] GET api.exemple.fr/notes · 200 · 1 ms · réponse interrompue",
      "[http] GET api.exemple.fr/notes · 403 · 1 ms · refusé",
    ]);
  });

  it("montre l'action, le code et les textes en Base64 d'ÉcoleDirecte", async () => {
    const request = {
      url: new URL(
        "https://api.ecoledirecte.com/v3/Eleves/4821/cahierdetexte/2026-12-15.awp?verbe=get&v=8.0.0"
      ),
      method: "POST",
      headers: { "Content-Type": "x-www-form-urlencoded", "X-Token": "abc" },
      body: "data=%7B%22anneeScolaire%22%3A%22%22%7D",
      duration: 142,
    };
    await devRequest({
      ...request,
      response: answer({
        code: 200,
        token: "abc",
        data: { contenu: "PHA+UsOpdmlzZXI8L3A+", matiere: "Anglais" },
      }),
    });
    await devRequest({
      ...request,
      response: answer({ code: 520, token: "", message: "Token invalide" }),
    });
    expect(group.mock.calls.flat()).toEqual([
      "[ecoledirecte] get Eleves/:id/cahierdetexte/2026-12-15 · 200 · 142 ms",
      "[ecoledirecte] get Eleves/:id/cahierdetexte/2026-12-15 · 200 · 142 ms · refusé (code 520)",
    ]);
    expect(shown("envoyé")).toEqual({ data: { anneeScolaire: "" } });
    expect(shown("reçu")).toEqual({
      code: 200,
      token: "***",
      data: {
        contenu: "PHA+UsOpdmlzZXI8L3A+ → <p>Réviser</p>",
        matiere: "Anglais",
      },
    });
    expect(printed()).not.toContain("abc");
  });

  it("ne montre que le code de la connexion à ÉcoleDirecte", async () => {
    await devRequest({
      url: new URL("https://api.ecoledirecte.com/v3/login.awp?v=8.0.0"),
      method: "POST",
      body: new URLSearchParams({ data: '{"identifiant":"camille"}' }),
      response: answer({ code: 250, data: { accounts: ["Martin"] } }),
      duration: 310,
    });
    expect(log).toHaveBeenCalledWith(
      "[ecoledirecte] login · 200 · 310 ms · refusé (code 250) (contenu masqué : connexion)"
    );
    expect(printed()).not.toMatch(/camille|Martin/);
  });

  it("garde l'original à côté d'un texte décodé", async () => {
    await devRequest({
      url: new URL("https://api.ecoledirecte.com/v3/a.awp?verbe=get"),
      method: "POST",
      response: answer({
        code: 200,
        note: "MTIsNQ==",
        prof: "acalypha",
        long: btoa("a".repeat(60)),
      }),
      duration: 1,
    });
    expect(shown("reçu")).toEqual({
      code: 200,
      note: "MTIsNQ== → 12,5",
      prof: expect.stringMatching(/^acalypha → /),
      long: `${btoa("a".repeat(30))}… → ${"a".repeat(60)}`,
    });
  });

  it.each([
    ["l'iCal ajouté après", ["pronote", "ical"]],
    ["l'iCal ajouté avant", ["ical", "pronote"]],
  ] as const)(
    "cache la page de connexion de PRONOTE, même avec son iCal : %s",
    async (_, kinds) => {
      const origin = `https://${kinds.join("-")}.exemple.fr`;
      kinds.forEach(kind => devOrigin(origin, kind));
      await devRequest({
        url: new URL(`${origin}/pronote/mobile.eleve.html?fd=1`),
        method: "GET",
        response: answer("Start ({h:'12',e:'camille'})", "text/html"),
        duration: 1,
      });
      await devRequest({
        url: new URL(`${origin}/pronote/ical/Edt.ics?icalsecurise=abc`),
        method: "GET",
        response: answer("BEGIN:VCALENDAR", "text/calendar"),
        duration: 1,
      });
      expect(log).toHaveBeenCalledWith(
        "[pronote] /pronote/mobile.eleve.html · 200 · 1 ms (contenu masqué : connexion)"
      );
      expect(group).toHaveBeenCalledExactlyOnceWith(
        "[pronote] /*** · 200 · 1 ms"
      );
      expect(printed()).not.toMatch(/camille|abc/);
    }
  );

  it("cache l'adresse d'un calendrier, déclaré ou non", async () => {
    devOrigin("https://calendrier.exemple.fr/publie/secret1", "ical");
    const response = answer(
      "BEGIN:VCALENDAR\nUID:0123456789abcdef0123456789\nURL:https://x.fr/ical/secret3",
      "text/calendar"
    );
    await devRequest({
      url: new URL("https://calendrier.exemple.fr/publie/secret1?cle=secret2"),
      method: "GET",
      response,
      duration: 8,
    });
    await devRequest({
      url: new URL("https://autre.exemple.fr/secret1/basic.ics?cle=secret2"),
      method: "GET",
      response,
      duration: 8,
    });
    expect(group.mock.calls.flat()).toEqual([
      "[ical] GET calendrier.exemple.fr/*** · 200 · 8 ms",
      "[http] GET autre.exemple.fr/*** · 200 · 8 ms",
    ]);
    expect(shown("reçu")).toBe(
      "BEGIN:VCALENDAR\nUID:0123456789abcdef0123456789\nURL:https://x.fr/***"
    );
    expect(printed()).not.toContain("secret");
  });

  it("n'affiche rien hors de Tauri : `pnpm dev` seul, tests", async () => {
    vi.mocked(isTauri).mockReturnValue(false);
    await devRequest({ url: PRONOTE, method: "POST", duration: 1 });
    devExchange({ name: "DernieresNotes", request: {}, response: {} });
    devResult("pronote", "résultat de pawnote", { notes: [] });
    expect(log).not.toHaveBeenCalled();
    expect(group).not.toHaveBeenCalled();
  });
});

describe("devResult", () => {
  it("montre ce que pawnote a tiré, rien pour une requête sans résultat", () => {
    devResult("pronote", "résultat de pawnote", { grades: [] });
    devResult("pronote", "résultat de pawnote", undefined);
    expect(log).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith("[pronote] ↳ résultat de pawnote", {
      grades: [],
    });
  });
});

describe("devPlugin", () => {
  const getNews = vi.fn<(known: ReadonlyMap<string, never>) => Promise<[]>>();
  const plugin: SchoolServicePlugin = {
    kind: "ecoledirecte",
    capabilities: {
      NEWS: {
        getNews,
        setNewsAsRead: async () => undefined,
        setNewsAsAcknowledged: async () => undefined,
      },
    },
  };

  it("montre ce que le service rend à l'AccountManager, sans le changer", async () => {
    const result: [] = [];
    getNews.mockResolvedValue(result);
    const known = new Map<string, never>();
    const { NEWS, GRADES } = devPlugin(plugin).capabilities;
    expect(GRADES).toBeUndefined();
    await expect(NEWS?.getNews(known)).resolves.toBe(result);
    expect(getNews).toHaveBeenCalledWith(known);
    expect(log).toHaveBeenCalledWith("[ecoledirecte] ↳ NEWS.getNews", []);
  });

  it("montre l'erreur d'un service, masquée, et la laisse remonter", async () => {
    const error = new TypeError("token=abc illisible");
    error.stack = `TypeError: ${error.message}
    at parse (http://localhost:1420/src/services/ical/parse.ts:12:3)`;
    getNews.mockRejectedValue(error);
    await expect(
      devPlugin(plugin).capabilities.NEWS?.getNews(new Map())
    ).rejects.toBe(error);
    expect(shown("[ecoledirecte] ↳ NEWS.getNews · erreur")).toEqual({
      name: "TypeError",
      message: "token=*** illisible",
      stack: expect.stringContaining("/src/services/ical/parse.ts:12:3"),
    });
    expect(printed()).not.toContain("abc");
  });
});
