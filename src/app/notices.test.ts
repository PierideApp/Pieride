import { beforeEach, describe, expect, it, vi } from "vitest";

import { createDb } from "@/database/client";
import { migrate } from "@/database/migrate";
import { nodeDriver } from "@/database/node-driver";
import {
  accounts,
  courses,
  homework,
  services,
  subjects,
  syncState,
} from "@/database/schema";
import { notify } from "@/lib/notify";
import type { Change } from "@/services/changes";
import { useSettingsStore } from "@/stores/settings";

import { announce, checkNotices, targetOf } from "./notices";

vi.mock("@/lib/notify", () => ({ notify: vi.fn(async () => true) }));

const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 9, day, hour, minute);
const ALL = ["cours", "taches", "notes", "actualites"].map(id => ({ id }));
const camille = { id: "camille", modules: ALL };

const grade = (id: string, subject = "MATHS"): Change => ({
  kind: "grade",
  serviceId: "s",
  id,
  at: at(20, 0).getTime(),
  periodId: "t1",
  subject,
  title: "Contrôle",
});
const change = (id: string, from: Date, canceled = true): Change => ({
  kind: "course",
  serviceId: "s",
  id,
  at: from.getTime(),
  until: from.getTime() + 60 * 60_000,
  subject: "MATHS",
  canceled,
});

const sent = () =>
  vi.mocked(notify).mock.calls.map(([title, body]) => ({ title, body }));

async function setup() {
  const driver = nodeDriver();
  await migrate(driver);
  const db = createDb(driver);
  await db
    .insert(accounts)
    .values({ id: "camille", firstName: "Camille", lastName: "Martin" });
  await db
    .insert(services)
    .values({ id: "s", accountId: "camille", kind: "mock" });
  await db
    .insert(subjects)
    .values({ serviceId: "s", name: "MATHS", displayName: "Maths" });
  const addCourse = (id: string, from: Date, to: Date, status?: "canceled") =>
    db
      .insert(courses)
      .values({ serviceId: "s", id, subject: "MATHS", from, to, status });
  const addCalendarEvent = async (
    id: string,
    from: Date,
    to: Date,
    hidden = false
  ) => {
    await db
      .insert(services)
      .values({ id, accountId: "camille", kind: "ical", hidden });
    await db
      .insert(courses)
      .values({ serviceId: id, id, subject: "Événement", from, to });
  };
  const addHomework = (id: string, dueAt: Date, done = false) =>
    db.insert(homework).values({
      serviceId: "s",
      id,
      subject: "MATHS",
      content: "",
      dueAt,
      done,
      attachments: [],
    });
  const synced = (lastSync: Date) =>
    db
      .insert(syncState)
      .values({ serviceId: "s", capability: "TIMETABLE", lastSync });
  return { db, addCourse, addCalendarEvent, addHomework, synced };
}

beforeEach(async () => {
  vi.mocked(notify).mockClear();
  useSettingsStore.setState({
    language: "fr",
    notifyGrades: true,
    notifyCourses: true,
    notifyNews: true,
    notifyHomework: true,
    notifyMorning: true,
    quietDuringClasses: true,
    homeworkReminderTime: "18:00",
    noticeDays: {},
  });
});

