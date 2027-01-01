import type { Course, Grade, News } from "./shared/models";

interface Changed {
  serviceId: string;
  id: string;
  at: number;
}

export type Change =
  | (Changed & {
      kind: "grade";
      subject: string;
      title: string;
      periodId: string;
    })
  | (Changed & {
      kind: "course";
      subject: string;
      canceled: boolean;
      until: number;
    })
  | (Changed & { kind: "news"; title: string });

interface StoredCourse {
  subject: string;
  from: Date;
  status?: Course["status"] | null;
  room?: string | null;
  teacher?: string | null;
}

const gradeKey = ({
  subject,
  title,
  date,
}: Pick<Grade, "subject" | "title" | "date">) =>
  JSON.stringify([subject, title, date.getTime()]);

const courseKey = ({ subject, from }: StoredCourse) =>
  JSON.stringify([subject, from.getTime()]);

const courseState = (course: StoredCourse) =>
  JSON.stringify([
    courseKey(course),
    ...(course.status === "canceled"
      ? [course.status]
      : [course.status ?? null, course.room ?? null, course.teacher ?? null]),
  ]);

const sameStatuses = ({ status }: StoredCourse): StoredCourse["status"][] => {
  if (status === "canceled") {
    return [status];
  }
  return status === "evaluated" ? [status, null] : [status, "evaluated"];
};

export function newGrades(
  serviceId: string,
  before: readonly Pick<Grade, "subject" | "title" | "date">[],
  after: readonly Grade[]
): Change[] {
  const known = new Map<string, number>();
  for (const grade of before) {
    const key = gradeKey(grade);
    known.set(key, (known.get(key) ?? 0) + 1);
  }
  return after.flatMap((grade): Change[] => {
    const key = gradeKey(grade);
    const left = known.get(key) ?? 0;
    if (left > 0) {
      known.set(key, left - 1);
      return [];
    }
    return [
      {
        kind: "grade",
        serviceId,
        id: grade.id,
        at: grade.date.getTime(),
        periodId: grade.periodId,
        subject: grade.subject,
        title: grade.title,
      },
    ];
  });
}

export function changedCourses(
  serviceId: string,
  before: readonly StoredCourse[],
  after: readonly Course[],
  now: Date
): Change[] {
  const known = new Set(before.map(courseKey));
  const unchanged = new Set(
    before.flatMap(course =>
      sameStatuses(course).map(status => courseState({ ...course, status }))
    )
  );
  return after
    .filter(course => {
      if (course.from <= now) {
        return false;
      }
      return known.has(courseKey(course))
        ? !unchanged.has(courseState(course))
        : course.status === "canceled" || course.status === "edited";
    })
    .map(course => ({
      kind: "course",
      serviceId,
      id: course.id,
      at: course.from.getTime(),
      subject: course.subject,
      canceled: course.status === "canceled",
      until: course.to.getTime(),
    }));
}

export function unseenNews(
  serviceId: string,
  known: ReadonlyMap<string, News>,
  after: readonly News[]
): Change[] {
  return after
    .filter(item => !item.read && !known.has(item.id))
    .map(item => ({
      kind: "news",
      serviceId,
      id: item.id,
      at: item.date.getTime(),
      title: item.title ?? item.author,
    }));
}
