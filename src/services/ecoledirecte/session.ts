import "@/lib/buffer";

import {
  type Account,
  Client,
  Invalid2FAKey,
  InvalidCredentials,
  Require2FA,
} from "@blockshub/blocksdirecte";

import { allowInstance } from "@/lib/http";
import { resizeImage } from "@/lib/image";

import {
  AuthenticationError,
  SecurityChallenge,
  ServiceUnavailable,
} from "../shared/errors";

const API_ORIGIN = "https://api.ecoledirecte.com";
const API_VERSION = "8.0.0";
const API_USER_AGENT =
  "BlocksDirecte/1.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 EDMOBILE v8.0.0";
const MAX_FILE_REDIRECTS = 5;

const isEcoledirecteUrl = (url: URL) =>
  url.protocol === "https:" &&
  !url.username &&
  !url.password &&
  (url.hostname === "ecoledirecte.com" ||
    url.hostname.endsWith(".ecoledirecte.com"));

/**
 * Extrait l'entité d'un chemin UNC ÉcoleDirecte
 * (`\\SERVEUR\cloud\<étab>\<E|W>\<id>\...`, ou sa forme courte
 * `\\SERVEUR\<E|W>\<id>\...`) : le serveur ne sert un fichier que si la
 * requête nomme son entité (`idEntity` + `typeEntity`, voir
 * Mathr81/ecole-directe-mcp, vérifié sur l'API live). Retourne `null` si
 * l'id n'est pas un chemin UNC de ce type.
 */
type FileEntity = { id: number; type: "E" | "W" };

function entityOf(fileId: string): FileEntity | null {
  const match = /^\\\\[^\\]+\\(?:cloud\\[^\\]+\\)?([EW])\\(\d+)\\/.exec(fileId);
  return match ? { id: Number(match[2]), type: match[1] as "E" | "W" } : null;
}

export interface EcoledirecteFileDownload {
  id: string;
  type?: string;
  archive?: string;
  /** Entité du fichier (élève ou espace de travail), quand elle est connue à la liste. */
  entityId?: number;
  entityType?: "E" | "W";
}

/** Jeton de renouvellement et identifiant du profil, conservés uniquement dans le trousseau. */
export interface EcoledirecteSecret {
  username: string;
  accessToken: string;
  accountId: number;
  accountKind: Account["typeCompte"];
  deviceUUID: string;
}

export interface EcoledirecteLogin {
  secret: EcoledirecteSecret;
  account: Account;
  authToken: string;
}

export interface TwoFactorChallenge {
  question: string;
  propositions: string[];
  finish(answer: string): Promise<EcoledirecteLogin>;
}

export class InvalidSecurityAnswer extends Error {
  name = "InvalidSecurityAnswer";
}

export type LoginResult =
  | { kind: "login"; login: EcoledirecteLogin }
  | { kind: "challenge"; challenge: TwoFactorChallenge };

export function parseEcoledirecteSecret(
  value: string
): EcoledirecteSecret | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  if (
    !("username" in parsed) ||
    typeof parsed.username !== "string" ||
    !parsed.username.trim() ||
    !("accessToken" in parsed) ||
    typeof parsed.accessToken !== "string" ||
    !parsed.accessToken ||
    !("accountId" in parsed) ||
    typeof parsed.accountId !== "number" ||
    !Number.isSafeInteger(parsed.accountId) ||
    !("accountKind" in parsed) ||
    !isAccountKind(parsed.accountKind) ||
    !("deviceUUID" in parsed) ||
    typeof parsed.deviceUUID !== "string" ||
    !parsed.deviceUUID
  ) {
    return null;
  }
  return {
    username: parsed.username,
    accessToken: parsed.accessToken,
    accountId: parsed.accountId,
    accountKind: parsed.accountKind,
    deviceUUID: parsed.deviceUUID,
  };
}

/** Télécharge la photo du profil ÉcoleDirecte, si le compte en possède une. */
export async function photoOf(
  photoUrl: string,
  token: string,
  codeOgec: string
): Promise<Blob | undefined> {
  const url = new URL(photoUrl, "https://www.ecoledirecte.com");
  if (!isEcoledirecteUrl(url)) {
    throw new ServiceUnavailable("Adresse de photo ÉcoleDirecte invalide");
  }
  await allowInstance(url.origin, "ecoledirecte");
  url.searchParams.set("_", Date.now().toString());
  const response = await fetch(url, {
    headers: {
      Accept:
        "image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5",
      "Cache-Control": "no-cache",
      Cookie: `OGEC_ED_CAS=${codeOgec}; TOKEN_ED_CAS_0=${token}`,
      Origin: "https://www.ecoledirecte.com",
      Pragma: "no-cache",
      Referer: "https://www.ecoledirecte.com/",
      "User-Agent":
        "BlocksDirecte/1.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 EDMOBILE v8.0.0",
    },
  });
  if (!response.ok) {
    throw new ServiceUnavailable(
      `Photo refusée par ÉcoleDirecte : ${response.status}`
    );
  }
  return await response.blob();
}

