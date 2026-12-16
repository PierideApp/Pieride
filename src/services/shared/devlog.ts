import type { ServiceKind } from "./models";

export interface ServiceTrace {
  hosts?: readonly string[];
  name?(request: { path: string; url: URL; sent: unknown }): string;
  hidden?: RegExp;
  hidePath?: boolean;
  deferred?(url: URL): boolean;
  failure?(received: unknown): string | undefined;
  decode?(text: string): string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function pronoteFunction(sent: unknown): string {
  if (!isRecord(sent)) {
    return "?";
  }
  const { nom, id } = sent;
  return typeof nom === "string" ? nom : typeof id === "string" ? id : "?";
}

const excerpt = (text: string) =>
  text.length > 40 ? `${text.slice(0, 40)}…` : text;

function decodeBase64(text: string): string {
  if (
    text.length < 8 ||
    text.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(text)
  ) {
    return text;
  }
  try {
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.from(atob(text), character => character.charCodeAt(0))
    );
    return /[^\P{Cc}\n\r\t]/u.test(decoded)
      ? text
      : `${excerpt(text)} → ${decoded}`;
  } catch {
    return text;
  }
}

export const SERVICE_TRACES: Partial<Record<ServiceKind, ServiceTrace>> = {
  pronote: {
    hosts: ["index-education.net"],
    name: ({ path, sent }) =>
      path.includes("/appelfonction/") ? pronoteFunction(sent) : path,
    hidden:
      /\.html$|^(?:FonctionParametres|Identification|Authentification|SecurisationCompteDoubleAuth|SaisieURLPartenaire)$/,
    deferred: url => url.pathname.includes("/appelfonction/"),
  },
  ecoledirecte: {
    hosts: ["ecoledirecte.com"],
    name: ({ path, url }) =>
      `${url.searchParams.get("verbe") ?? ""} ${path.replace(/^\/v3\/|\.awp$/g, "")}`.trim(),
    hidden: /login|doubleauth/,
    failure: received =>
      isRecord(received) && "code" in received && Number(received.code) !== 200
        ? `code ${String(received.code)}`
        : undefined,
    decode: decodeBase64,
  },
  ical: { hidePath: true },
};
