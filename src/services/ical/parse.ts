// Lecture d'un fichier iCal (issue #58) : événements de la semaine demandée, avec
// récurrences dépliées (plafonnées), séances déplacées ou supprimées, journées entières et
// fuseaux horaires. `ical.js` n'est chargée que quand un calendrier existe : import
// dynamique, jamais dans le paquet initial.
import type ICAL from "ical.js";

import { addDays, startOfDay, weekStart } from "@/lib/week";

import type { Course } from "../shared/models";

type IcalTime = ICAL.Time;
type IcalEvent = ICAL.Event;
type IcalComponent = ICAL.Component;

/** Nombre maximal de récurrences dépliées par événement dans la semaine demandée. */
export const MAX_EXPANDED_OCCURRENCES = 366;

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
 * d'une par branche (récurrent / non récurrent).
 */
function resolveOccurrence(
  event: IcalEvent,
  next: IcalTime,
  exceptions: ReadonlyMap<string, IcalEvent>
): { start: IcalTime; end: IcalTime; item: IcalEvent } {
  const moved = exceptions.get(exceptionKey(event.uid, next));
  if (moved) {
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
 * (`nextDate`).
 */
function expandRecurrences(
  event: IcalEvent,
  exceptions: ReadonlyMap<string, IcalEvent>,
  windowStart: Date,
  weekEnd: Date,
  excluded: ReadonlySet<number>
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
      if (skipped > MAX_SCANNED_OCCURRENCES) {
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
    occurrences.push(resolveOccurrence(event, next, exceptions));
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
  const exceptions = new Map<string, IcalEvent>();
  const masters: IcalEvent[] = [];
  for (const component of root.getAllSubcomponents("vevent")) {
    const event = new ICAL.Event(component);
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
  const courses: Course[] = [];
  for (const event of masters) {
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
          addDays(monday, -DAYS_BEFORE_WEEK),
          weekEnd,
          excluded
        )
      : [resolveOccurrence(event, event.startDate, exceptions)];
    for (const { start, end, item } of occurrences) {
      const from = toDate(start);
      const to = toDate(end);
      if (to < monday || from >= weekEnd) {
        continue;
      }
      const status =
        String(item.component.getFirstPropertyValue("status") ?? "") ===
        "CANCELLED"
          ? "canceled"
          : undefined;
      courses.push(
        ...splitDays(
          {
            uid: event.uid,
            subject: item.summary?.trim() || "Événement",
            room: item.location?.trim() || undefined,
            description: item.description?.trim() || undefined,
            status,
          },
          from,
          to,
          start.isDate
        )
      );
    }
  }
  return courses;
}
