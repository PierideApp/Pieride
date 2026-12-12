// Mise en page de l'emploi du temps (Cours) : plage horaire de la grille, cours qui se
// chevauchent côte à côte, pauses entre deux cours. Les heures sont locales, en minutes
// depuis minuit.

interface Timed {
  from: Date;
  to: Date;
}

/** Minutes depuis minuit, heure locale. */
export function minutesOf(date: Date): number {
  return date.getHours() * 60 + date.getMinutes();
}

/**
 * Minutes depuis minuit de la *fin* d'un créneau. Une fin à minuit pile n'est pas 0 h
 * du jour qui commence, mais 24 h du jour qui finit : un événement découpé par jour
 * (samedi 14 h → dimanche 0 h) finirait sinon écrasé à un quart d'heure dans la grille
 * (`placeDay` prend le max avec début + 15 min) et disparaîtrait de la plage horaire.
 */
export function minutesOfEnd(from: Date, to: Date): number {
  return to > from && to.getHours() === 0 && to.getMinutes() === 0
    ? 24 * 60
    : minutesOf(to);
}

/** Un créneau qui finit à minuit pile : il se poursuit le lendemain (découpage par jour). */
export function endsAtMidnight(from: Date, to: Date): boolean {
  return minutesOfEnd(from, to) === 24 * 60;
}

/** Un créneau qui commence à minuit pile : c'est la suite de la veille (découpage par jour). */
export function startsAtMidnight(date: Date): boolean {
  return minutesOf(date) === 0;
}

/**
 * Identifiant de l'événement d'origine d'une ligne découpée par jour : l'id est
 * `<uid>@<début ISO>`, le dernier `@` sépare l'uid de la date.
 */
function eventUid(id: string): string {
  const at = id.lastIndexOf("@");
  return at === -1 ? id : id.slice(0, at);
}

/** Les lignes d'un même événement, triées par début, groupées par uid. */
function groupByUid<T extends Timed & { id: string }>(
  items: readonly T[]
): Map<string, T[]> {
  const byUid = new Map<string, T[]>();
  for (const item of items) {
    const group = byUid.get(eventUid(item.id)) ?? [];
    group.push(item);
    byUid.set(eventUid(item.id), group);
  }
  for (const group of byUid.values()) {
    group.sort((a, b) => a.from.getTime() - b.from.getTime());
  }
  return byUid;
}

/**
 * Les lignes d'un événement qui s'étale sur plusieurs jours, groupées : des
 * lignes consécutives du même événement, chacune finissant à minuit pile quand
 * la suivante commence. Une récurrence (même uid, deux jours non contigus) n'en
 * fait pas partie, pas plus qu'un événement d'une seule journée qui finit à
 * minuit (une seule ligne, sans suite le lendemain) ni une journée entière
 * (déjà dans le bandeau par `allDay`).
 */
function multiDaySegmentGroups<T extends Timed & { id: string }>(
  items: readonly T[]
): T[][] {
  const groups: T[][] = [];
  for (const group of groupByUid(items).values()) {
    let current: T[] = [];
    const flush = () => {
      if (current.length > 1) {
        groups.push(current);
      }
      current = [];
    };
    for (const item of group) {
      const previous = current[current.length - 1];
      if (
        previous &&
        previous.to.getTime() === item.from.getTime() &&
        startsAtMidnight(item.from)
      ) {
        current.push(item);
      } else {
        flush();
        current = [item];
      }
    }
    flush();
  }
  return groups;
}

/**
 * Les lignes d'un événement qui s'étale sur plusieurs jours. En vue semaine,
 * elles restent dans la grille horaire : une barre verticale par jour, à ses
 * heures (samedi 14:00 → minuit, dimanche 0:00 → 10:00) — le bandeau en haut
 * est réservé aux journées entières. Les ids servent aux pastilles « → Se
 * poursuit le lendemain » / « ↩ Suite de la veille » de la vue semaine et à la
 * liste du haut de la vue jour.
 */
