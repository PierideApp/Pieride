import {
  AccountKind,
  BadCredentialsError,
  finishLoginManually,
  loginCredentials,
  loginToken,
  securityCheckPIN,
  SecurityError,
  securitySave,
  securitySource,
} from "@blockshub/pawnote-lts";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AuthenticationError } from "@/services/shared/errors";

import {
  isSameStudent,
  loginWithCredentials,
  loginWithEnt,
  parseCity,
  photoOf,
  splitName,
  toSchool,
  WrongPin,
} from "./login";

vi.mock("@/lib/http", () => ({
  allowInstance: vi.fn(),
  fetcher: vi.fn(),
  pronoteFetcher: vi.fn(),
}));
vi.mock("@/lib/image", () => ({}));
vi.mock("@/lib/devlog", () => ({ devExchange: vi.fn(), devResult: vi.fn() }));
vi.mock("@blockshub/pawnote-lts", async original => ({
  ...(await original<typeof import("@blockshub/pawnote-lts")>()),
  createSessionHandle: vi.fn(() => ({
    user: {
      name: "DUPONT Jean",
      resources: [
        {
          establishmentName: "Lycée Exemple",
          className: "1G2",
        },
      ],
    },
  })),
  loginCredentials: vi.fn(),
  loginToken: vi.fn(),
  securityCheckPIN: vi.fn(),
  securitySource: vi.fn(),
  securitySave: vi.fn(),
  finishLoginManually: vi.fn(),
}));

describe("splitName", () => {
  it.each([
    ["MARTIN Camille", "Camille", "MARTIN"],
    ["LE GOFF Anne-Sophie", "Anne-Sophie", "LE GOFF"],
    ["D'ALMEIDA Léo", "Léo", "D'ALMEIDA"],
    ["Inès L’HOSTIS", "Inès", "L’HOSTIS"],
    ["Camille", "Camille", ""],
  ])("découpe %s", (name, firstName, lastName) => {
    expect(splitName(name)).toEqual({ firstName, lastName });
  });
});

describe("parseCity", () => {
  it("lit la commune et ses coordonnées", () => {
    expect(
      parseCity({
        type: "FeatureCollection",
        features: [
          {
            geometry: { type: "Point", coordinates: [-1.68, 48.11] },
            properties: { city: "Rennes", postcode: "35000" },
          },
        ],
      })
    ).toEqual({ name: "Rennes", latitude: 48.11, longitude: -1.68 });
  });

  it.each([
    null,
    { features: [] },
    { features: [{ properties: { city: "Rennes" } }] },
    { features: [{ geometry: { coordinates: ["x", 1] }, properties: {} }] },
  ])("refuse %o", json => {
    expect(parseCity(json)).toBeNull();
  });
});

describe("toSchool", () => {
  const school = {
    name: "ÉCOLE EXEMPLE",
    latitude: 48.85,
    longitude: 2.35,
    postalCode: 75001,
    distance: 1200,
  };

  it("nettoie l'adresse, même avec des espaces", () => {
    expect(
      toSchool({
        ...school,
        url: "https://0000000a .index-education.net/0000000a /pronoteprimaire",
      })?.url
    ).toBe("https://0000000a.index-education.net/0000000a/pronoteprimaire");
    expect(
      toSchool({
        ...school,
        url: "https://0000000a.index-education.net/pronote/",
      })?.url
    ).toBe("https://0000000a.index-education.net/pronote");
  });

  it("ignore une adresse illisible", () => {
    expect(toSchool({ ...school, url: "pas une adresse" })).toBeNull();
  });
});

describe("photoOf", () => {
  it.each(["/9j/4AAQ\r\nSkZJRg==", "data:image/jpeg;base64,/9j/4AAQSkZJRg=="])(
    "décode le base64 de PRONOTE 2026 sans passer par le réseau : %j",
    async profilePictureBase64 => {
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      const photo = await photoOf({
        profilePicture: null,
        profilePictureBase64,
      });
      expect([...new Uint8Array((await photo?.arrayBuffer()) ?? [])]).toEqual([
        0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46,
      ]);
      expect(fetchSpy).not.toHaveBeenCalled();
      fetchSpy.mockRestore();
    }
  );
});

