// Lecture d'un fichier iCal (issue #58) : événements de la semaine demandée, avec
// récurrences dépliées (plafonnées), séances déplacées ou supprimées, journées entières et
// fuseaux horaires. `ical.js` n'est chargée que quand un calendrier existe : import
// dynamique, jamais dans le paquet initial.
import type ICAL from "ical.js";

import i18n from "@/lib/i18n";
import { addDays, startOfDay, weekStart } from "@/lib/week";

import type { Course } from "../shared/models";

type IcalTime = ICAL.Time;
type IcalEvent = ICAL.Event;
type IcalComponent = ICAL.Component;

/** Nombre maximal de récurrences dépliées par événement dans la semaine demandée. */
export const MAX_EXPANDED_OCCURRENCES = 366;

/**
 * Nombre maximal d'occurrences dépliées dans la semaine demandée, pour tout le
 * fichier : le plafond par événement ne suffit pas, un fichier avec beaucoup
 * d'événements récurrents rendrait sinon des dizaines de milliers de cours.
 */
export const MAX_EXPANDED_OCCURRENCES_TOTAL = 5_000;

/**
 * Marge avant la semaine : un événement qui la chevauche (il commence la veille)
 * doit être vu, sans pour autant scanner des années de récurrences.
 */
const DAYS_BEFORE_WEEK = 7;

/**
 * Garde-fou absolu contre un fichier piégé (ex. `FREQ=SECONDLY` depuis 2020) :
 * on ne scanne jamais plus de 100 000 occurrences, même avant la semaine.
 */
const MAX_SCANNED_OCCURRENCES = 100_000;

/**
 * Le même garde-fou, pour tout le fichier : un plafond par événement ne suffit
 * pas : 20 répétitions à la seconde bloquaient l'app 53 s (revue de Zeikrom),
 * 20 fois 100 000 occurrences scannées. Le scan s'arrête quand le fichier a
 * coûté 100 000 occurrences, quel que soit l'événement.
 */
const MAX_SCANNED_OCCURRENCES_TOTAL = 100_000;

/** Ce que le fichier a déjà coûté : scan et dépliage sont plafonnés pour tout le fichier. */
interface ParseBudget {
  scanned: number;
  expanded: number;
}

