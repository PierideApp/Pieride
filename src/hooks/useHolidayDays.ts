// Jours de congés d'un compte pour une semaine, lus dans la base (table
// `holiday_days`, écrite par la synchro de l'emploi du temps). Relus après chaque
// synchronisation, comme les cours : le sujet `courses` couvre les deux, les jours
// de congés étant écrits en même temps que les cours. Aucune date de vacances en
// dur ici : un jour est un congé si le service l'a marqué comme tel.
import { and, eq, gte, lt } from "drizzle-orm";

import { db } from "@/database";
import type { Db } from "@/database/client";
import { holidayDays, services } from "@/database/schema";
import { sameDay } from "@/lib/week";

import { Source } from "./useQuery";
import { useWeekData } from "./useWeekData";

/** Un jour est un congé si le service l'a marqué comme tel pendant la synchro. */
export function isHolidayDay(day: Date, holidays: readonly Date[]): boolean {
  return holidays.some(holiday => sameDay(holiday, day));
}

/**
 * Une semaine est « en congés » si chaque jour d'école affiché est un congé.
 * Un seul jour de congés ne fait pas une semaine de congés : les autres jours
 * restent des jours sans cours, pas des congés. Le week-end n'est jamais un
 * congé (pas de cours, pas d'item ÉcoleDirecte) : il ne compte pas.
 */
export function isHolidayWeek(
  days: readonly Date[],
  holidays: readonly Date[]
): boolean {
  const schoolDays = days.filter(
    day => day.getDay() !== 0 && day.getDay() !== 6
  );
  return (
    schoolDays.length > 0 &&
    schoolDays.every(day => isHolidayDay(day, holidays))
  );
}

/**
 * Les jours de congés du compte entre `from` et `to` (bornes comme les cours :
 * `from` inclus, `to` exclus), dans l'ordre. La base est passée en paramètre pour
 * que la lecture soit testable (le `db` de l'appli n'est pas remplaçable).
 */
export async function loadHolidayDays(
  database: Db,
  accountId: string,
  from: Date,
  to: Date
): Promise<Date[]> {
  const rows = await database
    .select({ day: holidayDays.day })
    .from(holidayDays)
    .innerJoin(services, eq(services.id, holidayDays.serviceId))
    .where(
      and(
        eq(services.accountId, accountId),
        eq(services.hidden, false),
        gte(holidayDays.day, from),
        lt(holidayDays.day, to)
      )
    )
    .orderBy(holidayDays.day);
  return rows.map(row => row.day);
}

const source = new Source<Date[]>("courses");

/** Les jours de congés de la semaine de `week`, du lundi au dimanche. */
export function useHolidayDays(accountId: string | undefined, week: Date) {
  return useWeekData(source, accountId, week, "TIMETABLE", (a, f, t) =>
    loadHolidayDays(db, a, f, t)
  );
}