export function multiDaySegmentIds<T extends Timed & { id: string }>(
  items: readonly T[]
): Set<string> {
  const ids = new Set<string>();
  for (const group of multiDaySegmentGroups(items)) {
    for (const item of group) {
      ids.add(item.id);
    }
  }
  return ids;
}

/**
 * Les heures pleines affichées par la grille : de 8 h à 17 h au moins (maquettes), élargies pour qu'aucun
 * cours ne dépasse.
 */
export function hourRange(
  items: readonly Timed[],
  first = 8,
  last = 17
): { first: number; last: number } {
  return items.reduce(
    (range, item) => ({
      first: Math.min(range.first, Math.floor(minutesOf(item.from) / 60)),
      last: Math.max(
        range.last,
        Math.ceil(minutesOfEnd(item.from, item.to) / 60)
      ),
    }),
    { first, last }
  );
}

export interface Placed<T> {
  item: T;
  /** Début et fin en minutes depuis minuit. */
  start: number;
  end: number;
  /** Colonne du cours et nombre de colonnes de son groupe de cours qui se chevauchent. */
  column: number;
  columns: number;
}

/**
 * Place les cours d'une journée : ceux qui se chevauchent se partagent la largeur, chacun dans
 * la première colonne libre de leur groupe.
 */
export function placeDay<T extends Timed>(items: readonly T[]): Placed<T>[] {
  const sorted = items
    .map(item => ({
      item,
      start: minutesOf(item.from),
      // Au moins un quart d'heure : un cours de durée nulle resterait visible.
      // Une fin à minuit vaut 24 h, pas 0 h (voir `minutesOfEnd`).
      end: Math.max(
        minutesOfEnd(item.from, item.to),
        minutesOf(item.from) + 15
      ),
    }))
    .sort((a, b) => a.start - b.start || b.end - a.end);

  const placed: Placed<T>[] = [];
  let group: Placed<T>[] = [];
  let columnEnds: number[] = [];
  let groupEnd = -1;
  const closeGroup = () => {
    for (const course of group) {
      course.columns = columnEnds.length;
    }
    group = [];
    columnEnds = [];
  };
  for (const course of sorted) {
    if (course.start >= groupEnd) {
      closeGroup();
    }
    let column = columnEnds.findIndex(end => end <= course.start);
    if (column === -1) {
      column = columnEnds.length;
    }
    columnEnds[column] = course.end;
    groupEnd = Math.max(groupEnd, course.end);
    const entry = { ...course, column, columns: 1 };
    group.push(entry);
    placed.push(entry);
  }
  closeGroup();
  return placed;
}

export type DayEntry<T> =
  | { kind: "course"; item: T }
  | { kind: "break"; from: Date; to: Date; lunch: boolean };

/** Une pause plus courte n'est pas affichée : le temps de changer de salle. */
const MIN_BREAK = 10;

/**
 * Les cours d'une journée dans l'ordre, avec les pauses entre eux. Une pause d'au moins
 * 45 minutes qui touche la plage 12 h à 14 h est la pause méridienne.
 */
export function withBreaks<T extends Timed>(
  items: readonly T[]
): DayEntry<T>[] {
  const sorted = [...items].sort((a, b) => a.from.getTime() - b.from.getTime());
  const entries: DayEntry<T>[] = [];
  let lastEnd: Date | null = null;
  let lastStart: Date | null = null;
  for (const item of sorted) {
    if (lastEnd && lastStart) {
      // Une fin à minuit vaut 24 h, pas 0 h (voir `minutesOfEnd`) : sinon la pause
      // après un événement qui finit à minuit serait calculée depuis 0 h.
      const start = minutesOfEnd(lastStart, lastEnd);
      if (minutesOf(item.from) - start >= MIN_BREAK) {
        const end = minutesOf(item.from);
        entries.push({
          kind: "break",
          from: lastEnd,
          to: item.from,
          lunch: end - start >= 45 && start < 14 * 60 && end > 12 * 60,
        });
      }
    }
    entries.push({ kind: "course", item });
    if (!lastEnd || item.to > lastEnd) {
      lastEnd = item.to;
      lastStart = item.from;
    }
  }
  return entries;
}