describe("authenticate (loginWithCredentials & loginWithEnt)", () => {
  const url = "https://0000000a.index-education.net/pronote";
  const deviceUUID = "device-1";

  const mockLoginCredentials = vi.mocked(loginCredentials);
  const mockLoginToken = vi.mocked(loginToken);
  const mockCheckPIN = vi.mocked(securityCheckPIN);
  const mockSecuritySource = vi.mocked(securitySource);
  const mockSecuritySave = vi.mocked(securitySave);
  const mockFinishLogin = vi.mocked(finishLoginManually);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  const makeSecurityError = (shouldEnterPIN: boolean) => {
    const error = Object.create(SecurityError.prototype) as SecurityError;
    Object.assign(error, {
      handle: {
        shouldCustomPassword: false,
        shouldCustomDoubleAuth: false,
        shouldEnterPIN,
        context: {
          authentication: { auth: 1 },
          identity: { id: 1 },
          initialUsername: "jdupont",
        },
      },
    });
    return error;
  };

  it("connecte par identifiants sans jamais inclure le mot de passe dans le résultat", async () => {
    mockLoginCredentials.mockResolvedValue({
      url,
      username: "jdupont",
      token: "jeton-1",
      kind: AccountKind.STUDENT,
      navigatorIdentifier: "nav-1",
    });

    const result = await loginWithCredentials(
      url,
      "jdupont",
      "mot-de-passe-secret",
      deviceUUID
    );

    expect(result.kind).toBe("done");
    if (result.kind !== "done") {
      return;
    }
    expect(result.login.secret).toEqual({
      url,
      username: "jdupont",
      token: "jeton-1",
      kind: AccountKind.STUDENT,
      deviceUUID,
      navigatorIdentifier: "nav-1",
    });
    expect(result.login.secret).not.toHaveProperty("password");
    expect(JSON.stringify(result.login)).not.toContain("mot-de-passe-secret");
  });

  it("traduit un mauvais mot de passe en AuthenticationError", async () => {
    mockLoginCredentials.mockRejectedValue(new BadCredentialsError());

    await expect(
      loginWithCredentials(url, "jdupont", "mauvais-mdp", deviceUUID)
    ).rejects.toBeInstanceOf(AuthenticationError);
  });

  it("gère la demande de code PIN et refuse un mauvais PIN", async () => {
    mockLoginCredentials.mockRejectedValue(makeSecurityError(true));

    const result = await loginWithCredentials(
      url,
      "jdupont",
      "mot-de-passe-secret",
      deviceUUID
    );

    expect(result.kind).toBe("pin");
    if (result.kind !== "pin") {
      return;
    }

    mockCheckPIN.mockResolvedValue(false);
    await expect(result.finish("0000")).rejects.toBeInstanceOf(WrongPin);

    mockCheckPIN.mockResolvedValue(true);
    mockFinishLogin.mockResolvedValue({
      url,
      username: "jdupont",
      token: "jeton-pin",
      kind: AccountKind.STUDENT,
      navigatorIdentifier: "nav-pin",
    });

    const login = await result.finish("1234");
    expect(mockSecuritySource).toHaveBeenCalledTimes(1);
    expect(mockSecuritySave).toHaveBeenCalledTimes(1);
    expect(login.secret.token).toBe("jeton-pin");
    expect(JSON.stringify(login)).not.toContain("mot-de-passe-secret");
  });

  it("connecte aussi via ENT avec la même logique authenticate", async () => {
    mockLoginToken.mockResolvedValue({
      url,
      username: "jdupont",
      token: "jeton-ent",
      kind: AccountKind.STUDENT,
      navigatorIdentifier: "nav-ent",
    });

    const result = await loginWithEnt(
      url,
      { login: "jdupont", token: "ent-token" },
      deviceUUID
    );

    expect(result.kind).toBe("done");
    if (result.kind !== "done") {
      return;
    }
    expect(result.login.secret.token).toBe("jeton-ent");
  });
});

describe("isSameStudent", () => {
  const url = "https://0000000a.index-education.net/pronote";
  const login = {
    secret: {
      url,
      username: "Jean.Dupont",
      token: "jeton",
      kind: AccountKind.STUDENT,
      deviceUUID: "device-1",
    },
    profile: { firstName: "Jean", lastName: "DUPONT" },
  };

  it("reconnaît le même élève malgré les différences de casse", () => {
    const match = isSameStudent(login);
    expect(
      match(
        JSON.stringify({
          url,
          username: "jean.dupont",
          token: "autre-jeton",
          deviceUUID: "device-2",
          kind: AccountKind.STUDENT,
        })
      )
    ).toBe(true);
    expect(
      match(
        JSON.stringify({
          url,
          username: "autre.eleve",
          token: "autre-jeton",
          deviceUUID: "device-2",
          kind: AccountKind.STUDENT,
        })
      )
    ).toBe(false);
    expect(match("invalide")).toBe(false);
  });
});
