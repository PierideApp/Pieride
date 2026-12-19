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
});
