import { type Account, type Client } from "@blockshub/blocksdirecte";
import { afterEach, describe, expect, it, vi } from "vitest";

import { allowInstance } from "@/lib/http";

import { EcoledirecteSession, parseEcoledirecteSecret } from "./session";

vi.mock("@/lib/http", () => ({ allowInstance: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function sessionForDownload() {
  const account = { id: 123, accessToken: "renewed-token" };
  const client = {
    auth: {
      refreshToken: vi.fn(async () => ({
        token: "token",
        accounts: [account],
      })),
      setAccount: vi.fn(),
      getAccount: () => account,
    },
  } as unknown as Client;
  return new EcoledirecteSession(
    client,
    {
      username: "student",
      accessToken: "refresh-token",
      accountId: 123,
      accountKind: "E" as Account["typeCompte"],
      deviceUUID: "device",
    },
    async () => Promise.resolve()
  );
}

describe("parseEcoledirecteSecret", () => {
  it("lit un secret valide conservé dans le trousseau", () => {
    expect(
      parseEcoledirecteSecret(
        JSON.stringify({
          username: "eleve",
          accessToken: "token-test",
          accountId: 123,
          accountKind: "E",
          deviceUUID: "device-test",
        })
      )
    ).toEqual({
      username: "eleve",
      accessToken: "token-test",
      accountId: 123,
      accountKind: "E",
      deviceUUID: "device-test",
    });
  });

  it("refuse une structure de secret invalide", () => {
    expect(
      parseEcoledirecteSecret(
        JSON.stringify({
          username: "eleve",
          accessToken: "token-test",
          accountId: "123",
          accountKind: "unknown",
          deviceUUID: "device-test",
        })
      )
    ).toBeNull();
    expect(parseEcoledirecteSecret("{")).toBeNull();
  });
});

describe("EcoledirecteSession.getFileStream", () => {
  it("suit une redirection ÉcoleDirecte sans transmettre le jeton", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: {
            location: "https://doc1.ecoledirecte.com/fichier.pdf",
          },
        })
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([37, 80, 68, 70]), {
          headers: { "content-type": "application/pdf" },
        })
      );
    vi.stubGlobal("fetch", fetchMock);
    const session = sessionForDownload();
    await session.open();

    const stream = await session.getFileStream({
      id: "\\\\RNE\\W\\123\\Documents\\cours.pdf",
      type: "CLOUD",
    });

    expect(stream).not.toBeNull();
    expect(allowInstance).toHaveBeenCalledWith(
      "https://doc1.ecoledirecte.com",
      "ecoledirecte"
    );
    const first = fetchMock.mock.calls[0]!;
    expect(new URL(String(first[0])).searchParams.get("fichierId")).toBe(
      "\\\\RNE\\W\\123\\Documents\\cours.pdf"
    );
    expect(first[1]?.method).toBe("POST");
    const redirected = fetchMock.mock.calls[1]!;
    expect(redirected[1]?.method).toBe("GET");
    expect(new Headers(redirected[1]?.headers).has("X-Token")).toBe(false);
  });

  it("refuse une redirection hors des domaines ÉcoleDirecte", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: "https://example.com/fichier.pdf" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const session = sessionForDownload();
    await session.open();

    await expect(
      session.getFileStream({ id: "\\\\RNE\\W\\123\\cours.pdf", type: "CLOUD" })
    ).rejects.toThrow("domaine refusé");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(allowInstance).not.toHaveBeenCalled();
  });

  it("télécharge un fichier d'espace de travail avec le type et le contexte de l'espace", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(new Uint8Array([37, 80, 68, 70]), {
        headers: { "content-type": "application/pdf" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const session = sessionForDownload();
    await session.open();

    const stream = await session.getFileStream({
      id: "\\\\CLOUD08\\cloud\\0921365J\\W\\314\\01- CORRECTION EVAL 1-sept2026-2nde2-SUJETAetB.pdf",
      type: "CLOUD",
    });

    expect(stream).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    const params = new URL(String(url)).searchParams;
    expect(params.get("verbe")).toBe("get");
    expect(params.get("fichierId")).toBe(
      "\\\\CLOUD08\\cloud\\0921365J\\W\\314\\01- CORRECTION EVAL 1-sept2026-2nde2-SUJETAetB.pdf"
    );
    // Le serveur ne sert un fichier d'espace de travail que si la requête
    // nomme son entité : type CLOUD + idEntity/typeEntity dans le corps
    // (Mathr81, vérifié sur l'API live). L'entité (314, W) vient du chemin
    // UNC lui-même.
    expect(params.get("leTypeDeFichier")).toBe("CLOUD");
    expect(params.has("v")).toBe(false);
    expect(init?.method).toBe("POST");
    expect(new URLSearchParams(String(init?.body)).get("data")).toBe(
      JSON.stringify({ forceDownload: 0, idEntity: 314, typeEntity: "W" })
    );
    expect(new Headers(init?.headers).get("X-Token")).toBe("token");
  });

  it("envoie le fichierId brut dans l'URL (antislashs non encodés)", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(new Uint8Array([37, 80, 68, 70]), {
        headers: { "content-type": "application/pdf" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const session = sessionForDownload();
    await session.open();

    const stream = await session.getFileStream({
      id: "\\\\CLOUD08\\cloud\\0921365J\\W\\314\\01- CORRECTION EVAL 1-sept2026-2nde2-SUJETAetB.pdf",
      type: "CLOUD",
    });

    expect(stream).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    const rawUrl = String(url);
    // Antislashs du chemin UNC envoyés tels quels, comme BlocksDirecte :
    // `searchParams` les encoderait en %5C et le serveur ne retrouve alors
    // pas le fichier (page « Aucun fichier disponible au téléchargement »).
    expect(rawUrl).toContain("fichierId=\\\\CLOUD08\\cloud\\0921365J");
    expect(rawUrl).not.toContain("%5C");
    expect(rawUrl).not.toContain("%5c");
    expect(rawUrl).toContain("leTypeDeFichier=CLOUD");
    const params = new URL(rawUrl).searchParams;
    expect(params.get("verbe")).toBe("get");
    expect(params.get("fichierId")).toBe(
      "\\\\CLOUD08\\cloud\\0921365J\\W\\314\\01- CORRECTION EVAL 1-sept2026-2nde2-SUJETAetB.pdf"
    );
    expect(params.get("leTypeDeFichier")).toBe("CLOUD");
    expect(params.has("v")).toBe(false);
    expect(init?.method).toBe("POST");
    expect(new URLSearchParams(String(init?.body)).get("data")).toBe(
      JSON.stringify({ forceDownload: 0, idEntity: 314, typeEntity: "W" })
    );
    // Jeton de session renouvelé (result.token du refresh), pas
    // l'accessToken du compte (celui-ci est sauvegardé dans le secret).
    expect(new Headers(init?.headers).get("X-Token")).toBe("token");
  });

  it("envoie un identifiant numérique brut, sans encodage", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(new Uint8Array([37, 80, 68, 70]), {
        headers: { "content-type": "application/pdf" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const session = sessionForDownload();
    await session.open();

    const stream = await session.getFileStream({ id: "123" });

    expect(stream).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    const rawUrl = String(url);
    expect(rawUrl).toContain("fichierId=123");
    expect(rawUrl).not.toContain("%5C");
    const params = new URL(rawUrl).searchParams;
    expect(params.get("verbe")).toBe("get");
    expect(params.get("fichierId")).toBe("123");
    expect(params.has("v")).toBe(false);
    expect(init?.method).toBe("POST");
  });

  it("télécharge un document administratif sans le paramètre v", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(new Uint8Array([37, 80, 68, 70]), {
        headers: { "content-type": "application/pdf" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const session = sessionForDownload();
    await session.open();

    const stream = await session.getFileStream({ id: "123" });

    expect(stream).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    const params = new URL(String(url)).searchParams;
    expect(params.get("verbe")).toBe("get");
    expect(params.get("fichierId")).toBe("123");
    expect(params.has("leTypeDeFichier")).toBe(false);
    expect(params.has("v")).toBe(false);
    expect(init?.method).toBe("POST");
  });

  it("envoie le contexte de l'élève pour un fichier du cloud personnel (E)", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(new Uint8Array([37, 80, 68, 70]), {
        headers: { "content-type": "application/pdf" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const session = sessionForDownload();
    await session.open();

    const stream = await session.getFileStream({
      id: "\\\\CLOUD08\\cloud\\0921365J\\E\\12345\\dossier\\fichier.pdf",
      type: "CLOUD",
    });

    expect(stream).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    const params = new URL(String(url)).searchParams;
    expect(params.get("verbe")).toBe("get");
    expect(params.get("leTypeDeFichier")).toBe("CLOUD");
    expect(params.has("v")).toBe(false);
    expect(init?.method).toBe("POST");
    // Sans le contexte de l'élève, le serveur répond 200 avec la page
    // « Aucun fichier disponible au téléchargement ».
    expect(new URLSearchParams(String(init?.body)).get("data")).toBe(
      JSON.stringify({ forceDownload: 0, idEntity: 12345, typeEntity: "E" })
    );
    expect(new Headers(init?.headers).get("X-Token")).toBe("token");
  });

  it("n'envoie pas le contexte si le chemin UNC n'a pas la forme attendue", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(new Uint8Array([37, 80, 68, 70]), {
        headers: { "content-type": "application/pdf" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const session = sessionForDownload();
    await session.open();

    const stream = await session.getFileStream({
      id: "\\\\SERVEUR\\partage\\fichier.pdf",
      type: "CLOUD",
    });

    expect(stream).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    const params = new URL(String(url)).searchParams;
    expect(params.has("leTypeDeFichier")).toBe(false);
    expect(params.has("v")).toBe(false);
    expect(init?.method).toBe("POST");
    expect(new URLSearchParams(String(init?.body)).get("data")).toBe(
      JSON.stringify({ forceDownload: 0 })
    );
  });

  it("extrait l'entité d'un chemin UNC court (sans cloud/étab)", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(new Uint8Array([37, 80, 68, 70]), {
        headers: { "content-type": "application/pdf" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const session = sessionForDownload();
    await session.open();

    const stream = await session.getFileStream({
      id: "\\\\RNE\\W\\123\\Documents\\cours.pdf",
      type: "CLOUD",
    });

    expect(stream).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    const params = new URL(String(url)).searchParams;
    expect(params.get("leTypeDeFichier")).toBe("CLOUD");
    expect(params.has("v")).toBe(false);
    expect(init?.method).toBe("POST");
    expect(new URLSearchParams(String(init?.body)).get("data")).toBe(
      JSON.stringify({ forceDownload: 0, idEntity: 123, typeEntity: "W" })
    );
    expect(new Headers(init?.headers).get("X-Token")).toBe("token");
  });

  it("envoie le contexte de l'entité fournie, même si l'id n'est pas un chemin UNC", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(new Uint8Array([37, 80, 68, 70]), {
        headers: { "content-type": "application/pdf" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const session = sessionForDownload();
    await session.open();

    const stream = await session.getFileStream({
      id: "fichier-98765",
      type: "CLOUD",
      entityId: 314,
      entityType: "W",
    });

    expect(stream).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    const params = new URL(String(url)).searchParams;
    expect(params.get("leTypeDeFichier")).toBe("CLOUD");
    expect(params.has("v")).toBe(false);
    expect(init?.method).toBe("POST");
    expect(new URLSearchParams(String(init?.body)).get("data")).toBe(
      JSON.stringify({ forceDownload: 0, idEntity: 314, typeEntity: "W" })
    );
    expect(new Headers(init?.headers).get("X-Token")).toBe("token");
  });

  it("préfère l'entité fournie à celle extraite du chemin UNC", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(new Uint8Array([37, 80, 68, 70]), {
        headers: { "content-type": "application/pdf" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const session = sessionForDownload();
    await session.open();

    const stream = await session.getFileStream({
      id: "\\\\RNE\\W\\999\\Documents\\cours.pdf",
      type: "CLOUD",
      entityId: 314,
      entityType: "W",
    });

    expect(stream).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0]!;
    expect(new URLSearchParams(String(init?.body)).get("data")).toBe(
      JSON.stringify({ forceDownload: 0, idEntity: 314, typeEntity: "W" })
    );
  });
});
