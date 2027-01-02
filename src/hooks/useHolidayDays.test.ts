// Jours de congés lus dans la base : un jour est un congé si le service l'a marqué
// comme tel pendant la synchro, jamais d'après un calendrier en dur.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { createDb } from "@/database/client";
import { migrate } from "@/database/migrate";
import { nodeDriver } from "@/database/node-driver";
import { accounts, holidayDays, services } from "@/database/schema";

import { isHolidayDay, isHolidayWeek, loadHolidayDays } from "./useHolidayDays";

const at = (day: number) => new Date(2026, 11, day);

describe("isHolidayDay", () => {
  it("reconnaît un jour de congés", () => {
    expect(isHolidayDay(at(21), [at(21), at(22)])).toBe(true);
    expect(isHolidayDay(at(23), [at(21), at(22)])).toBe(false);
    expect(isHolidayDay(at(21), [])).toBe(false);
  });

  it("compare le jour, pas l'heure", () => {
    expect(isHolidayDay(new Date(2026, 11, 21, 15, 30), [at(21)])).toBe(true);
  });
});

describe("isHolidayWeek", () => {
  const week = [21, 22, 23, 24, 25].map(at);
  const holidays = week;

  it("vrai quand chaque jour d'école affiché est un congé", () => {
    expect(isHolidayWeek(week, holidays)).toBe(true);
  });

  it("faux quand un seul jour d'école n'est pas un congé", () => {
    expect(isHolidayWeek(week, [21, 22, 23, 24].map(at))).toBe(false);
  });

  it("faux sans jour affiché, faux sans congé", () => {
    expect(isHolidayWeek([], holidays)).toBe(false);
    expect(isHolidayWeek(week, [])).toBe(false);
  });

  it("ignore le week-end, jamais un congé", () => {
    // Semaine 52 avec le week-end affiché : samedi et dimanche ne sont pas
    // des congés ÉcoleDirecte, ils ne doivent pas empêcher la carte congés.
    const withWeekend = [...week, at(26), at(27)];
    expect(isHolidayWeek(withWeekend, holidays)).toBe(true);
  });
});

describe("loadHolidayDays", () => {
  async function setup() {
    const driver = nodeDriver();
    await migrate(driver);
    const db = createDb(driver);
    await db.insert(accounts).values([
      { id: "camille", firstName: "Camille", lastName: "Test" },
      { id: "autre", firstName: "Autre", lastName: "Test" },
    ]);
    await db.insert(services).values([
      { id: "ed-1", accountId: "camille", kind: "ecoledirecte" },
      { id: "ed-2", accountId: "autre", kind: "ecoledirecte" },
    ]);
    await db.insert(holidayDays).values([
      { serviceId: "ed-1", day: at(21) },
      { serviceId: "ed-1", day: at(22) },
      { serviceId: "ed-1", day: at(28) },
      { serviceId: "ed-2", day: at(21) },
    ]);
    return db;
  }

  it("donne les jours de congés du compte dans la semaine, dans l'ordre", async () => {
    const db = await setup();
    await expect(
      loadHolidayDays(db, "camille", at(21), at(28))
    ).resolves.toEqual([at(21), at(22)]);
  });

  it("ignore les jours hors semaine et ceux d'un autre compte", async () => {
    const db = await setup();
    await expect(
      loadHolidayDays(db, "camille", at(28), new Date(2027, 0, 4))
    ).resolves.toEqual([at(28)]);
    await expect(loadHolidayDays(db, "autre", at(21), at(28))).resolves.toEqual(
      [at(21)]
    );
  });

  it("ignore les congés d'un service masqué", async () => {
    const db = await setup();
    await db
      .update(services)
      .set({ hidden: true })
      .where(eq(services.id, "ed-1"));
    await expect(
      loadHolidayDays(db, "camille", at(21), at(28))
    ).resolves.toEqual([]);
  });

  it("donne une liste vide sans congé", async () => {
    const db = await setup();
    await expect(
      loadHolidayDays(db, "camille", at(14), at(21))
    ).resolves.toEqual([]);
  });
});
