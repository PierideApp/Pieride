// Les requêtes des services dans la console de la WebView, seulement sous `pnpm tauri dev` : les
// appels sont gardés par `import.meta.env.DEV`, que Vite remplace par `false` dans la version
// publiée (code retiré), et `isTauri()` écarte `pnpm dev` seul dans un navigateur et les tests.
import { isTauri } from "@tauri-apps/api/core";

import { SERVICE_TRACES } from "@/services/shared/devlog";
import type { ServiceKind } from "@/services/shared/models";
import type { SchoolServicePlugin } from "@/services/shared/plugin";

const SENSITIVE =
  /pass(?!age|ed)|mdp|pwd|token|jeton|secret(?!ariat)|cookie|(?:^|[^s])session|credential|auth(?!or)|bearer|\botp\b|pin(?:_?code)?\b|ticket|(?:api|private)_?key|[cx]srf|\bnonce|verifier|identifiant|login|username|securis/i;
const URL_SECRET = /(?:^|;)(?:code|state|s|sig|signature|x-amz-.*)$/i;
const LOGIN =
  /log[io]n|sign-?in|connexion|auth(?!or)|identif|token|session|password|motdepasse|2fa|\botp\b|\/pin\b/i;

const PASSWORD = /["<&][\w:-]*(?:pass(?!age)|mdp|pwd)\w*(?:"\s*:|[\s>=])/i;
const PATH_ID = /\/(?:\d+|(?=[\w-]*\d)[\w-]{20,})(?=\/|\.[a-z]|$)/gi;
const READABLE = /^text\/|\b(?:json|xml|xhtml|javascript|form-urlencoded)\b/i;

const SAFE_HEADERS = new Set([
  "accept",
  "accept-language",
  "cache-control",
  "content-encoding",
  "content-length",
  "content-type",
  "date",
  "retry-after",
  "server",
  "user-agent",
]);

const origins = new Map<string, ServiceKind>();

export function devOrigin(url: string, kind: ServiceKind): void {
  const { origin } = new URL(url);
  if (!SERVICE_TRACES[kind]?.hidePath || !origins.has(origin)) {
    origins.set(origin, kind);
  }
}

const isTraced = (kind: string): kind is ServiceKind => kind in SERVICE_TRACES;

const serviceOf = (url: URL): ServiceKind | undefined =>
  origins.get(url.origin) ??
  Object.keys(SERVICE_TRACES)
    .filter(isTraced)
    .find(kind =>
      SERVICE_TRACES[kind]?.hosts?.some(
        host => url.hostname === host || url.hostname.endsWith(`.${host}`)
      )
    );

const isCalendar = (url: URL) => /\.ics$|\/ical\//i.test(url.pathname);

const isSecretParam = (key: string) =>
  SENSITIVE.test(key) || URL_SECRET.test(key);

function maskUrl(text: string): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "***";
  }
  if (isCalendar(url)) {
    return `${url.protocol}//${url.host}/***`;
  }
  const secrets = [...new Set(url.searchParams.keys())].filter(isSecretParam);
  if (!secrets.length && !url.username && !url.password && !url.hash) {
    return text;
  }
  secrets.forEach(key => url.searchParams.set(key, "***"));
  url.username = "";
  url.password = "";
  url.hash = "";
  return url.href;
}