/** URL `data:` réduite pour le profil initial ; la photo reste facultative. */
export async function loadPhoto(
  photoUrl: string,
  token: string,
  codeOgec: string
): Promise<string | undefined> {
  try {
    const photo = await photoOf(photoUrl, token, codeOgec);
    return photo ? await resizeImage(photo, 256, { square: true }) : undefined;
  } catch {
    return undefined;
  }
}

function isAccountKind(value: unknown): value is Account["typeCompte"] {
  return (
    value === "E" ||
    value === "1" ||
    value === "2" ||
    value === "A" ||
    value === "P"
  );
}

function selectedAccount(client: Client, accounts: Account[]): Account {
  const index = accounts.findIndex(
    account => String(account.typeCompte) === "E"
  );
  if (index < 0) {
    throw new AuthenticationError(
      "Aucun profil élève n'est associé à ce compte ÉcoleDirecte"
    );
  }
  client.auth.setAccount(index);
  return client.auth.getAccount();
}

function finishLogin(
  client: Client,
  username: string,
  deviceUUID: string,
  accounts: Account[],
  authToken: string
): EcoledirecteLogin {
  const account = selectedAccount(client, accounts);
  return {
    account,
    authToken,
    secret: {
      username,
      accessToken: account.accessToken,
      accountId: account.id,
      accountKind: account.typeCompte,
      deviceUUID,
    },
  };
}

/** Connexion initiale, avec question de sécurité ÉcoleDirecte si elle est demandée. */
export async function loginEcoledirecte(
  username: string,
  password: string,
  deviceUUID = crypto.randomUUID()
): Promise<LoginResult> {
  const client = new Client();
  try {
    const result = await client.auth.loginUsername(
      username.trim(),
      password,
      undefined,
      undefined,
      true,
      deviceUUID
    );
    return {
      kind: "login",
      login: finishLogin(
        client,
        username.trim(),
        deviceUUID,
        result.accounts,
        result.token
      ),
    };
  } catch (error) {
    if (!(error instanceof Require2FA)) {
      throw toEcoledirecteError(error);
    }
    try {
      const question = await client.auth.get2FAQuestion(error.token);
      return {
        kind: "challenge",
        challenge: {
          question: question.question,
          propositions: question.propositions,
          finish: async answer => {
            try {
              const keys = await client.auth.send2FAQuestion(
                answer,
                error.token
              );
              const result = await client.auth.loginUsername(
                username.trim(),
                password,
                keys.cn,
                keys.cv,
                true,
                deviceUUID
              );
              return finishLogin(
                client,
                username.trim(),
                deviceUUID,
                result.accounts,
                result.token
              );
            } catch (failure) {
              throw toEcoledirecteError(failure);
            }
          },
        },
      };
    } catch (failure) {
      throw toEcoledirecteError(failure);
    }
  }
}

/** Traduit les erreurs de la bibliothèque sans remonter de réponse qui pourrait contenir un jeton. */
export function toEcoledirecteError(error: unknown): Error {
  if (
    error instanceof AuthenticationError ||
    error instanceof SecurityChallenge
  ) {
    return error;
  }
  if (error instanceof InvalidCredentials) {
    return new AuthenticationError("ÉcoleDirecte a refusé les identifiants");
  }
  if (error instanceof Invalid2FAKey) {
    return new SecurityChallenge("La vérification ÉcoleDirecte a expiré");
  }
  if (error instanceof Error && error.name === "BadAnswer2FA") {
    return new InvalidSecurityAnswer(
      "La réponse à la question de sécurité est incorrecte"
    );
  }
  if (error instanceof Require2FA) {
    return new SecurityChallenge(
      "ÉcoleDirecte demande une nouvelle vérification"
    );
  }
  if (error instanceof ServiceUnavailable) {
    return error;
  }
  return new ServiceUnavailable("ÉcoleDirecte ne répond pas pour l'instant");
}

/** Client réutilisable pour une session; le jeton renouvelable tourne dans le trousseau. */
export class EcoledirecteSession {
  private account: Account | null = null;
  private authToken = "";
  private refreshedAt = 0;
  private pendingRefresh: Promise<void> | null = null;

