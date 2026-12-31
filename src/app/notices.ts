import { and, eq, gte, isNull, lt, ne, or } from "drizzle-orm";

import { db } from "@/database";
import type { Db } from "@/database/client";
import {
  accounts,
  courses,
  homework,
  services,
  subjects,
  syncState,
} from "@/database/schema";
import { dateFormats } from "@/hooks/useFormats";
import { type Jump, jumpOf } from "@/hooks/useJump";
import i18n from "@/lib/i18n";
import { log } from "@/lib/log";
import { notify } from "@/lib/notify";
import { minutesOf } from "@/lib/timetable";
import { addDays, startOfDay } from "@/lib/week";
import type { Change } from "@/services/changes";
import { useSettingsStore } from "@/stores/settings";

const SETTINGS = {
  grade: "notifyGrades",
  course: "notifyCourses",
  news: "notifyNews",
} as const;

const PATHS = {
  grade: "/notes",
  course: "/cours",
  news: "/actualites",
} as const;

const MORNING = { from: 5, to: 12 };

export interface NoticeAccount {
  id: string;
  modules: readonly { id: string }[];
}

export interface NoticeTarget {
  accountId: string;
  path: string;
  jump?: Jump;
}

interface Notice {
  title: string;
  body?: string;
  path: string;
  jump?: Jump;
}

const held = new Map<string, Change[]>();

export function targetOf(extra: unknown): NoticeTarget | undefined {
  if (
    typeof extra !== "object" ||
    extra === null ||
    !("accountId" in extra && typeof extra.accountId === "string") ||
    !("path" in extra && typeof extra.path === "string")
  ) {
    return undefined;
  }
  return {
    accountId: extra.accountId,
    path: extra.path,
    jump: jumpOf(extra),
  };
}

const sameCourse = (a: Change, b: Change) =>
  a.kind === "course" &&
  b.kind === "course" &&
  a.serviceId === b.serviceId &&
  a.subject === b.subject &&
  a.at === b.at;

const listed = (names: readonly string[]) => [...new Set(names)].join(", ");

async function subjectLabels(
  accountId: string,
  database: Db
): Promise<(serviceId: string, name: string) => string> {
  const rows = await database
    .select({
      serviceId: subjects.serviceId,
      name: subjects.name,
      displayName: subjects.displayName,
    })
    .from(subjects)
    .innerJoin(services, eq(services.id, subjects.serviceId))
    .where(eq(services.accountId, accountId));
  return (serviceId, name) =>
    rows.find(row => row.serviceId === serviceId && row.name === name)
      ?.displayName ?? name;
}

function describeOne(
  change: Change,
  label: string,
  now: Date
): Pick<Notice, "title" | "body"> {
  switch (change.kind) {
    case "grade":
      return {
        title: i18n.t("notices.grade", { subject: label }),
        body: change.title,
      };
    case "course": {
      const formats = dateFormats(i18n.language);
      const from = new Date(change.at);
      return {
        title: i18n.t(
          change.canceled ? "notices.courseCanceled" : "notices.courseChanged"
        ),
        body: i18n.t("notices.courseAt", {
          subject: label,
          day: formats.relativeDay(from, now),
          time: formats.time.format(from),
        }),
      };
    }
    case "news":
      return { title: i18n.t("notices.news"), body: label };
    default:
      return change satisfies never;
  }
}

function titleOfMany(kind: Change["kind"], changes: readonly Change[]): string {
  const count = changes.length;
  if (kind === "grade") {
    return i18n.t("notices.grades", { count });
  }
  if (kind === "news") {
    return i18n.t("notices.manyNews", { count });
  }
  const canceled = changes.filter(
    change => change.kind === "course" && change.canceled
  ).length;
  if (canceled === count) {
    return i18n.t("notices.coursesCanceled", { count });
  }
  return i18n.t(
    canceled === 0 ? "notices.coursesChanged" : "notices.coursesMixed",
    { count }
  );
}

function noticeOf(
  kind: Change["kind"],
  changes: readonly Change[],
  labelOf: (serviceId: string, name: string) => string,
  now: Date
): Notice {
  const path = PATHS[kind];
  const labels = changes.map(change =>
    change.kind === "news"
      ? change.title
      : labelOf(change.serviceId, change.subject)
  );
  const [only] = changes;
  if (only && changes.length === 1) {
    return {
      ...describeOne(only, labels[0] ?? "", now),
      path,
      jump: {
        serviceId: only.serviceId,
        id: only.id,
        at: only.at,
        periodId: only.kind === "grade" ? only.periodId : undefined,
      },
    };
  }
  return { title: titleOfMany(kind, changes), body: listed(labels), path };
}

async function send(
  accountId: string,
  { title, body, path, jump }: Notice,
  database: Db
): Promise<void> {
  const people = await database
    .select({ id: accounts.id, firstName: accounts.firstName })
    .from(accounts);
  const owner = people.find(person => person.id === accountId);
  if (!owner) {
    return;
  }
  const target: NoticeTarget = { accountId, path, jump };
  const sent = await notify(
    people.length > 1
      ? i18n.t("notices.named", { name: owner.firstName, title })
      : title,
    body || undefined,
    { ...target }
  );
  log(
    sent ? "info" : "warn",
    "notify",
    `Notification ${sent ? "envoyée" : "refusée par le système"} : ${path.slice(1)}`
  );
}

async function quietClasses(accountId: string, now: Date, database: Db) {
  if (!useSettingsStore.getState().quietDuringClasses) {
    return [];
  }
  const today = await coursesOf(accountId, startOfDay(now), database);
  return today.filter(({ from, to }) => from <= now && to > now);
}

