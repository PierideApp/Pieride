// Connexion d'un compte PRONOTE (premier lancement, ajout d'un compte, reconnexion), d'après
// les écrans services/pronote de Papillon (GPLv3) : recherche de l'établissement, page de
// connexion dans une fenêtre à part (src-tauri/src/pronote_login.rs), double authentification.
// Le mot de passe reste dans cette fenêtre : Piéride n'en reçoit que l'identifiant et le jeton.
import {
  AccountKind,
  cleanURL,
  DoubleAuthMode,
  finishLoginManually,
  type GeolocatedInstance,
  geolocation,
  instance,
  loginCredentials,
  loginToken,
  type RefreshInformation,
  securityCheckPIN,
  SecurityError,
  securitySave,
  securitySource,
  type SessionHandle,
  type UserResource,
} from "@blockshub/pawnote-lts";
import { invoke } from "@tauri-apps/api/core";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";

import { allowInstance, fetcher, pronoteFetcher } from "@/lib/http";
import { resizeImage } from "@/lib/image";
import { ServiceUnavailable } from "@/services/shared/errors";
import type { Account } from "@/services/shared/models";

import {
  createHandle,
  DEMO_CREDENTIALS,
  DEMO_URL,
  parseSecret,
  type PronoteSecret,
  toServiceError,
} from "./session";

/** Le nom de Piéride dans la liste des appareils connus de PRONOTE (30 caractères au plus). */
const DEVICE_NAME = "Piéride";
/** Le libellé de la fenêtre de connexion, le même que dans pronote_login.rs. */
const LOGIN_WINDOW = "pronote-login";

/** PRONOTE demande un nouveau mot de passe ou de choisir sa double authentification. */
export class LoginBlocked extends Error {
  name = "LoginBlocked";
}