/** `webcal://` devient `https://` ; toute autre adresse non HTTPS est refusée. */
export function normalizeCalendarUrl(raw: string): string {
  const https = raw.trim().replace(/^webcal:\/\//i, "https://");
  let url: URL;
  try {
    url = new URL(https);
  } catch {
    throw new Error("invalid_calendar_url");
  }
  if (url.protocol !== "https:") {
    throw new Error("http_not_allowed");
  }
  return url.href;
}

/** L'origine seule (`https://domaine`) : ce que la base garde dans `services.instance_url`. */
export function calendarOrigin(url: string): string {
  return new URL(normalizeCalendarUrl(url)).origin;
}

/** Une heure iCal en `Date` locale. Un fuseau inconnu d'ical.js est lu comme une heure locale. */
function toDate(time: IcalTime): Date {
  if (time.isDate) {
    return new Date(time.year, time.month - 1, time.day);
  }
  try {
    return time.toJSDate();
  } catch {
    return new Date(
      time.year,
      time.month - 1,
      time.day,
      time.hour,
      time.minute,
      time.second
    );
  }
}

const exceptionKey = (uid: string, at: IcalTime) =>
  `${uid}@${toDate(at).getTime()}`;

/**
 * L'occurrence réelle d'une séance : sa version déplacée (`RECURRENCE-ID`) si
 * elle existe, sinon ce que `getOccurrenceDetails` rend (elle-même pour un
 * événement sans récurrence). Une seule recherche dans les exceptions, au lieu
 * d'une par branche (récurrent / non récurrent). Une exception rendue est
 * notée dans `consumed` : les autres sont des événements à part (voir
 * `parseIcs`).
 */
function resolveOccurrence(
  event: IcalEvent,
  next: IcalTime,
  exceptions: ReadonlyMap<string, IcalEvent>,
  consumed: Set<string>
): { start: IcalTime; end: IcalTime; item: IcalEvent } {
  const key = exceptionKey(event.uid, next);
  const moved = exceptions.get(key);
  if (moved) {
    consumed.add(key);
    return {
      start: moved.startDate,
      end: moved.endDate ?? moved.startDate,
      item: moved,
    };
  }
  if (!event.isRecurring()) {
    return {
      start: event.startDate,
      end: event.endDate ?? event.startDate,
      item: event,
    };
  }
  // `getOccurrenceDetails` rend déjà la séance déplacée quand il y en a une ;
  // la recherche ci-dessus couvre le cas où ical.js ne l'a pas reliée.
  const details = event.getOccurrenceDetails(next);
  return { start: details.startDate, end: details.endDate, item: details.item };
}

/** Un événement et sa séance : un cours qui revient chaque semaine a un id par semaine. */
function splitDays(
  base: Omit<Course, "from" | "to" | "id"> & { uid: string },
  start: Date,
  end: Date,
  allDay: boolean
): Course[] {
  if (allDay) {
    // `DTEND` d'une journée entière est exclusif : du lundi au mercredi = lundi et mardi.
    const first = startOfDay(start);
    const last = startOfDay(end > start ? end : addDays(start, 1));
    const rows: Course[] = [];
    for (let day = first; day < last; day = addDays(day, 1)) {
      rows.push({
        ...base,
        id: `${base.uid}@${day.getFullYear()}-${day.getMonth() + 1}-${day.getDate()}`,
        from: day,
        to: day,
        allDay: true,
      });
    }
    return rows;
  }
  if (end <= start) {
    return [
      {
        ...base,
        id: `${base.uid}@${start.toISOString()}`,
        from: start,
        to: start,
      },
    ];
  }
  const rows: Course[] = [];
  for (let cursor = start; cursor < end;) {
    const dayEnd = startOfDay(addDays(cursor, 1));
    const to = end < dayEnd ? end : dayEnd;
    rows.push({
      ...base,
      id: `${base.uid}@${cursor.toISOString()}`,
      from: cursor,
      to,
    });
    cursor = dayEnd;
  }
  return rows;
}

/** Une occurrence d'un événement, avec la séance réellement affichée. */
type Occurrence = {
  start: IcalTime;
  end: IcalTime;
  item: IcalEvent;
};

/**
 * Les occurrences d'un événement récurrent dans la fenêtre demandée, avec une
 * marge de 7 jours avant : une occurrence qui la chevauche doit être vue. Le
 * plafond de 366 ne compte que les occurrences de cette fenêtre : avant, il
 * comptait depuis le DTSTART, donc une répétition quotidienne commencée il y a
 * plus d'un an disparaissait de la semaine (366 jours scannés avant de
 * l'atteindre). Chaque occurrence n'est convertie en `Date` qu'une fois
 * (`nextDate`). Le scan est aussi plafonné pour tout le fichier (`budget`) :
 * un fichier piégé ne bloque plus l'app, quel que soit le nombre d'événements.
 */
function expandRecurrences(
  event: IcalEvent,
  exceptions: ReadonlyMap<string, IcalEvent>,
  consumed: Set<string>,
  windowStart: Date,
  weekEnd: Date,
  excluded: ReadonlySet<number>,
  budget: ParseBudget
): Occurrence[] {
  const iterator = event.iterator();
  const occurrences: Occurrence[] = [];
  let counted = 0;
  let skipped = 0;
  for (;;) {
    const next = iterator.next();
    if (!next) {
      break;
    }
    const nextDate = toDate(next);
    if (nextDate.getTime() >= weekEnd.getTime()) {
      break;
    }
    if (nextDate.getTime() < windowStart.getTime()) {
      skipped += 1;
      budget.scanned += 1;
      if (
        skipped > MAX_SCANNED_OCCURRENCES ||
        budget.scanned > MAX_SCANNED_OCCURRENCES_TOTAL
      ) {
        break;
      }
      continue;
    }
    counted += 1;
    if (counted > MAX_EXPANDED_OCCURRENCES) {
      break;
    }
    if (excluded.has(nextDate.getTime())) {
      continue;
    }
    occurrences.push(resolveOccurrence(event, next, exceptions, consumed));
  }
  return occurrences;
}

/**
 * Les événements de la semaine de `week` dans un texte ICS. Un événement sans `DTSTART` ou
 * sans `UID` est ignoré ; un fichier illisible lève une erreur (`not_a_calendar`).
 */
export async function parseIcs(text: string, week: Date): Promise<Course[]> {
  const ICAL = (await import("ical.js")).default;
  const monday = weekStart(week);
  const weekEnd = addDays(monday, 7);
  let root: IcalComponent;
  try {
    root = new ICAL.Component(ICAL.parse(text));
  } catch {
    throw new Error("not_a_calendar");
  }
  // Les séances déplacées (`RECURRENCE-ID`), rangées par séance d'origine.
  // ical.js ne les relie pas (`{ exceptions: [] }`) : sans ça, le constructeur
  // `ICAL.Event` parcourt tous les événements du fichier pour chaque événement
  // Avec 3 000 événements, la lecture passe de 1,9 s à 0,2 s. La carte
  // ci-dessous est la seule source des déplacements, lue par
  // `resolveOccurrence` et par le passage des exceptions à part, plus bas.
  const exceptions = new Map<string, IcalEvent>();
  const masters: IcalEvent[] = [];
  for (const component of root.getAllSubcomponents("vevent")) {
    const event = new ICAL.Event(component, { exceptions: [] });
    const recurrenceId = component.getFirstPropertyValue("recurrence-id");
    if (
      recurrenceId &&
      typeof recurrenceId === "object" &&
      "toJSDate" in recurrenceId
    ) {
      exceptions.set(exceptionKey(event.uid, recurrenceId as IcalTime), event);
    } else {
      masters.push(event);
    }
  }
  // Les exceptions déjà rendues par une répétition (leur date d'origine est
  // dans la semaine demandée). Les autres sont des événements à part.
  const consumed = new Set<string>();
  const budget: ParseBudget = { scanned: 0, expanded: 0 };
  const courses: Course[] = [];
  let stopped = false;
  /** Une occurrence dans la semaine demandée, découpée par jour si besoin. */
  const addOccurrence = (
    uid: string,
    start: IcalTime,
    end: IcalTime,
    item: IcalEvent
  ): void => {
    const from = toDate(start);
    const to = toDate(end);
    if (to < monday || from >= weekEnd) {
      return;
    }
    const status =
      String(item.component.getFirstPropertyValue("status") ?? "") ===
      "CANCELLED"
        ? "canceled"
        : undefined;
    const rows = splitDays(
      {
        uid,
        subject: item.summary?.trim() || i18n.t("cours.untitledEvent"),
        room: item.location?.trim() || undefined,
        description: item.description?.trim() || undefined,
        status,
      },
      from,
      to,
      start.isDate
    );
    for (const row of rows) {
      if (budget.expanded >= MAX_EXPANDED_OCCURRENCES_TOTAL) {
        stopped = true;
        return;
      }
      courses.push(row);
      budget.expanded += 1;
    }
  };
  for (const event of masters) {
    if (stopped) {
      break;
    }
    if (!event.uid || !event.startDate) {
      continue;
    }
    // Les dates exclues (`EXDATE`) : une séance supprimée ne revient pas.
    const excluded = new Set<number>(
      event.component
        .getAllProperties("exdate")
        .flatMap((property: ICAL.Property) => {
          const value = property.getFirstValue();
          const times = Array.isArray(value) ? value : [value];
          return times
            .filter(
              (time): time is IcalTime =>
                !!time && typeof time === "object" && "toJSDate" in time
            )
            .map(time => toDate(time).getTime());
        })
    );
    const occurrences = event.isRecurring()
      ? expandRecurrences(
          event,
          exceptions,
          consumed,
          addDays(monday, -DAYS_BEFORE_WEEK),
          weekEnd,
          excluded,
          budget
        )
      : [resolveOccurrence(event, event.startDate, exceptions, consumed)];
    for (const { start, end, item } of occurrences) {
      addOccurrence(event.uid, start, end, item);
      if (stopped) {
        break;
      }
    }
  }
  // Les exceptions que la répétition n'a pas rendues, traitées comme des
  // événements à part : une séance de la semaine prochaine avancée à cette
  // semaine, une séance reportée de plusieurs semaines, ou une invitation à
  // une seule séance d'une série (dont la date d'origine n'est jamais rendue
  // par l'itérateur). Leur date d'origine est sautée dans la répétition (voir
  // `resolveOccurrence`), donc pas de doublon avec ce qui précède.
  if (!stopped) {
    for (const [key, exception] of exceptions) {
      if (consumed.has(key) || !exception.uid || !exception.startDate) {
        continue;
      }
      addOccurrence(
        exception.uid,
        exception.startDate,
        exception.endDate ?? exception.startDate,
        exception
      );
      if (stopped) {
        break;
      }
    }
  }
  return courses;
}