export async function announce(
  accountId: string,
  changes: readonly Change[],
  now = new Date(),
  database: Db = db
): Promise<void> {
  const settings = useSettingsStore.getState();
  const waiting = [
    ...(held.get(accountId) ?? []).filter(
      old => !changes.some(change => sameCourse(old, change))
    ),
    ...changes,
  ].filter(
    change =>
      settings[SETTINGS[change.kind]] &&
      (change.kind !== "course" || change.until > now.getTime())
  );
  held.delete(accountId);
  if (waiting.length === 0) {
    return;
  }
  const classes = await quietClasses(accountId, now, database);
  const mustWait = (change: Change) =>
    classes.some(
      ({ from }) => change.kind !== "course" || from.getTime() < change.at
    );
  const ready = waiting.filter(change => !mustWait(change));
  if (ready.length < waiting.length) {
    held.set(accountId, [
      ...(held.get(accountId) ?? []),
      ...waiting.filter(mustWait),
    ]);
  }
  if (ready.length === 0) {
    return;
  }
  const labelOf = await subjectLabels(accountId, database);
  for (const kind of ["course", "grade", "news"] as const) {
    const same = ready.filter(change => change.kind === kind);
    if (same.length > 0) {
      await send(accountId, noticeOf(kind, same, labelOf, now), database);
    }
  }
}

function homeworkDue(accountId: string, day: Date, database: Db) {
  return database
    .select({
      serviceId: homework.serviceId,
      id: homework.id,
      subject: homework.subject,
      dueAt: homework.dueAt,
    })
    .from(homework)
    .innerJoin(services, eq(services.id, homework.serviceId))
    .where(
      and(
        eq(services.accountId, accountId),
        eq(homework.done, false),
        gte(homework.dueAt, day),
        lt(homework.dueAt, addDays(day, 1))
      )
    )
    .orderBy(homework.dueAt);
}

function coursesOf(accountId: string, day: Date, database: Db) {
  return database
    .select({
      from: courses.from,
      to: courses.to,
      lastSync: syncState.lastSync,
    })
    .from(courses)
    .innerJoin(services, eq(services.id, courses.serviceId))
    .leftJoin(
      syncState,
      and(
        eq(syncState.serviceId, courses.serviceId),
        eq(syncState.capability, "TIMETABLE")
      )
    )
    .where(
      and(
        eq(services.accountId, accountId),
        eq(services.hidden, false),
        ne(services.kind, "ical"),
        gte(courses.from, day),
        lt(courses.from, addDays(day, 1)),
        or(isNull(courses.status), ne(courses.status, "canceled"))
      )
    )
    .orderBy(courses.from);
}

function isReminderTime(now: Date): boolean {
  const [hours = 0, minutes = 0] = useSettingsStore
    .getState()
    .homeworkReminderTime.split(":")
    .map(Number);
  return minutesOf(now) >= hours * 60 + minutes;
}

async function remindHomework(
  accountId: string,
  now: Date,
  database: Db
): Promise<void> {
  const today = startOfDay(now);
  const due = await homeworkDue(accountId, addDays(today, 1), database);
  const [only] = due;
  if (
    !only ||
    !useSettingsStore
      .getState()
      .claimNotice(accountId, "homework", today.getTime())
  ) {
    return;
  }
  const labelOf = await subjectLabels(accountId, database);
  await send(
    accountId,
    {
      title: i18n.t("notices.homework", { count: due.length }),
      body: listed(due.map(item => labelOf(item.serviceId, item.subject))),
      path: "/taches",
      jump:
        due.length === 1
          ? {
              serviceId: only.serviceId,
              id: only.id,
              at: only.dueAt.getTime(),
            }
          : undefined,
    },
    database
  );
}

async function summarizeMorning(
  accountId: string,
  withHomework: boolean,
  now: Date,
  database: Db
): Promise<void> {
  const today = startOfDay(now);
  const list = await coursesOf(accountId, today, database);
  const [first] = list;
  if (
    !first ||
    first.from <= now ||
    list.some(({ lastSync }) => !lastSync || lastSync < today)
  ) {
    return;
  }
  const due = withHomework
    ? (await homeworkDue(accountId, today, database)).length
    : 0;
  if (
    !useSettingsStore
      .getState()
      .claimNotice(accountId, "morning", today.getTime())
  ) {
    return;
  }
  const start = i18n.t("notices.firstCourse", {
    time: dateFormats(i18n.language).time.format(first.from),
  });
  await send(
    accountId,
    {
      title: i18n.t("notices.morning", { count: list.length }),
      body:
        due > 0
          ? `${start} · ${i18n.t("notices.dueToday", { count: due })}`
          : start,
      path: "/cours",
    },
    database
  );
}

export async function checkNotices(
  { id, modules }: NoticeAccount,
  now = new Date(),
  database: Db = db
): Promise<void> {
  await announce(id, [], now, database);
  const { notifyHomework, notifyMorning } = useSettingsStore.getState();
  const shows = (module: string) => modules.some(item => item.id === module);
  const reminding = notifyHomework && shows("taches") && isReminderTime(now);
  const morning =
    notifyMorning &&
    shows("cours") &&
    now.getHours() >= MORNING.from &&
    now.getHours() < MORNING.to;
  if (
    (!reminding && !morning) ||
    (await quietClasses(id, now, database)).length > 0
  ) {
    return;
  }
  if (reminding) {
    await remindHomework(id, now, database);
  }
  if (morning) {
    await summarizeMorning(id, shows("taches"), now, database);
  }
}
