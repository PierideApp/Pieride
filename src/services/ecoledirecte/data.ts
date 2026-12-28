import {
  type Client,
  SchoolLifeAttendanceItemType,
  TimetableCourseType,
} from "@blockshub/blocksdirecte";

import { bytesToBase64 } from "@/lib/buffer";
import { addDays, startOfDay } from "@/lib/week";

import { ServiceUnavailable } from "../shared/errors";
import type {
  Attachment,
  Attendance,
  Course,
  CourseContent,
  Grade,
  Homework,
  Period,
  PeriodGrades,
  SubjectAverage,
} from "../shared/models";
import type { CapabilityMethods } from "../shared/plugin";
import { EcoledirecteSession } from "./session";

type HomeworkDay = Awaited<
  ReturnType<Client["homework"]["getHomeworksForDate"]>
>;
type HomeworkSubject = HomeworkDay["matieres"][number];
type HomeworkItem = NonNullable<HomeworkSubject["aFaire"]>;
type CloudFile = HomeworkItem["documents"][number];
type Lesson = NonNullable<HomeworkSubject["contenuDeSeance"]>;

type MarkScalar = string | number | null;

interface MarkSubjectPayload {
  discipline?: string | null;
  codeMatiere?: string | null;
  coef?: MarkScalar;
  moyenne?: MarkScalar;
  moyenneClasse?: MarkScalar;
  moyenneMin?: MarkScalar;
  moyenneMax?: MarkScalar;
}

interface MarkReportPayload {
  moyenneGenerale?: MarkScalar;
  moyenneClasse?: MarkScalar;
  disciplines?: MarkSubjectPayload[] | null;
}

interface MarkPeriodPayload {
  idPeriode?: string | null;
  codePeriode?: string | null;
  periode?: string | null;
  dateDebut: string;
  dateFin: string;
  ensembleMatieres?: MarkReportPayload | null;
}

interface MarkPayload {
  id: string | number;
  date: string;
  codePeriode?: string | null;
  devoir?: string | null;
  commentaire?: string | null;
  libelleMatiere?: string | null;
  codeMatiere?: string | null;
  valeur?: MarkScalar;
  moyenneClasse?: MarkScalar;
  minClasse?: MarkScalar;
  maxClasse?: MarkScalar;
  noteSur?: MarkScalar;
  coef?: MarkScalar;
  nonSignificatif?: boolean;
}

interface MarksPayload {
  periodes: MarkPeriodPayload[];
  notes: MarkPayload[];
}

const MONTHS: Readonly<Record<string, number>> = {
  janvier: 0,
  fevrier: 1,
  mars: 2,
  avril: 3,
  mai: 4,
  juin: 5,
  juillet: 6,
  aout: 7,
  septembre: 8,
  octobre: 9,
  novembre: 10,
  decembre: 11,
};

const MAX_NEWS_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;

function inlineImageMime(bytes: Uint8Array): string | null {
  const ascii = (start: number, end: number) =>
    String.fromCharCode(...bytes.subarray(start, end));
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    ascii(1, 4) === "PNG" &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return "image/jpeg";
  }
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(ascii(0, 6))) {
    return "image/gif";
  }
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") {
    return "image/webp";
  }
  if (bytes.length >= 12 && ascii(4, 12).startsWith("ftypavif")) {
    return "image/avif";
  }
  return null;
}

async function imageStreamToDataUrl(
  stream: ReadableStream<Uint8Array> | null
): Promise<string | null> {
  if (!stream) {
    return null;
  }
  const bytes = await streamToBytes(stream, MAX_NEWS_IMAGE_BYTES);
  if (!bytes) {
    return null;
  }
  const mime = inlineImageMime(bytes);
  return mime ? `data:${mime};base64,${bytesToBase64(bytes)}` : null;
}