describe("announce", () => {
  it("annonce une note sans sa valeur et vise l'élément", async () => {
    const { db } = await setup();
    await announce("camille", [grade("n1")], at(26, 10), db);
    expect(vi.mocked(notify).mock.calls).toEqual([
      [
        "Nouvelle note en Maths",
        "Contrôle",
        {
          accountId: "camille",
          path: "/notes",
          jump: {
            serviceId: "s",
            id: "n1",
            at: at(20, 0).getTime(),
            periodId: "t1",
          },
        },
      ],
    ]);
  });

  it("regroupe par type et ouvre la page quand il y en a plusieurs", async () => {
    const { db } = await setup();
    await announce(
      "camille",
      [
        grade("n1"),
        grade("n2"),
        grade("n3", "SVT"),
        change("c1", at(27, 9)),
        change("c2", at(27, 10), false),
      ],
      at(26, 10),
      db
    );
    expect(sent()).toEqual([
      { title: "2 cours annulés ou modifiés", body: "Maths" },
      { title: "3 nouvelles notes", body: "Maths, SVT" },
    ]);
    expect(vi.mocked(notify).mock.calls[1]?.[2]).toMatchObject({
      path: "/notes",
      jump: undefined,
    });
  });

  it("dit le jour du cours annulé", async () => {
    const { db } = await setup();
    await announce("camille", [change("c", at(29, 9))], at(26, 10), db);
    expect(sent()).toEqual([
      { title: "Cours annulé", body: "Maths, jeudi à 9:00" },
    ]);
  });

  it("respecte les réglages et met le prénom avec plusieurs comptes", async () => {
    const { db } = await setup();
    await db
      .insert(accounts)
      .values({ id: "lou", firstName: "Lou", lastName: "Martin" });
    useSettingsStore.setState({ notifyCourses: false });
    await announce(
      "camille",
      [grade("n1"), change("c", at(27, 9))],
      at(26, 10),
      db
    );
    expect(sent().map(({ title }) => title)).toEqual([
      "Camille : Nouvelle note en Maths",
    ]);
  });

  it("attend la fin du cours, puis oublie les cours déjà passés", async () => {
    const { db, addCourse } = await setup();
    await addCourse("en-cours", at(26, 10), at(26, 12));
    await announce(
      "camille",
      [grade("n1"), change("c", at(26, 11))],
      at(26, 10, 30),
      db
    );
    await announce("camille", [grade("n2")], at(26, 11), db);
    expect(sent()).toEqual([]);

    await checkNotices(camille, at(26, 12), db);
    expect(sent().map(({ title }) => title)).toEqual(["2 nouvelles notes"]);
    await checkNotices(camille, at(26, 12, 1), db);
    expect(sent()).toHaveLength(1);
  });

  it("annonce à la fin du cours celui qui suit, s'il est annulé", async () => {
    const { db, addCourse } = await setup();
    await addCourse("en-cours", at(26, 9), at(26, 10));
    await addCourse("annule", at(26, 10), at(26, 11), "canceled");
    await announce(
      "camille",
      [change("annule", at(26, 10))],
      at(26, 9, 30),
      db
    );
    expect(sent()).toEqual([]);

    await checkNotices(camille, at(26, 10), db);
    expect(sent()).toMatchObject([{ title: "Cours annulé" }]);
  });

  it("annonce au changement de cours la salle du suivant, et garde le reste", async () => {
    const { db, addCourse } = await setup();
    await addCourse("en-cours", at(26, 9), at(26, 10));
    await addCourse("suivant", at(26, 10), at(26, 11));
    await announce(
      "camille",
      [change("suivant", at(26, 10), false), grade("n1")],
      at(26, 9, 30),
      db
    );
    await checkNotices(camille, at(26, 9, 59), db);
    expect(sent()).toEqual([]);

    await checkNotices(camille, at(26, 10), db);
    await checkNotices(camille, at(26, 10, 1), db);
    expect(sent().map(({ title }) => title)).toEqual(["Cours modifié"]);

    await checkNotices(camille, at(26, 11), db);
    expect(sent().map(({ title }) => title)).toEqual([
      "Cours modifié",
      "Nouvelle note en Maths",
    ]);
  });

  it("ne compte qu'une fois un cours changé deux fois pendant l'attente", async () => {
    const { db, addCourse } = await setup();
    await addCourse("en-cours", at(26, 8), at(26, 10));
    await announce(
      "camille",
      [change("a", at(26, 14), false), change("autre", at(26, 15))],
      at(26, 8),
      db
    );
    await announce("camille", [change("b", at(26, 14))], at(26, 9), db);
    await checkNotices(camille, at(26, 10), db);
    expect(sent()).toMatchObject([{ title: "2 cours annulés" }]);
  });

  it("n'attend pas la fin d'un événement iCal", async () => {
    const { db, addCalendarEvent } = await setup();
    await addCalendarEvent("voyage", at(26, 0), at(27, 0));
    await announce("camille", [grade("n1")], at(26, 10, 30), db);
    expect(sent()).toHaveLength(1);
  });

  it("n'attend pas la fin d'un cours annulé", async () => {
    const { db, addCourse } = await setup();
    await addCourse("annule", at(26, 10), at(26, 12), "canceled");
    await announce("camille", [grade("n1")], at(26, 10, 30), db);
    expect(sent()).toHaveLength(1);
  });
});

