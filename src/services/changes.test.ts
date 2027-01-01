import { describe, expect, it } from "vitest";

import { changedCourses, newGrades, unseenNews } from "./changes";
import type { Course, Grade, News } from "./shared/models";

const NOW = new Date(2026, 9, 26, 10);
const at = (day: number, hour: number) => new Date(2026, 9, day, hour);

const grade = (id: string, title: string, date = at(20, 0)): Grade => ({
  id,
  subject: "Maths",
  subjectId: `service-${id}`,
  periodId: "t1",
  title,
  date,
  value: 15,
  outOf: 20,
  coefficient: 1,
  bonus: false,
  optional: false,
});

const course = (
  id: string,
  from: Date,
  change: Partial<Course> = {}
): Course => ({
  id,
  subject: "Maths",
  from,
  to: from,
  room: "B12",
  teacher: "M. Bernard",
  ...change,
});

const news = (id: string, change: Partial<News> = {}): News => ({
  id,
  kind: "information",
  author: "Direction",
  date: at(20, 8),
  content: "",
  read: false,
  needsAcknowledgement: false,
  acknowledged: false,
  attachments: [],
  ...change,
});

const ids = (changes: readonly { id: string }[]) =>
  changes.map(change => change.id);

describe("newGrades", () => {
  it("reconnaît la même note quand PRONOTE change son identifiant", () => {
    expect(
      newGrades("s", [grade("a", "Contrôle")], [grade("b", "Contrôle")])
    ).toEqual([]);
  });

  it("trouve la deuxième note sans titre du même jour", () => {
    expect(
      ids(newGrades("s", [grade("a", "")], [grade("b", ""), grade("c", "")]))
    ).toEqual(["c"]);
  });

  it("distingue deux notes de même titre à des dates différentes", () => {
    expect(
      ids(
        newGrades(
          "s",
          [grade("a", "DM")],
          [grade("a", "DM"), grade("b", "DM", at(21, 0))]
        )
      )
    ).toEqual(["b"]);
  });
});

describe("changedCourses", () => {
  const changed = (before: Course[], after: Course[]) =>
    changedCourses("s", before, after, NOW);

  it("ne signale rien quand seul l'identifiant change", () => {
    expect(changed([course("a", at(27, 9))], [course("b", at(27, 9))])).toEqual(
      []
    );
  });

  it("signale l'annulation, le changement de salle et d'enseignant", () => {
    const before = [9, 10, 11].map(hour => course(`${hour}`, at(27, hour)));
    const after = [
      course("9", at(27, 9), { status: "canceled", to: at(27, 10) }),
      course("10", at(27, 10), { room: "C03" }),
      course("11", at(27, 11), { teacher: "Mme Roux" }),
    ];
    expect(changed(before, after)).toMatchObject([
      { id: "9", canceled: true, until: at(27, 10).getTime() },
      { id: "10", canceled: false },
      { id: "11", canceled: false },
    ]);
  });

  it("n'annonce qu'une fois un cours annulé dont la salle est retirée", () => {
    expect(
      changed(
        [course("a", at(27, 9), { status: "canceled" })],
        [course("a", at(27, 9), { status: "canceled", room: undefined })]
      )
    ).toEqual([]);
  });

  it.each([undefined, "edited", "online"] as const)(
    "ne prend pas une évaluation ajoutée pour un cours modifié (%s)",
    status => {
      const before = [course("a", at(27, 9), { status })];
      const after = [course("a", at(27, 9), { status: "evaluated" })];
      expect(changed(before, after)).toEqual([]);
      expect(
        changed(
          before,
          after.map(item => ({ ...item, room: "C03" }))
        )
      ).toHaveLength(1);
    }
  );

  it("ne signale pas une évaluation retirée, mais un cours rétabli ou de retour en salle", () => {
    const from = (status: Course["status"]) =>
      changed([course("a", at(27, 9), { status })], [course("a", at(27, 9))]);
    expect(from("evaluated")).toEqual([]);
    expect(from("canceled")).toHaveLength(1);
    expect(from("online")).toHaveLength(1);
  });

  it("ignore un cours déjà commencé", () => {
    expect(
      changed(
        [course("a", at(26, 9))],
        [course("a", at(26, 9), { status: "canceled" })]
      )
    ).toEqual([]);
  });

  it("dans une semaine inconnue, ne signale que les cours annulés ou modifiés", () => {
    expect(
      ids(
        changed(
          [],
          [
            course("normal", at(27, 8)),
            course("annule", at(27, 9), { status: "canceled" }),
            course("modifie", at(27, 10), { status: "edited" }),
            course("evalue", at(27, 11), { status: "evaluated" }),
          ]
        )
      )
    ).toEqual(["annule", "modifie"]);
  });
});

describe("unseenNews", () => {
  it("ignore les actualités connues ou déjà lues chez le service", () => {
    const known = new Map([["connue", news("connue")]]);
    expect(
      unseenNews("s", known, [
        news("connue"),
        news("lue", { read: true }),
        news("titre", { title: "Réunion" }),
        news("sans-titre"),
      ])
    ).toMatchObject([
      { id: "titre", title: "Réunion" },
      { id: "sans-titre", title: "Direction" },
    ]);
  });
});