  constructor(
    readonly client: Client,
    private secret: EcoledirecteSecret,
    private readonly saveSecret: (secret: string) => Promise<void>
  ) {}

  get selectedAccount(): Account {
    if (!this.account) {
      throw new AuthenticationError(
        "La session ÉcoleDirecte n'est pas ouverte"
      );
    }
    return this.account;
  }

  async open(): Promise<void> {
    await this.ensureFresh();
  }

  async run<T>(request: (client: Client) => Promise<T>): Promise<T> {
    await this.ensureFresh();
    try {
      return await request(this.client);
    } catch (error) {
      throw toEcoledirecteError(error);
    }
  }

  async getProfilePhoto(): Promise<Blob | undefined> {
    return this.run(async () => {
      const account = this.selectedAccount;
      const photo = account.profile.photo;
      return photo
        ? photoOf(photo, this.authToken, account.codeOgec)
        : undefined;
    });
  }

  async requestData<T>(
    path: string,
    params: Record<string, string> = {},
    body: Record<string, unknown> = {}
  ): Promise<T> {
    await this.ensureFresh();
    const url = new URL(path, API_ORIGIN);
    url.searchParams.set("verbe", "get");
    url.searchParams.set("v", API_VERSION);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }
    try {
      const response = await fetch(url, {
        method: "POST",
        body: new URLSearchParams({ data: JSON.stringify(body) }),
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": API_USER_AGENT,
          "X-Token": this.authToken,
        },
        redirect: "manual",
      });
      if (!response.ok) {
        throw new ServiceUnavailable(
          "ÉcoleDirecte n'a pas répondu pour récupérer les documents"
        );
      }
      const payload: unknown = await response.json();
      if (
        typeof payload !== "object" ||
        payload === null ||
        !("code" in payload) ||
        Number(payload.code) !== 200 ||
        !("data" in payload)
      ) {
        throw new ServiceUnavailable(
          "ÉcoleDirecte a refusé la récupération des documents"
        );
      }
      return payload.data as T;
    } catch (error) {
      throw toEcoledirecteError(error);
    }
  }

  async mutateData(
    path: string,
    verb: "post" | "delete",
    body: Record<string, unknown>
  ): Promise<void> {
    await this.ensureFresh();
    const url = new URL(path, API_ORIGIN);
    url.searchParams.set("verbe", verb);
    url.searchParams.set("v", API_VERSION);
    try {
      const response = await fetch(url, {
        method: "POST",
        body: new URLSearchParams({ data: JSON.stringify(body) }),
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": API_USER_AGENT,
          "X-Token": this.authToken,
        },
        redirect: "manual",
      });
      const payload: unknown = await response.json();
      if (
        !response.ok ||
        typeof payload !== "object" ||
        payload === null ||
        !("code" in payload) ||
        Number(payload.code) !== 200
      ) {
        throw new ServiceUnavailable(
          "ÉcoleDirecte a refusé la modification du Cloud"
        );
      }
    } catch (error) {
      throw toEcoledirecteError(error);
    }
  }

  async getFileStream(
    file: EcoledirecteFileDownload
  ): Promise<ReadableStream<Uint8Array> | null> {
    await this.ensureFresh();
    // Le `fichierId` est interpolé BRUT dans la requête, comme le fait le
    // downloader BlocksDirecte (devoirs, qui marche) : `searchParams` encode
    // les `\` du chemin UNC en `%5C`, et le serveur ne retrouve alors pas le
    // fichier. Pas de `v` ici non plus : le téléchargement n'en veut pas
    // (voir v1 ; les documents administratifs marchent sans). On renvoie en
    // plus le contexte de l'entité : `leTypeDeFichier` et
    // `idEntity`/`typeEntity` dans le corps : sans eux, le serveur répond
    // 200 avec la page « Aucun fichier disponible au téléchargement »
    // (Mathr81/ecole-directe-mcp, vérifié sur l'API live). Les autres
    // paramètres sont des jetons simples sans caractère à encoder.
    // L'entité fournie prime sur celle extraite du chemin : elle est connue
    // à la liste, alors que l'identifiant du fichier ne suit pas toujours
    // la forme UNC attendue.
    const entity =
      file.entityId !== undefined && file.entityType !== undefined
        ? { id: file.entityId, type: file.entityType }
        : entityOf(file.id);
    const query = ["verbe=get", `fichierId=${file.id}`];
    if (entity !== null && file.type) {
      query.push(`leTypeDeFichier=${file.type}`);
    }
    if (file.archive) {
      query.push("archive=true", `anneeArchive=${file.archive}`);
    }
    let url = new URL(`/v3/telechargement.awp?${query.join("&")}`, API_ORIGIN);
    let method: "GET" | "POST" = "POST";
    let body: URLSearchParams | undefined = new URLSearchParams({
      data: JSON.stringify(
        entity !== null
          ? { forceDownload: 0, idEntity: entity.id, typeEntity: entity.type }
          : { forceDownload: 0 }
      ),
    });
    let sendToken = true;
    try {
      for (let redirects = 0; redirects <= MAX_FILE_REDIRECTS; redirects++) {
        if (url.origin !== API_ORIGIN) {
          if (!isEcoledirecteUrl(url)) {
            throw new ServiceUnavailable(
              "ÉcoleDirecte a redirigé le téléchargement vers un domaine refusé"
            );
          }
          await allowInstance(url.origin, "ecoledirecte");
        }
        const headers = new Headers({
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": API_USER_AGENT,
        });
        if (sendToken) {
          headers.set("X-Token", this.authToken);
        }
        const response = await fetch(url, {
          method,
          ...(body && { body }),
          headers,
          redirect: "manual",
        });
        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get("location");
          if (!location || redirects === MAX_FILE_REDIRECTS) {
            throw new ServiceUnavailable(
              "ÉcoleDirecte n'a pas terminé la redirection du téléchargement"
            );
          }
          const target = new URL(location, url);
          if (!isEcoledirecteUrl(target)) {
            throw new ServiceUnavailable(
              "ÉcoleDirecte a redirigé le téléchargement vers un domaine refusé"
            );
          }
          if (target.origin !== url.origin) {
            sendToken = false;
          }
          if ([301, 302, 303].includes(response.status)) {
            method = "GET";
            body = undefined;
          }
          url = target;
          continue;
        }
        const contentType = response.headers.get("content-type") ?? "";
        if (
          !response.ok ||
          contentType.includes("application/json") ||
          contentType.includes("text/html")
        ) {
          throw new ServiceUnavailable(
            "ÉcoleDirecte a refusé le téléchargement du document"
          );
        }
        return response.body;
      }
      throw new ServiceUnavailable(
        "ÉcoleDirecte n'a pas terminé la redirection du téléchargement"
      );
    } catch (error) {
      throw toEcoledirecteError(error);
    }
  }

  async uploadCloudFile(file: File, destination: string): Promise<void> {
    return this.run(async () => {
      const url = new URL("/v3/televersement.awp", API_ORIGIN);
      url.searchParams.set("verbe", "post");
      url.searchParams.set("mode", "CLOUD");
      url.searchParams.set("dest", destination);
      url.searchParams.set("v", API_VERSION);
      const body = new FormData();
      body.append("file", file, file.name);
      try {
        const response = await fetch(url, {
          method: "POST",
          body,
          headers: {
            "User-Agent": API_USER_AGENT,
            "X-Token": this.authToken,
          },
          redirect: "manual",
        });
        const payload: unknown = await response.json();
        if (
          !response.ok ||
          typeof payload !== "object" ||
          payload === null ||
          !("code" in payload) ||
          Number(payload.code) !== 200
        ) {
          throw new ServiceUnavailable(
            "ÉcoleDirecte a refusé le téléversement du fichier"
          );
        }
      } catch (error) {
        throw toEcoledirecteError(error);
      }
    });
  }

  private async ensureFresh(): Promise<void> {
    if (Date.now() - this.refreshedAt < 10 * 60_000) {
      return;
    }
    this.pendingRefresh ??= this.refresh().finally(() => {
      this.pendingRefresh = null;
    });
    await this.pendingRefresh;
  }

  private async refresh(): Promise<void> {
    try {
      const result = await this.client.auth.refreshToken(
        this.secret.username,
        this.secret.accountKind,
        this.secret.accessToken,
        undefined,
        undefined,
        this.secret.deviceUUID
      );
      this.authToken = result.token;
      const accountIndex = result.accounts.findIndex(
        account => account.id === this.secret.accountId
      );
      if (accountIndex < 0) {
        throw new AuthenticationError("Profil ÉcoleDirecte introuvable");
      }
      this.client.auth.setAccount(accountIndex);
      this.account = this.client.auth.getAccount();
      this.secret = { ...this.secret, accessToken: this.account.accessToken };
      await this.saveSecret(JSON.stringify(this.secret));
      this.refreshedAt = Date.now();
    } catch (error) {
      if (error instanceof Require2FA) {
        throw new AuthenticationError(
          "Reconnecte-toi à ton compte ÉcoleDirecte"
        );
      }
      throw toEcoledirecteError(error);
    }
  }
}