describe("rappel des tâches", () => {
  it("compte la veille, à l'heure choisie, une seule fois, ce qui n'est pas fait", async () => {
    const { db, addHomework } = await setup();
    await addHomework("t1", at(27, 8));
    await addHomework("t2", at(27, 10));
    await addHomework("faite", at(27, 8), true);
    await addHomework("plus-tard", at(28, 8));
    await checkNotices(camille, at(26, 17, 59), db);
    expect(sent()).toEqual([]);

    await checkNotices(camille, at(26, 18), db);
    await checkNotices(camille, at(26, 21), db);
    expect(sent()).toEqual([
      { title: "2 tâches à rendre demain", body: "Maths" },
    ]);

    await checkNotices(camille, at(27, 18), db);
    expect(sent()[1]?.title).toBe("1 tâche à rendre demain");
    expect(vi.mocked(notify).mock.calls[1]?.[2]).toMatchObject({
      path: "/taches",
      jump: { id: "plus-tard" },
    });
  });

  it("attend la fin du cours, sauf si le silence est coupé", async () => {
    const { db, addCourse, addHomework } = await setup();
    await addCourse("en-cours", at(26, 18), at(26, 19));
    await addHomework("t1", at(27, 8));
    await checkNotices(camille, at(26, 18, 30), db);
    expect(sent()).toEqual([]);

    useSettingsStore.setState({ quietDuringClasses: false });
    await checkNotices(camille, at(26, 18, 31), db);
    expect(sent()).toHaveLength(1);
  });

  it("n'envoie rien quand Tâches est masqué, même si Cours est affiché", async () => {
    const { db, addHomework } = await setup();
    await addHomework("t1", at(27, 8));
    await checkNotices(
      { id: "camille", modules: [{ id: "cours" }] },
      at(26, 19),
      db
    );
    expect(sent()).toEqual([]);
  });
});

describe("résumé du matin", () => {
  it("part une fois, avant le premier cours, après une synchro du jour", async () => {
    const { db, addCourse, addHomework, synced } = await setup();
    await addCourse("annule", at(26, 8), at(26, 9), "canceled");
    await addCourse("premier", at(26, 9), at(26, 10));
    await addCourse("second", at(26, 10), at(26, 11));
    await addHomework("t1", at(26, 9));
    await synced(at(25, 22));
    await checkNotices(camille, at(26, 7), db);
    expect(sent()).toEqual([]);

    await db.update(syncState).set({ lastSync: at(26, 7) });
    await checkNotices(camille, at(26, 4), db);
    expect(sent()).toEqual([]);
    await checkNotices(
      { id: "camille", modules: [{ id: "taches" }] },
      at(26, 7),
      db
    );
    expect(sent()).toEqual([]);
    await checkNotices(camille, at(26, 7, 1), db);
    await checkNotices(camille, at(26, 7, 2), db);
    expect(sent()).toEqual([
      {
        title: "2 cours aujourd'hui",
        body: "Le premier à 9:00 · 1 tâche à rendre",
      },
    ]);
  });

  it("ignore les calendriers iCal, même masqués et plus synchronisés", async () => {
    const { db, addCourse, addCalendarEvent, synced } = await setup();
    await addCourse("premier", at(26, 9), at(26, 10));
    await addCalendarEvent("anniversaire", at(26, 0), at(26, 0));
    await addCalendarEvent("piscine", at(26, 18), at(26, 19), true);
    await synced(at(26, 7));
    await checkNotices(camille, at(26, 7, 1), db);
    expect(sent()).toEqual([
      { title: "1 cours aujourd'hui", body: "Le premier à 9:00" },
    ]);
  });

  it("n'arrive pas une fois le premier cours commencé", async () => {
    const { db, addCourse, synced } = await setup();
    await addCourse("premier", at(26, 8), at(26, 9));
    await addCourse("second", at(26, 11), at(26, 12));
    await synced(at(26, 9));
    await checkNotices(camille, at(26, 9, 30), db);
    expect(sent()).toEqual([]);
  });
});

describe("targetOf", () => {
  it("relit la cible d'un clic et refuse le reste", () => {
    const jump = { serviceId: "s", id: "n1", at: 1 };
    expect(
      targetOf({ accountId: "camille", path: "/notes", jump })
    ).toMatchObject({ accountId: "camille", path: "/notes", jump });
    expect(targetOf({ path: "/notes" })).toBeUndefined();
    expect(targetOf(undefined)).toBeUndefined();
  });
});
