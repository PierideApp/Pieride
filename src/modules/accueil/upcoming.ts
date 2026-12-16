// Ce que l'accueil montre des cours et événements : ceux d'aujourd'hui qui ne
// sont pas finis, et ceux d'un autre jour. Un événement iCal activé y apparaît
// comme un cours (issue #58, précision de Nathanaël) ; un calendrier masqué n'y
// arrive déjà plus, `loadCourses` ne le lit pas (`hooks/useTimetable.ts`).
// Les annulés restent dans la liste : c'est l'appelant qui les retire du compte
// (« cours restants »), comme avant.
import type { CourseView } from "@/hooks/useTimetable";
import { sameDay } from "@/lib/week";

/** Les cours et événements du jour qui ne sont pas finis. */
export function todayRemaining(
  courses: readonly CourseView[],
  today: Date,
  now: Date
): CourseView[] {
  return courses.filter(course => {
    if (!sameDay(course.from, today)) {
      return false;
    }
    // Journée entière : elle dure toute la journée. Sa fin est minuit au début
    // du jour, pas minuit à la fin : `to > now` l'exclurait donc tout le jour
    // (revue de Zeikrom). Elle reste dans la liste jusqu'à la fin du jour.
    if (course.allDay) {
      return true;
    }
    return course.to > now;
  });
}

/**
 * Nombre de cours restants : un événement iCal n'est pas un cours (issue #58,
 * `docs/modules.md`) : il reste dans la liste, mais ne compte pas. Les
 * annulés ne comptent pas non plus, comme avant.
 */
export function countRemainingCourses(courses: readonly CourseView[]): number {
  return courses.filter(
    course => course.status !== "canceled" && course.service !== "ical"
  ).length;
}

/** Les cours et événements d'un jour donné. */
export function dayCourses(
  courses: readonly CourseView[],
  day: Date
): CourseView[] {
  return courses.filter(course => sameDay(course.from, day));
}