/** Le code PIN de la double authentification est faux. */
export class WrongPin extends Error {
  name = "WrongPin";
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** La première commune d'une réponse de la Géoplateforme (GeoJSON), ou `null`. */
export function parseCity(
  json: unknown
): { name: string; latitude: number; longitude: number } | null {
  if (!isRecord(json) || !Array.isArray(json.features)) {
    return null;
  }
  const feature: unknown = json.features[0];
  if (!isRecord(feature) || !isRecord(feature.properties)) {
    return null;
  }
  const { geometry, properties } = feature;
  const coordinates: unknown =
    isRecord(geometry) && Array.isArray(geometry.coordinates)
      ? geometry.coordinates
      : null;
  if (
    !Array.isArray(coordinates) ||
    typeof coordinates[0] !== "number" ||
    typeof coordinates[1] !== "number" ||
    typeof properties.city !== "string"
  ) {
    return null;
  }
  return {
    name: properties.city,
    longitude: coordinates[0],
    latitude: coordinates[1],
  };
}

export interface School {
  name: string;
  /** L'adresse de l'instance, nettoyée. */
  url: string;
  postalCode: number;
  /** En mètres. */
  distance: number;
}

/**
 * Les établissements PRONOTE autour d'une ville : la commune vient de la Géoplateforme de
 * l'IGN (data.geopf.fr), les établissements d'Index Éducation. `null` : ville introuvable.
 */
export async function findSchools(
  query: string
): Promise<{ city: string; schools: School[] } | null> {
  const url = new URL("https://data.geopf.fr/geocodage/search");
  url.search = new URLSearchParams({
    q: query,
    index: "address",
    type: "municipality",
    limit: "1",
  }).toString();
  const response = await fetch(url);
  if (!response.ok) {
    throw new ServiceUnavailable(`Géoplateforme : ${response.status}`);
  }
  const city = parseCity(await response.json());
  if (!city) {
    return null;
  }
  try {
    const found = await geolocation(city, fetcher);
    return {
      city: city.name,
      schools: found.flatMap(school => toSchool(school) ?? []),
    };
  } catch (error) {
    throw toServiceError(error);
  }
}

/**
 * Un établissement de la recherche, ou `null` si son adresse est illisible. Index Éducation
 * renvoie parfois des espaces dans l'adresse (« https://0000000a .index-education.net/… ») :
 * une adresse n'en a jamais, ils sont retirés.
 */
export function toSchool(found: GeolocatedInstance): School | null {
  try {
    return {
      name: found.name,
      url: cleanURL(found.url.replace(/\s+/g, "")),
      postalCode: found.postalCode,
      distance: found.distance,
    };
  } catch {
    return null;
  }
}

export interface InstanceInfo {
  url: string;
  name: string;
  /** L'année de la version de PRONOTE (2025…). */
  version?: number;
  /** Le domaine de l'ENT, si la connexion passe par lui. */
  ent?: string;
}

/**
 * Lit l'instance d'une adresse collée : nettoyée (Piéride retire la fin de l'adresse), puis
 * ouverte au réseau. Rejetée avec un code de `allowInstance`, ou une erreur des services.
 */
export async function findInstance(input: string): Promise<InstanceInfo> {
  const text = input.trim();
  const url = cleanURL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
  await allowInstance(url, "pronote");
  try {
    const found = await instance(url, pronoteFetcher);
    return {
      url,
      name: found.name,
      version: found.version[0],
      ent: found.casURL && new URL(found.casURL).hostname,
    };
  } catch (error) {
    throw toServiceError(error);
  }
}

export interface EntCredentials {
  login: string;
  token: string;
}

/**
 * Ouvre la fenêtre de connexion et attend : l'identifiant et le jeton, ou `null` si elle est
 * fermée avant. En cas de refus, la promesse est rejetée avec un code : ceux de
 * `allowInstance`, `invalid_device`, `invalid_title`, `login_open` (déjà ouverte, elle passe
 * au premier plan) ou `login_window`.
 */
export const openEntLogin = (url: string, deviceUuid: string, title: string) =>
  invoke<EntCredentials | null>("pronote_login", { url, deviceUuid, title });

/** Ferme la fenêtre de connexion si elle est ouverte : `openEntLogin` rend alors `null`. */
export async function closeEntLogin(): Promise<void> {
  await (await WebviewWindow.getByLabel(LOGIN_WINDOW))?.close();
}

/**
 * Prénom et nom depuis le nom PRONOTE (« MARTIN Camille ») : le nom est en capitales. D'après
 * utils/pronote/name.ts de Papillon (GPLv3), avec en plus les noms en D', L' ou O'.
 */
export function splitName(name: string): {
  firstName: string;
  lastName: string;
} {
  const lastName =
    /(?:[A-ZÀ-ÖØ-Þ]['’])?[A-ZÀ-ÖØ-Þ]{2,}(?:[\s'’-]+[A-ZÀ-ÖØ-Þ]{2,})*/.exec(
      name
    )?.[0];
  if (!lastName) {
    return { firstName: name.trim(), lastName: "" };
  }
  return { firstName: name.replace(lastName, "").trim(), lastName };
}

export interface PronoteLogin {
  secret: PronoteSecret;
  profile: Omit<Account, "id" | "avatar">;
  /** L'élève côté PRONOTE, pour sa photo (`loadPhoto`) tant que la session est ouverte. */
  resource?: UserResource;
}

function loginOf(
  session: SessionHandle,
  refresh: RefreshInformation,
  deviceUUID: string
): PronoteLogin {
  const resource = session.user.resources.at(0);
  return {
    secret: {
      url: refresh.url,
      username: refresh.username,
      token: refresh.token,
      kind: refresh.kind,
      deviceUUID,
      navigatorIdentifier: refresh.navigatorIdentifier,
    },
    profile: {
      ...splitName(session.user.name),
      schoolName: resource?.establishmentName,
      className: resource?.className,
    },
    resource,
  };
}

/**
 * Vrai si ce secret du trousseau est celui du même élève que `login` : un même compte
 * ajouté deux fois ferait deux comptes dans Piéride. L'adresse se compare à part.
 */
export const isSameStudent = (login: PronoteLogin) => (secret: string) =>
  parseSecret(secret)?.username.toLowerCase() ===
  login.secret.username.toLowerCase();

/** Connexion au compte de démonstration : identifiants publics, pas de fenêtre. */
export async function loginDemo(): Promise<{
  kind: "done";
  login: PronoteLogin;
}> {
  await allowInstance(DEMO_URL, "pronote");
  const session = createHandle();

  const refresh = await loginCredentials(session, {
    url: DEMO_URL,
    kind: AccountKind.STUDENT,
    ...DEMO_CREDENTIALS,
    deviceUUID: "0",
  }).catch(error => {
    throw toServiceError(error);
  });

  return { kind: "done", login: loginOf(session, refresh, "0") };
}

/**
 * Première connexion à PRONOTE, une fois l'adresse ouverte au réseau (rejetée sinon avec un
 * code de `allowInstance`). Si PRONOTE veut seulement connaître l'appareil, Piéride se
 * déclare tout seul (comme Papillon) ; s'il demande le code PIN, `finish` termine avec lui.
 */
async function authenticate(
  url: string,
  deviceUUID: string,
  attempt: (session: SessionHandle) => Promise<RefreshInformation>
): Promise<
  | { kind: "done"; login: PronoteLogin }
  | { kind: "pin"; finish: (pin: string) => Promise<PronoteLogin> }
> {
  await allowInstance(url, "pronote");
  const session = createHandle();
  let challenge: SecurityError;
  try {
    const refresh = await attempt(session);
    return { kind: "done", login: loginOf(session, refresh, deviceUUID) };
  } catch (error) {
    if (!(error instanceof SecurityError)) {
      throw toServiceError(error);
    }
    challenge = error;
  }
  const { handle } = challenge;
  if (handle.shouldCustomPassword || handle.shouldCustomDoubleAuth) {
    console.error(
      "PRONOTE : Abandon connexion, l'utilisateur doit changer son mot de passe ou sa méthode de double authentification."
    );
    throw new LoginBlocked("À faire d'abord sur le site de PRONOTE");
  }
  const finish = async (pin?: string) => {
    try {
      if (pin !== undefined && !(await securityCheckPIN(session, pin))) {
        throw new WrongPin("Code PIN refusé");
      }
      await securitySource(session, DEVICE_NAME);
      await securitySave(
        session,
        handle,
        pin === undefined
          ? {
              mode: DoubleAuthMode.MGDA_NotificationSeulement,
              deviceName: DEVICE_NAME,
            }
          : { pin, deviceName: DEVICE_NAME }
      );
      const { authentication, identity, initialUsername } = handle.context;
      const refresh = await finishLoginManually(
        session,
        authentication,
        identity,
        initialUsername
      );
      return loginOf(session, refresh, deviceUUID);
    } catch (error) {
      throw toServiceError(error);
    }
  };
  return handle.shouldEnterPIN
    ? { kind: "pin", finish }
    : { kind: "done", login: await finish() };
}

/** Première connexion avec l'identifiant et le jeton renvoyés par la fenêtre ENT. */
export function loginWithEnt(
  url: string,
  credentials: EntCredentials,
  deviceUUID: string
) {
  return authenticate(url, deviceUUID, session =>
    loginToken(session, {
      url,
      kind: AccountKind.STUDENT,
      username: credentials.login,
      token: credentials.token,
      deviceUUID,
    })
  );
}

/** Première connexion directe avec identifiant et mot de passe, sans passer par l'ENT. */
export function loginWithCredentials(
  url: string,
  username: string,
  password: string,
  deviceUUID: string
) {
  return authenticate(url, deviceUUID, session =>
    loginCredentials(session, {
      url,
      kind: AccountKind.STUDENT,
      username,
      password,
      deviceUUID,
    })
  );
}

/**
 * La photo de l'élève, ou rien s'il n'en a pas. Depuis PRONOTE 2026, elle arrive en base64 dans
 * la réponse (notre patch de pawnote) et son adresse `FichiersExternes` peut être en 404.
 * Pas de type : `resizeImage` reconnaît le format dans les octets et refuse ce qui n'est pas une image.
 */
export async function photoOf(
  resource: Pick<UserResource, "profilePicture" | "profilePictureBase64">
): Promise<Blob | undefined> {
  if (resource.profilePictureBase64) {
    // Avec ou sans en-tête `data:` ; `atob` ignore les retours à la ligne.
    const base64 = resource.profilePictureBase64.replace(/^data:[^,]*,/, "");
    return new Blob([
      Uint8Array.from(atob(base64), char => char.charCodeAt(0)),
    ]);
  }
  if (!resource.profilePicture) {
    return undefined;
  }
  const response = await fetch(resource.profilePicture.url);
  if (!response.ok) {
    throw new ServiceUnavailable(
      `Photo refusée par PRONOTE : ${response.status}`
    );
  }
  return await response.blob();
}

/** La photo en URL `data:` (lib/image.ts), ou rien si elle ne se charge pas : elle est facultative. */
export async function loadPhoto(
  resource: UserResource
): Promise<string | undefined> {
  try {
    const photo = await photoOf(resource);
    return photo ? await resizeImage(photo, 256, { square: true }) : undefined;
  } catch {
    return undefined;
  }
}
