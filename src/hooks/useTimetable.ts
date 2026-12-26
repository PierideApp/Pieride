// Les cours d'une semaine pour un compte, avec le nom, la couleur et l'emoji de chaque
// matière (Paramètres > Matières). Relus après chaque synchronisation. Le cahier de textes
// arrive en texte, jamais en HTML.
import { and, eq, gte, lt } from "drizzle-orm";

import { db } from "@/database";
import { courses, services, subjects } from "@/database/schema";
import { htmlToText } from "@/lib/html";
import { defaultSubjectColor, subjectLook } from "@/lib/subjects";
import type { Course, ServiceKind } from "@/services/shared/models";

import { Source } from "./useQuery";
import { useWeekData } from "./useWeekData";

/** Un cours tel que l'app l'affiche. */
export interface CourseView extends Course {
  /** Le service qui le fournit. */
  serviceId: string;
  service: ServiceKind;
  /** Nom affiché : celui choisi par l'élève, sinon celui du service (`subject`). */
  label: string;
  color: string;
  emoji: string;
  /** Nom choisi par l'élève pour le calendrier iCal qui fournit cet événement. */
  calendarName?: string;
}

export async function loadCourses(
  accountId: string,
  from: Date,
  to: Date
): Promise<CourseView[]> {
  const rows = await db
    .select({
      course: courses,
      service: services.kind,
      serviceName: services.name,
      serviceColor: services.color,
      displayName: subjects.displayName,
      color: subjects.color,
      emoji: subjects.emoji,
    })
    .from(courses)
    .innerJoin(services, eq(services.id, courses.serviceId))
    .leftJoin(
      subjects,
      and(
        eq(subjects.serviceId, courses.serviceId),
        eq(subjects.name, courses.subject)
      )
    )
    .where(
      and(
        eq(services.accountId, accountId),
        // Un calendrier iCal masqué disparaît partout (issue #58).
        eq(services.hidden, false),
        gte(courses.from, from),
        lt(courses.from, to)
      )
    )
    .orderBy(courses.from);
  return rows.map(
    ({ course, service, serviceName, serviceColor, ...chosen }) => ({
      id: course.id,
      subject: course.subject,
      from: course.from,
      to: course.to,
      room: course.room ?? undefined,
      teacher: course.teacher ?? undefined,
      group: course.group ?? undefined,
      status: course.status ?? undefined,
      allDay: course.allDay || undefined,
      description: course.description
        ? htmlToText(course.description)
        : undefined,
      contents: course.contents?.map(content => ({
        ...content,
        description: content.description && htmlToText(content.description),
      })),
      serviceId: course.serviceId,
      service,
      calendarName: serviceName ?? undefined,
      // Un événement iCal prend la couleur de son calendrier, pas celle d'une matière :
      // il n'en a pas, la synchro n'en crée pas (`AccountManager.timetable`).
      ...(service === "ical"
        ? {
            label: course.subject,
            color: serviceColor ?? defaultSubjectColor(course.subject),
            emoji: "📅",
          }
        : subjectLook(course.subject, chosen)),
    })
  );
}

const source = new Source<CourseView[]>("courses", "subjects");

/** Les cours de la semaine de `week`, du lundi au dimanche. */
export function useTimetable(accountId: string | undefined, week: Date) {
  return useWeekData(source, accountId, week, "TIMETABLE", loadCourses);
}