const maskText = (text: string) =>
  text
    .replace(/\b(?:https?|webcal):\/\/[^\s"'<>\\]+/gi, maskUrl)
    .replace(/\beyJ[\w-]+\.[\w-]+(?:\.[\w-]+)*/g, "***");

const maskPairs = (text: string) =>
  text.replace(
    new RegExp(
      `((?:${SENSITIVE.source})[\\w:-]*["']?\\s*[=:]\\s*)("[^"]*"|'[^']*'|[^\\s"'<>;,&]+)`,
      "gi"
    ),
    "$1***"
  );

const maskTags = (text: string) =>
  text.replace(
    /(<|&lt;)([\w:-]+)([^>]*?)(>|&gt;)(?:<!\[CDATA\[.*?\]\]>|(?:(?!&lt;)[^<])+)/gs,
    (tag, open: string, name: string, attributes: string, close: string) =>
      SENSITIVE.test(name) ? `${open}${name}${attributes}${close}***` : tag
  );

const maskHiddenInputs = (text: string) =>
  text.replace(/<input\b[^>]*\btype=["']?hidden\b[^>]*>/gi, input =>
    input.replace(/(\bvalue=)(?:"[^"]+"|'[^']+')/i, '$1"***"')
  );

const maskDocument = (text: string) =>
  maskPairs(maskHiddenInputs(maskTags(maskText(text)))).replace(
    /[A-Za-z0-9+/_=-]{20,}/g,
    "***"
  );

type Decode = (text: string) => string;

function clean(
  value: unknown,
  decode: Decode = text => text,
  secret = false,
  seen = new WeakMap<object, unknown>()
): unknown {
  if (typeof value === "string") {
    if (secret && value) {
      return "***";
    }
    const inner = parse(decode(value));
    return typeof inner === "string"
      ? maskText(inner)
      : JSON.stringify(clean(inner, decode, false, seen));
  }
  if (typeof value === "number") {
    return secret ? "***" : value;
  }
  if (
    typeof value !== "object" ||
    value === null ||
    value instanceof Date ||
    ArrayBuffer.isView(value)
  ) {
    return value;
  }
  if (seen.has(value)) {
    return seen.get(value);
  }
  if (Array.isArray(value) || value instanceof Map || value instanceof Set) {
    const list: unknown[] = [];
    seen.set(value, list);
    for (const item of value) {
      list.push(clean(item, decode, secret, seen));
    }
    return list;
  }
  const copy: Record<string, unknown> = {};
  seen.set(value, copy);
  for (const [key, item] of Object.entries(value)) {
    copy[key] = clean(item, decode, secret || SENSITIVE.test(key), seen);
  }
  return copy;
}

function parse(text: string): unknown {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return text;
  }
  return typeof value === "object" && value !== null ? value : text;
}

function show(body: unknown, decode?: Decode): unknown {
  if (typeof body !== "string") {
    return clean(body, decode);
  }
  return body.startsWith("BEGIN:VCALENDAR")
    ? maskText(body)
    : maskDocument(body);
}

const summary = (type: string, size: number) => ({
  fichier: type || "binaire",
  ...(size > 0 && { ko: Math.ceil(size / 1024) }),
});

const fields = (form: URLSearchParams | FormData) =>
  Object.fromEntries(
    [...new Set(form.keys())].map(key => {
      const values = form
        .getAll(key)
        .map(value =>
          typeof value === "string"
            ? parse(value)
            : summary(value.type, value.size)
        );
      return [key, values.length > 1 ? values : values[0]];
    })
  );

function sentBody(body: BodyInit | null | undefined, type: string): unknown {
  if (!body) {
    return undefined;
  }
  if (body instanceof URLSearchParams || body instanceof FormData) {
    return fields(body);
  }
  if (typeof body !== "string") {
    return summary(type, body instanceof Blob ? body.size : 0);
  }
  return type.includes("form-urlencoded")
    ? fields(new URLSearchParams(body))
    : parse(body);
}

interface DevResponse {
  status: number;
  headers: Headers;
  text(): Promise<string>;
}

async function receivedBody({ headers, text }: DevResponse): Promise<unknown> {
  const type = headers.get("content-type") ?? "";
  if (type && !READABLE.test(type)) {
    return summary(type, Number(headers.get("content-length")));
  }
  return parse(await text()) || undefined;
}

const shownHeaders = (headers?: HeadersInit) =>
  Object.fromEntries(
    [...new Headers(headers)].map(([name, value]) => [
      name,
      SAFE_HEADERS.has(name)
        ? value
        : name === "location"
          ? maskUrl(value)
          : "***",
    ])
  );

interface DevRequest {
  url: URL;
  method: string;
  headers?: HeadersInit;
  body?: BodyInit | null;
  response?: DevResponse;
  failure?: string;
  duration: number;
}

/** La dernière requête PRONOTE vue par le fetcher : son état et sa durée vont à son échange. */
let last: { name: string; outcome: string } | null = null;

async function printRequest(request: DevRequest): Promise<void> {
  const { url, method, headers, body, response, failure } = request;
  const kind = serviceOf(url);
  const trace = kind && SERVICE_TRACES[kind];
  const hidePath = trace?.hidePath || isCalendar(url);
  const path = hidePath ? "/***" : url.pathname.replace(PATH_ID, "/:id");
  const sent = sentBody(body, new Headers(headers).get("content-type") ?? "");
  const name =
    trace?.name?.({ path, url, sent }) ?? `${method} ${url.host}${path}`;
  let outcome = `${response?.status ?? "échec"} · ${Math.round(request.duration)} ms`;
  if (failure) {
    outcome += ` · ${failure}`;
  }
  if (trace?.deferred?.(url)) {
    if (response) {
      last = { name, outcome };
    } else {
      console.log(`[${kind}] ${name} · ${outcome}`);
    }
    return;
  }

  let received: unknown;
  if (response) {
    try {
      received = await receivedBody(response);
    } catch {
      outcome += " · réponse interrompue";
    }
    const refusal = trace?.failure?.(received);
    if (refusal || response.status >= 400) {
      outcome += ` · refusé${refusal ? ` (${refusal})` : ""}`;
    }
  }
  const label = `[${kind ?? "http"}] ${name} · ${outcome}`;
  if (
    LOGIN.test(url.pathname) ||
    trace?.hidden?.test(url.pathname) ||
    PASSWORD.test(JSON.stringify(sent) ?? "")
  ) {
    console.log(`${label} (contenu masqué : connexion)`);
    return;
  }
  console.groupCollapsed(label);
  if (url.search) {
    console.log(
      "paramètres",
      Object.fromEntries(
        [...url.searchParams].map(([key, value]) => [
          key,
          hidePath || isSecretParam(key) ? "***" : maskText(value),
        ])
      )
    );
  }
  console.log("en-têtes", {
    envoyés: shownHeaders(headers),
    reçus: shownHeaders(response?.headers),
  });
  if (sent !== undefined) {
    console.log("envoyé", show(sent, trace?.decode));
  }
  if (received !== undefined) {
    console.log("reçu", show(received, trace?.decode));
  }
  console.groupEnd();
}

export async function devRequest(request: DevRequest): Promise<void> {
  if (!isTauri()) {
    return;
  }
  try {
    await printRequest(request);
  } catch (error) {
    console.error("[devlog]", error);
  }
}

/** Un échange avec PRONOTE, en clair : ce qui est parti, puis la réponse ou l'erreur de lecture. */
export function devExchange(exchange: {
  name: string;
  request: unknown;
  response?: unknown;
  error?: unknown;
}): void {
  if (!isTauri()) {
    return;
  }
  const { name, request, response, error } = exchange;
  const outcome = last?.name === name ? ` · ${last.outcome}` : "";
  last = null;
  const label = `[pronote] ${name}${outcome}${error === undefined ? "" : " · réponse refusée"}`;
  if (SERVICE_TRACES.pronote?.hidden?.test(name)) {
    console.log(`${label} (contenu masqué : connexion)`);
    return;
  }
  console.groupCollapsed(label);
  console.log("envoyé", clean(request));
  if (error === undefined) {
    console.log("reçu", clean(response));
  } else {
    console.log("erreur", error);
  }
  console.groupEnd();
}

export function devResult(
  service: ServiceKind,
  label: string,
  result: unknown
): void {
  if (isTauri() && result !== undefined) {
    console.log(`[${service}] ↳ ${label}`, clean(result));
  }
}

function devError(service: ServiceKind, label: string, error: unknown): void {
  console.log(
    `[${service}] ↳ ${label} · erreur`,
    error instanceof Error
      ? {
          name: error.name,
          message: maskDocument(error.message),
          stack: (error.stack ?? "").replace(error.message, "").trim(),
        }
      : maskDocument(String(error))
  );
}

function proxy<T extends object>(
  target: T,
  wrap: (value: unknown, key: string) => unknown
): T {
  return new Proxy(target, {
    get: (_, key) => {
      const value: unknown = Reflect.get(target, key);
      return wrap(
        typeof value === "function" ? value.bind(target) : value,
        String(key)
      );
    },
  });
}

export function devPlugin(plugin: SchoolServicePlugin): SchoolServicePlugin {
  if (!isTauri()) {
    return plugin;
  }
  const { kind } = plugin;
  const traced =
    (method: (...args: unknown[]) => unknown, label: string) =>
    async (...args: unknown[]) => {
      try {
        const result = await method(...args);
        devResult(kind, label, result);
        return result;
      } catch (error) {
        devError(kind, label, error);
        throw error;
      }
    };
  const capabilities = proxy(plugin.capabilities, (methods, capability) =>
    typeof methods === "object" && methods !== null
      ? proxy(methods, (method, name) =>
          typeof method === "function"
            ? traced((...args) => method(...args), `${capability}.${name}`)
            : method
        )
      : methods
  );
  return proxy(plugin, (value, key) =>
    key === "capabilities" ? capabilities : value
  );
}
