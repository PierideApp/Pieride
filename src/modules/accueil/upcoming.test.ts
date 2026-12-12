import { describe, expect, it } from "vitest";

import type { CourseView } from "@/hooks/useTimetable";
import { startOfDay } from "@/lib/week";

import { dayCourses, todayRemaining } from "./upcoming";

// Mercredi 28 octobre 2026.
const today = startOfDay(new Date(2026, 9, 28, 10, 30));
const now = new Date(2026, 9, 28, 10, 30);
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 9, day, hour, minute);

const look = { serviceId: "s1", color: "#123456", emoji: "📐" };
const course = (id: string, extra: Partial<CourseView>): CourseView => ({
  ...look,
  id,
  service: "pronote",
  subject: "MATHS",
  label: "Maths",
  from: at(28, 10),
  to: at(28, 11),
  ...extra,
});

describe("todayRemaining / dayCourses", () => {
  it("montre un événement iCal activé parmi les cours restants du jour", () => {
    const courses = [
      course("maths", { from: at(28, 8), to: at(28, 9) }),
      course("piscine", {
        service: "ical",
        serviceId: "cal",
        subject: "Piscine nath",
        label: "Piscine nath",
        calendarName: "Week-end",
        from: at(28, 12),
        to: at(28, 13),
      }),
      course("anglais", { from: at(28, 14), to: at(28, 15) }),
    ];
    expect(todayRemaining(courses, today, now).map(item => item.id)).toEqual([
      "piscine",
      "anglais",
    ]);
  });

  it("montre un événement iCal le lendemain, dans l'aperçu du prochain jour", () => {
    const courses = [
      course("piscine", {
        service: "ical",
        serviceId: "cal",
        subject: "Piscine nath",
        label: "Piscine nath",
        from: at(29, 12),
        to: at(29, 13),
      }),
      course("maths-demain", { from: at(29, 8), to: at(29, 9) }),
    ];
    expect(dayCourses(courses, at(29, 0)).map(item => item.id)).toEqual([
      "piscine",
      "maths-demain",
    ]);
    expect(dayCourses(courses, today)).toEqual([]);
  });
});