async function streamToBytes(
  stream: ReadableStream<Uint8Array> | null,
  limit: number
): Promise<Uint8Array | null> {
  if (!stream) {
    return null;
  }
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw new ServiceUnavailable(
          "Pièce jointe ÉcoleDirecte trop volumineuse"
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function toAttachment(file: CloudFile): Attachment {
  const query = new URLSearchParams({
    verbe: "get",
    fichierId: String(file.id),
    leTypeDeFichier: file.type,
  });
  return {
    kind: "file",
    name: file.libelle || "Document",
    url: `https://api.ecoledirecte.com/v3/telechargement.awp?${query}`,
    ref: JSON.stringify({ id: file.id, type: file.type }),
  };
}

function toManualLinks(links: HomeworkItem["liensManuel"]): Attachment[] {
  return links.map(link => ({
    kind: "link",
    name: link.libelle,
    url: link.url,
  }));
}

function lessonContent(lesson: Lesson): CourseContent {
  return {
    description: lesson.contenu,
    attachments: [
      ...(lesson.documents ?? []).map(toAttachment),
      ...toManualLinks(lesson.liensManuel ?? []),
    ],
  };
}

/** Télécharge le fichier avec le client authentifié d'ÉcoleDirecte. */
export function downloadEcoledirecteAttachment(
  session: EcoledirecteSession,
  attachment: Attachment
): Promise<Uint8Array> {
  let ref: unknown;
  try {
    ref = JSON.parse(attachment.ref ?? "");
  } catch {
    throw new ServiceUnavailable("Pièce jointe ÉcoleDirecte invalide");
  }
  if (
    isRecord(ref) &&
    (ref.source === "cloud" || ref.source === "document") &&
    typeof ref.id === "string" &&
    ref.id.length > 0 &&
    (ref.type === undefined || typeof ref.type === "string") &&
    ((ref.entityId === undefined && ref.entityType === undefined) ||
      (typeof ref.entityId === "number" &&
        Number.isSafeInteger(ref.entityId) &&
        ref.entityId >= 1 &&
        (ref.entityType === "E" || ref.entityType === "W")))
  ) {
    return session.run(async () => {
      const stream = await session.getFileStream({
        id: ref.id as string,
        ...(typeof ref.type === "string" && { type: ref.type }),
        ...(typeof ref.entityId === "number" && {
          entityId: ref.entityId,
          entityType: ref.entityType as "E" | "W",
        }),
      });
      const bytes = await streamToBytes(stream, MAX_ATTACHMENT_BYTES);
      if (!bytes) {
        throw new ServiceUnavailable("Document ÉcoleDirecte introuvable");
      }
      return bytes;
    });
  }
  const fileId = isRecord(ref) ? Number(ref.id) : NaN;
  const fileType = isRecord(ref) ? ref.type : undefined;
  if (
    attachment.kind !== "file" ||
    !Number.isSafeInteger(fileId) ||
    fileId < 1 ||
    typeof fileType !== "string" ||
    !/^[\w-]+$/.test(fileType)
  ) {
    throw new ServiceUnavailable("Pièce jointe ÉcoleDirecte invalide");
  }
  return session.run(async client => {
    const stream = await client.downloader.getStream(fileId, fileType);
    const bytes = await streamToBytes(stream, MAX_ATTACHMENT_BYTES);
    if (!bytes) {
      throw new ServiceUnavailable("Pièce jointe ÉcoleDirecte introuvable");
    }
    return bytes;
  });
}

async function inlineProtectedNewsImages(
  session: EcoledirecteSession,
  value: string
): Promise<string> {
  let html: string;
  try {
    const bytes = Uint8Array.from(atob(value.replace(/\s/g, "")), character =>
      character.charCodeAt(0)
    );
    html = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    html = value;
  }
  if (!/<img\b/i.test(html)) {
    return html;
  }
  const images = [...html.matchAll(/<img\b[^>]*>/gi)];
  const replacements = await Promise.all(
    images.map(async ([tag]) => {
      const sourceAttribute = tag.match(
        /\s+src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i
      );
      if (!sourceAttribute) {
        return tag;
      }
      try {
        const source = (
          sourceAttribute[1] ??
          sourceAttribute[2] ??
          sourceAttribute[3] ??
          ""
        )
          .replace(/&amp;|&#0*38;|&#x0*26;/gi, "&")
          .replace(/&quot;|&#0*34;|&#x0*22;/gi, '"')
          .replace(/&apos;|&#0*39;|&#x0*27;/gi, "'");
        const url = new URL(source, "https://api.ecoledirecte.com/");
        if (
          url.protocol !== "https:" ||
          !(
            url.hostname === "ecoledirecte.com" ||
            url.hostname.endsWith(".ecoledirecte.com")
          )
        ) {
          return tag;
        }
        const rawFileId = url.searchParams.get("fichierId");
        const fileType = url.searchParams.get("leTypeDeFichier");
        if (!rawFileId || !/^\d+$/.test(rawFileId) || !fileType?.trim()) {
          return tag;
        }
        const fileId = Number(rawFileId);
        if (!Number.isSafeInteger(fileId)) {
          return tag;
        }
        const dataUrl = await session.run(async client =>
          imageStreamToDataUrl(
            await client.downloader.getStream(fileId, fileType)
          )
        );
        return dataUrl
          ? tag.replace(sourceAttribute[0], ` src="${dataUrl}"`)
          : tag;
      } catch {
        // Une image indisponible ne doit pas faire échouer la synchro des actualités.
        return tag;
      }
    })
  );
  let offset = 0;
  let result = "";
  for (const [index, image] of images.entries()) {
    const start = image.index ?? offset;
    result += html.slice(offset, start) + replacements[index];
    offset = start + image[0].length;
  }
  return result + html.slice(offset);
}

function decodeEcoledirecteText(value: string): string {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  if (
    normalized.length < 8 ||
    normalized.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)
  ) {
    return value;
  }
  try {
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.from(atob(normalized), character => character.charCodeAt(0))
    );
    const hasControl = [...decoded].some(character => {
      const code = character.codePointAt(0)!;
      return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
    });
    return hasControl ? value : decoded;
  } catch {
    return value;
  }
}

function readableText(value?: string | null): string | undefined {
  return value ? decodeEcoledirecteText(value) : undefined;
}

function parseNumber(value?: string | number | null): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value !== "string" || !value.trim()) {
    return undefined;
  }
  const parsed = Number.parseFloat(
    decodeEcoledirecteText(value.trim()).replace(/\s/g, "").replace(",", ".")
  );
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseDate(value?: string): Date | undefined {
  if (!value) {
    return undefined;
  }
  const input = value.trim();
  const french = input.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/
  );
  if (french) {
    const [, day, month, year, hour = "0", minute = "0", second = "0"] = french;
    const date = new Date(
      +year!,
      +month! - 1,
      +day!,
      +hour!,
      +minute!,
      +second!
    );
    return Number.isNaN(date.getTime()) ? undefined : date;
  }
  const normalized = /^\d{4}-\d{2}-\d{2}\s/.test(input)
    ? input.replace(" ", "T")
    : input;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function dateKey(date: Date): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

function toPeriod(period: MarkPeriodPayload): Period | null {
  const start = parseDate(period.dateDebut);
  const end = parseDate(period.dateFin);
  const id = period.codePeriode || period.idPeriode;
  if (!id || !start || !end) {
    return null;
  }
  return { id, name: period.periode || id, start, end };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOptionalString(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || typeof value === "string";
}

function isOptionalMarkScalar(value: unknown): value is MarkScalar | undefined {
  return (
    value === undefined ||
    value === null ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function isArrayOf<T>(
  value: unknown,
  isItem: (item: unknown) => item is T
): value is T[] {
  return Array.isArray(value) && value.every(isItem);
}

function isMarkSubject(value: unknown): value is MarkSubjectPayload {
  return (
    isRecord(value) &&
    isOptionalString(value.discipline) &&
    isOptionalString(value.codeMatiere) &&
    isOptionalMarkScalar(value.coef) &&
    isOptionalMarkScalar(value.moyenne) &&
    isOptionalMarkScalar(value.moyenneClasse) &&
    isOptionalMarkScalar(value.moyenneMin) &&
    isOptionalMarkScalar(value.moyenneMax)
  );
}

function isMarkReport(value: unknown): value is MarkReportPayload {
  if (!isRecord(value)) {
    return false;
  }
  const disciplines = value.disciplines;
  return (
    isOptionalMarkScalar(value.moyenneGenerale) &&
    isOptionalMarkScalar(value.moyenneClasse) &&
    (disciplines === undefined ||
      disciplines === null ||
      isArrayOf(disciplines, isMarkSubject))
  );
}

function isMarkPeriod(value: unknown): value is MarkPeriodPayload {
  if (!isRecord(value)) {
    return false;
  }
  const report = value.ensembleMatieres;
  return (
    isOptionalString(value.idPeriode) &&
    isOptionalString(value.codePeriode) &&
    isOptionalString(value.periode) &&
    typeof value.dateDebut === "string" &&
    typeof value.dateFin === "string" &&
    (report === undefined || report === null || isMarkReport(report))
  );
}

function isMark(value: unknown): value is MarkPayload {
  return (
    isRecord(value) &&
    ((typeof value.id === "string" && value.id.length > 0) ||
      (typeof value.id === "number" && Number.isSafeInteger(value.id))) &&
    typeof value.date === "string" &&
    isOptionalString(value.codePeriode) &&
    isOptionalString(value.devoir) &&
    isOptionalString(value.commentaire) &&
    isOptionalString(value.libelleMatiere) &&
    isOptionalString(value.codeMatiere) &&
    isOptionalMarkScalar(value.valeur) &&
    isOptionalMarkScalar(value.moyenneClasse) &&
    isOptionalMarkScalar(value.minClasse) &&
    isOptionalMarkScalar(value.maxClasse) &&
    isOptionalMarkScalar(value.noteSur) &&
    isOptionalMarkScalar(value.coef) &&
    (value.nonSignificatif === undefined ||
      typeof value.nonSignificatif === "boolean")
  );
}

export function normalizeMarksResponse(value: unknown): MarksPayload {
  if (!isRecord(value)) {
    throw new ServiceUnavailable("Réponse des notes ÉcoleDirecte incomplète");
  }

  const periods = value.periodes;
  if (!isArrayOf(periods, isMarkPeriod)) {
    throw new ServiceUnavailable("Réponse des notes ÉcoleDirecte incomplète");
  }

  const rawMarks = value.notes;
  if (rawMarks === undefined || rawMarks === null) {
    return { periodes: periods, notes: [] };
  }
  if (!Array.isArray(rawMarks)) {
    throw new ServiceUnavailable("Liste des notes ÉcoleDirecte invalide");
  }
  return { periodes: periods, notes: rawMarks.filter(isMark) };
}

async function getMarks(session: EcoledirecteSession): Promise<MarksPayload> {
  return session.run(async client =>
    normalizeMarksResponse(await client.marks.getMark())
  );
}

function numberOrTwenty(value?: string | number | null): number {
  return parseNumber(value) ?? 20;
}

function toSubjectAverage(subject: MarkSubjectPayload): SubjectAverage {
  const student = parseNumber(subject.moyenne);
  const classAverage = parseNumber(subject.moyenneClasse);
  const min = parseNumber(subject.moyenneMin);
  const max = parseNumber(subject.moyenneMax);
  return {
    subjectId:
      readableText(subject.codeMatiere) ||
      readableText(subject.discipline) ||
      "Autre",
    subject:
      readableText(subject.discipline) ||
      readableText(subject.codeMatiere) ||
      "Matière",
    outOf: 20,
    ...(student !== undefined && { student }),
    ...(classAverage !== undefined && { classAverage }),
    ...(min !== undefined && { min }),
    ...(max !== undefined && { max }),
  };
}

function overallAverage(
  value: MarkScalar | undefined,
  subjects: MarkSubjectPayload[] | null | undefined
): number | undefined {
  const reported = parseNumber(value);
  if (reported === undefined || !subjects || subjects.length < 2) {
    return reported;
  }
  const averages = subjects.map(subject => ({
    average: parseNumber(subject.moyenne),
    coefficient: parseNumber(subject.coef) ?? 1,
  }));
  const usable = averages.filter(
    ({ average, coefficient }) => average !== undefined && coefficient > 0
  );
  if (usable.length === 0) {
    return reported;
  }
  const weight = usable.reduce((sum, subject) => sum + subject.coefficient, 0);
  const weighted =
    usable.reduce(
      (sum, subject) => sum + subject.average! * subject.coefficient,
      0
    ) / weight;
  // La moyenne déclarée doit égaler la moyenne pondérée des matières, à
  // 0,01 près pour les arrondis. Sinon elle ne peut pas venir des mêmes
  // notes, et c'est la moyenne pondérée qui est retenue.
  if (Math.abs(reported - weighted) <= 0.01) {
    return reported;
  }
  if (usable.length < averages.length) {
    return undefined;
  }
  return weighted;
}

function toGrade(grade: MarkPayload, periodId: string): Grade | null {
  const date = parseDate(grade.date);
  if (!date) {
    return null;
  }
  const value = parseNumber(grade.valeur);
  const classAverage = parseNumber(grade.moyenneClasse);
  const min = parseNumber(grade.minClasse);
  const max = parseNumber(grade.maxClasse);
  const status = typeof grade.valeur === "string" ? grade.valeur.trim() : "";
  const codeMatiere = readableText(grade.codeMatiere);
  const libelleMatiere = readableText(grade.libelleMatiere);
  return {
    id: `${periodId}-${grade.id}`,
    subjectId: codeMatiere || libelleMatiere || "Autre",
    subject: libelleMatiere || codeMatiere || "Autre",
    periodId,
    title:
      readableText(grade.devoir)?.trim() ||
      readableText(grade.commentaire)?.trim() ||
      "Note",
    date,
    ...(value !== undefined ? { value } : { status: status || "Non notée" }),
    outOf: numberOrTwenty(grade.noteSur),
    coefficient: parseNumber(grade.coef) ?? 1,
    ...(classAverage !== undefined && { classAverage }),
    ...(min !== undefined && { min }),
    ...(max !== undefined && { max }),
    bonus: false,
    optional: grade.nonSignificatif ?? false,
  };
}

type TimetableItem = Awaited<
  ReturnType<Client["timetable"]["getTimetableBetweenDates"]>
>[number];

/** Normalise un libellé pour le comparer sans accents ni casse. */
function normalizeLabel(value?: string | null): string | undefined {
  return (
    value
      ?.normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .trim() || undefined
  );
}

/**
 * Un événement « CONGÉS » (ou « VACANCES ») d'ÉcoleDirecte : une journée de vacances,
 * pas un cours. L'API renvoie ces jours avec des dates sans heure (00:00–00:00) ; le
 * site les affiche « 07:00 - 23:00 » par convention. Le libellé est le signal : la
 * durée ne permet pas de les distinguer d'un cours sans horaire.
 */
function isHolidayItem(item: TimetableItem): boolean {
  const labels = [item.matiere, item.text]
    .map(normalizeLabel)
    .filter((label): label is string => Boolean(label));
  return labels.some(
    label =>
      label === "conges" ||
      label === "vacances" ||
      label.startsWith("conges ") ||
      label.startsWith("vacances ")
  );
}

function toCourse(item: TimetableItem, lesson?: Lesson): Course | null {
  // Un jour de congés n'est pas un cours : il ne devient pas un bloc de l'emploi
  // du temps (les vues affichent la carte vacances à la place).
  if (isHolidayItem(item)) {
    return null;
  }
  const from = parseDate(item.start_date);
  const to = parseDate(item.end_date);
  if (!from || !to) {
    return null;
  }
  const subject = item.matiere || item.text || "Cours";
  const status = item.isAnnule
    ? "canceled"
    : item.isModifie
      ? "edited"
      : undefined;
  return {
    id: `${item.id}@${from.toISOString()}`,
    subject:
      item.typeCours === TimetableCourseType.PERMANENCY ? "Étude" : subject,
    from,
    to,
    ...(item.salle && { room: item.salle }),
    ...(item.prof && { teacher: item.prof }),
    ...((item.groupe || item.classe) && { group: item.groupe || item.classe }),
    ...(status && { status }),
    ...(lesson && { contents: [lessonContent(lesson)] }),
  };
}

function toHomework(subject: HomeworkSubject, dueAt: Date): Homework | null {
  const item = subject.aFaire;
  if (!item) {
    return null;
  }
  const givenAt = parseDate(item.donneLe);
  return {
    id: String(item.idDevoir),
    subject: subject.matiere || subject.entityLibelle || "Devoir",
    content: item.contenu || subject.contenuDeSeance?.contenu || "",
    ...(givenAt && { givenAt }),
    dueAt,
    done: item.effectue,
    attachments: [
      ...(item.documents ?? []).map(toAttachment),
      ...(item.ressourceDocuments ?? []).map(toAttachment),
      ...(item.contenuDeSeance?.documents ?? []).map(toAttachment),
      ...toManualLinks(item.liensManuel ?? []),
    ],
  };
}

function decodePostitContent(content: string): string {
  const sanitized = content
    .replace(/^data:[^;]+;base64,/i, "")
    .replace(/\s+/g, "")
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  if (!sanitized || sanitized.length < 16 || sanitized.length % 4 === 1) {
    return content;
  }
  const normalized = sanitized.padEnd(
    sanitized.length + ((4 - (sanitized.length % 4)) % 4),
    "="
  );
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) {
    return content;
  }
  try {
    const decoded = new TextDecoder().decode(
      Uint8Array.from(atob(normalized), character => character.charCodeAt(0))
    );
    return /<[a-z][\s\S]*>/i.test(decoded) ? decoded : content;
  } catch {
    return content;
  }
}

function postitTitle(content: string, type?: string): string {
  const plainText = content
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (plainText) {
    const firstSentence = plainText.split(/(?<=[.!?])\s+/).find(Boolean)!;
    return firstSentence.length > 80
      ? `${firstSentence.slice(0, 77)}...`
      : firstSentence;
  }
  switch ((type ?? "").toLowerCase()) {
    case "alerte":
      return "Alerte";
    case "info":
      return "Information";
    default:
      return "Post-it";
  }
}

function normalizeFrench(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/’/g, "'")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function frenchDate(
  day: string,
  month: string,
  year: string,
  time: string
): Date | null {
  const monthIndex = MONTHS[month];
  if (monthIndex === undefined) {
    return null;
  }
  const [hour = "0", minute = "0"] = time.split(":");
  const date = new Date(+year, monthIndex, +day, +hour, +minute);
  return Number.isNaN(date.getTime()) ? null : date;
}

function attendanceDates(
  displayDate: string,
  fallbackDate?: string
): [Date, Date] | null {
  const normalized = normalizeFrench(displayDate);
  const range = normalized.match(
    /^du [^ ]+ (\d{1,2}) ([^ ]+) (\d{4}) au [^ ]+ (\d{1,2}) ([^ ]+) (\d{4})$/
  );
  if (range) {
    const start = frenchDate(range[1]!, range[2]!, range[3]!, "00:00");
    const end = frenchDate(range[4]!, range[5]!, range[6]!, "23:59");
    return start && end ? [start, end] : null;
  }
  const single = normalized.match(
    /^le [^ ]+ (\d{1,2}) ([^ ]+) (\d{4})(?: de (\d{2}:\d{2}) a (\d{2}:\d{2}))?$/
  );
  if (single) {
    const start = frenchDate(
      single[1]!,
      single[2]!,
      single[3]!,
      single[4] ?? "00:00"
    );
    const end = frenchDate(
      single[1]!,
      single[2]!,
      single[3]!,
      single[5] ?? "23:59"
    );
    return start && end ? [start, end] : null;
  }
  const fallback = parseDate(fallbackDate);
  return fallback
    ? [fallback, new Date(fallback.getTime() + 60 * 60_000)]
    : null;
}

function toAttendance(
  item: Awaited<
    ReturnType<Client["schoollife"]["getSchoolLife"]>
  >["absencesRetards"][number]
): Attendance | null {
  const kind =
    item.typeElement === SchoolLifeAttendanceItemType.ABSENCE
      ? "absence"
      : item.typeElement === SchoolLifeAttendanceItemType.DELAY
        ? "delay"
        : null;
  if (!kind) {
    return null;
  }
  const dates = attendanceDates(item.displayDate, item.date);
  if (!dates) {
    return null;
  }
  const [from, to] = dates;
  return {
    id: String(item.id),
    kind,
    from,
    to,
    durationMinutes: Math.max(
      0,
      Math.round((to.getTime() - from.getTime()) / 60_000)
    ),
    ...(item.motif && { reason: item.motif }),
    justified: item.justifie,
  };
}

function decodeHomeworkCodeMatiere(value: string): string {
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    return value;
  }
  return new TextDecoder().decode(
    Uint8Array.from(atob(value), character => character.charCodeAt(0))
  );
}

export function ecoledirecteCapabilities(session: EcoledirecteSession) {
  // BlocksDirecte vérifie la présence du module par son code, pas le champ `enable`.
  const available = new Set(
    session.selectedAccount.modules.map(module => module.code)
  );
  // Un seul appel `getTimetableBetweenDates` par semaine synchronisée :
  // `getWeeklyTimetable` et `getHolidayDays` partent en parallèle dans le
  // même `Promise.all` (account-manager), elles partagent donc la même
  // promesse en vol — la 2e ne refait pas la requête. La promesse est
  // oubliée une fois résolue (ou en erreur) : une prochaine synchro refait
  // un appel frais, jamais de données périmées.
  const timetableInFlight = new Map<number, Promise<TimetableItem[]>>();
  const timetableItems = (weekStart: Date): Promise<TimetableItem[]> => {
    const start = new Date(weekStart);
    start.setHours(0, 0, 0, 0);
    const key = start.getTime();
    const shared = timetableInFlight.get(key);
    if (shared) {
      return shared;
    }
    const promise = session.run(async client => {
      const end = addDays(start, 6);
      end.setHours(23, 59, 59, 999);
      return client.timetable.getTimetableBetweenDates(start, end);
    });
    timetableInFlight.set(key, promise);
    const forget = () => {
      timetableInFlight.delete(key);
    };
    promise.then(forget, forget);
    return promise;
  };
  const timetable: CapabilityMethods["TIMETABLE"] = {
    getWeeklyTimetable: async weekStart => {
      const items = await timetableItems(weekStart);
      const start = new Date(weekStart);
      start.setHours(0, 0, 0, 0);
      const days = available.has("CAHIER_DE_TEXTES")
        ? Array.from({ length: 7 }, (_, index) => addDays(start, index))
        : [];
      const lessons = new Map<string, HomeworkDay["matieres"]>();
      await session.run(async client => {
        await Promise.all(
          days.map(async day => {
            const key = dateKey(day);
            try {
              lessons.set(
                key,
                (await client.homework.getHomeworksForDate(key)).matieres
              );
            } catch {
              // Le planning reste utilisable si les détails du cahier de textes échouent.
            }
          })
        );
      });
      return items.flatMap(item => {
        const date = parseDate(item.start_date);
        const codeMatiere = decodeHomeworkCodeMatiere(item.codeMatiere);
        const lesson = lessons
          .get(date ? dateKey(date) : "")
          ?.find(
            subject => subject.codeMatiere === codeMatiere
          )?.contenuDeSeance;
        return toCourse(item, lesson) ?? [];
      });
    },
    // Jours de congés de la semaine, à minuit, d'après les items « CONGÉS »
    // d'ÉcoleDirecte (détection `isHolidayItem`, même règle que `toCourse`).
    // Les items viennent du même appel que les cours (fetch partagé en vol),
    // pas d'une 2e requête. Un congé qui couvre plusieurs jours se déplie
    // jour par jour ; un item sans date est ignoré. `start_date` et
    // `end_date` sont inclusives : un congé d'un seul jour a les deux égales.
    getHolidayDays: async weekStart => {
      const items = await timetableItems(weekStart);
      const days = new Map<number, Date>();
      for (const item of items) {
        if (!isHolidayItem(item)) {
          continue;
        }
        const from = parseDate(item.start_date);
        const to = parseDate(item.end_date);
        if (!from || !to) {
          continue;
        }
        for (
          let day = startOfDay(from);
          day.getTime() <= startOfDay(to).getTime();
          day = addDays(day, 1)
        ) {
          days.set(day.getTime(), day);
        }
      }
      return [...days.values()];
    },
  };

  const homework: CapabilityMethods["HOMEWORK"] = {
    getHomeworks: weekStart =>
      session.run(async client => {
        const days = Array.from({ length: 7 }, (_, index) =>
          addDays(weekStart, index)
        );
        const results = await Promise.all(
          days.map(async day => ({
            day,
            result: await client.homework.getHomeworksForDate(dateKey(day)),
          }))
        );
        return results.flatMap(({ day, result }) =>
          result.matieres.flatMap(subject => toHomework(subject, day) ?? [])
        );
      }),
    setHomeworkCompletion: (id, done) =>
      session.run(async client => {
        const numericId = Number(id);
        if (!Number.isSafeInteger(numericId)) {
          throw new ServiceUnavailable(
            "Identifiant de devoir ÉcoleDirecte invalide"
          );
        }
        if (done) {
          await client.homework.markHomeworkAsDone(numericId);
        } else {
          await client.homework.markHomeworkAsUndone(numericId);
        }
      }),
  };

  let marksForSync: Promise<MarksPayload> | undefined;
  const grades: CapabilityMethods["GRADES"] = {
    getGradesPeriods: async () => {
      marksForSync = getMarks(session);
      return (await marksForSync).periodes.flatMap(
        period => toPeriod(period) ?? []
      );
    },
    getGradesForPeriod: async period => {
      const markData = await (marksForSync ??= getMarks(session));
      const record = markData.periodes.find(
        candidate =>
          candidate.codePeriode === period.id ||
          candidate.idPeriode === period.id
      );
      const relevant = markData.notes.filter(grade => {
        if (grade.codePeriode) {
          return grade.codePeriode === period.id;
        }
        const date = parseDate(grade.date);
        return date !== undefined && date >= period.start && date <= period.end;
      });
      const report = record?.ensembleMatieres;
      const student = overallAverage(
        report?.moyenneGenerale,
        report?.disciplines
      );
      const classAverage = parseNumber(report?.moyenneClasse);
      return {
        grades: relevant.flatMap(grade => toGrade(grade, period.id) ?? []),
        averages: (report?.disciplines ?? []).map(toSubjectAverage),
        ...((student !== undefined || classAverage !== undefined) && {
          overall: {
            ...(student !== undefined && { student }),
            ...(classAverage !== undefined && { classAverage }),
          },
        }),
      } satisfies PeriodGrades;
    },
  };

  const news: CapabilityMethods["NEWS"] = {
    getNews: async known => {
      const timeline = await session.run(client =>
        client.timeline.getPublicTimeline()
      );
      const posts = await Promise.all(
        (timeline.postits ?? []).map(async post => {
          const date = parseDate(post.dateCreation || post.dateDebut);
          if (!date) {
            return null;
          }
          const id = `post-${post.id}`;
          const sourceContent = decodePostitContent(post.contenu || "");
          const content =
            known.get(id)?.content ??
            (await inlineProtectedNewsImages(session, sourceContent));
          return {
            id,
            kind: "information" as const,
            title: postitTitle(sourceContent, post.type),
            category: "Actualités",
            author:
              [post.auteur?.prenom, post.auteur?.nom]
                .filter(Boolean)
                .join(" ") || "Établissement",
            date,
            content,
            // `type` indique la couleur du post-it, pas un titre ni son état de lecture.
            read: known.get(id)?.read ?? false,
            needsAcknowledgement: false,
            acknowledged: false,
            attachments: [],
          };
        })
      );
      return posts
        .flatMap(item => (item ? [item] : []))
        .sort((left, right) => right.date.getTime() - left.date.getTime());
    },
    setNewsAsRead: async () => undefined,
    setNewsAsAcknowledged: async () => undefined,
  };

  let schoolLife: ReturnType<Client["schoollife"]["getSchoolLife"]> | undefined;
  const attendance: CapabilityMethods["ATTENDANCE"] = {
    getAttendancePeriods: async () => {
      schoolLife = undefined;
      if (!available.has("NOTES")) {
        const now = new Date();
        const startYear =
          now.getMonth() >= 8 ? now.getFullYear() : now.getFullYear() - 1;
        const name = `${startYear}-${startYear + 1}`;
        return [
          {
            id: name,
            name,
            start: new Date(startYear, 8, 1),
            end: new Date(startYear + 1, 7, 31, 23, 59, 59, 999),
          },
        ];
      }
      return (await (marksForSync ??= getMarks(session))).periodes
        .filter(period => {
          const label = normalizeFrench(period.periode ?? "");
          return label && !label.startsWith("releve") && label !== "annee";
        })
        .flatMap(period => toPeriod(period) ?? []);
    },
    getAttendanceForPeriod: period =>
      session.run(async client => {
        const data = await (schoolLife ??= client.schoollife.getSchoolLife());
        return data.absencesRetards.flatMap(item => {
          const mapped = toAttendance(item);
          return mapped &&
            mapped.from >= period.start &&
            mapped.from <= period.end
            ? [mapped]
            : [];
        });
      }),
  };

  return {
    NEWS: news,
    ...(available.has("EDT") && { TIMETABLE: timetable }),
    ...(available.has("CAHIER_DE_TEXTES") && { HOMEWORK: homework }),
    ...(available.has("NOTES") && { GRADES: grades }),
    ...(available.has("VIE_SCOLAIRE") && { ATTENDANCE: attendance }),
  };
}
