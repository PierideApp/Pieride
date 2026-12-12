// Vue semaine (maquette 03-cours/01-semaine, `week_grid`) : une colonne par jour, les cours à
// leur heure, côte à côte quand ils se chevauchent, la pause de midi et l'heure actuelle. La
// grille occupe toute la hauteur ; les positions sont en minutes depuis sa première heure.
import { Cutlery, Sun } from "@getpapillon/papicons";
import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";

import { Card } from "@/components/Card/Card";
import { EmptyState } from "@/components/EmptyState/EmptyState";
import { Spinner } from "@/components/Spinner/Spinner";
import { useDateFormats } from "@/hooks/useFormats";
import type { CourseView } from "@/hooks/useTimetable";
import { subjectStyle } from "@/lib/subjects";
import {
  endsAtMidnight,
  hourRange,
  minutesOf,
  multiDaySegmentIds,
  placeDay,
  startsAtMidnight,
  withBreaks,
} from "@/lib/timetable";
import { sameDay } from "@/lib/week";
import { useSettingsStore } from "@/stores/settings";

import styles from "./cours.module.scss";
import { CourseCard } from "./CourseCard";

export function WeekView({
  days,
  courses,
  waiting,
  now,
  selected,
  onOpen,
  onPickDay,
}: {
  days: readonly Date[];
  courses: readonly CourseView[];
  /** Pas de cours, mais ils sont en route (synchro, semaine demandée) : on attend. */
  waiting: boolean;
  now: Date;
  /** Le cours dont le détail est ouvert. */
  selected: string | null;
  onOpen: (course: CourseView) => void;
  /** Clic sur l'en-tête d'un jour : sa vue jour. */
  onPickDay: (day: Date) => void;
}) {
  const { t } = useTranslation();
  const showNowLine = useSettingsStore(state => state.showNowLine);
  const showBreaks = useSettingsStore(state => state.showBreaks);
  const formats = useDateFormats();
  // Les journées entières ne vont pas dans la grille : elles sont dans le bandeau au-dessus.
  // Les événements qui s'étalent sur plusieurs jours, eux, restent dans la grille : leurs
  // lignes découpées par jour sont des barres verticales, une par jour, à leurs heures
  // (samedi 14:00 → minuit, dimanche 0:00 → 10:00). Conséquence acceptée : la plage horaire
  // s'élargit jusqu'à minuit quand un tel événement est dans la semaine affichée.
  const timed = courses.filter(
    course => !course.allDay && days.some(day => sameDay(course.from, day))
  );
  const allDay = courses.filter(
    course => course.allDay && days.some(day => sameDay(course.from, day))
  );
  // Les segments d'un événement multi-jours, pour leurs pastilles « → Se poursuit le
  // lendemain » / « ↩ Suite de la veille » sur la carte (voir plus bas).
  const multiDay = multiDaySegmentIds(
    timed.filter(course => course.service === "ical")
  );
  const grid = timed;
  // Le bandeau au-dessus de la grille ne contient que les journées entières.
  const hasBanner = allDay.length > 0;
  const range = hourRange(grid);
  const hours = range.last - range.first;
  const top = (minutes: number) => minutes - range.first * 60;
  const nowTop = top(minutesOf(now));
  const nowShown =
    showNowLine &&
    nowTop >= 0 &&
    nowTop <= hours * 60 &&
    days.some(day => sameDay(day, now));

  return (
    <div className={styles.week} style={{ "--hours": hours }}>
      <div className={styles.weekHead}>
        {days.map(day => (
          <button
            key={day.getTime()}
            type="button"
            className={styles.weekDay}
            data-today={sameDay(day, now) || undefined}
            aria-label={formats.longDate.format(day)}
            onClick={() => onPickDay(day)}
          >
            <span>{formats.shortWeekday.format(day)}</span>
            <strong>{day.getDate()}</strong>
          </button>
        ))}
      </div>
      {hasBanner && (
        <div
          className={styles.allDay}
          style={{ "--days": days.length } as CSSProperties}
        >
          {days.map((day, index) => {
            const events = allDay.filter(event => sameDay(event.from, day));
            return (
              <div
                key={day.getTime()}
                className={styles.allDayCell}
                style={{ gridColumn: index + 1 }}
              >
                {events.map(event => (
                  <button
                    key={event.id}
                    type="button"
                    className={styles.allDayEvent}
                    style={subjectStyle(event.color)}
                    title={event.label}
                    onClick={() => onOpen(event)}
                  >
                    <span className={styles.allDayLabel}>{event.label}</span>
                  </button>
                ))}
              </div>
            );
          })}
        </div>
      )}
      <div className={styles.weekBody}>
        <div className={styles.hours} aria-hidden="true">
          {Array.from({ length: hours + 1 }, (_, index) => (
            <div
              key={index}
              className={styles.hour}
              style={{ "--from": index * 60 }}
            >
              <span>
                {formats.time.format(new Date(2000, 0, 1, range.first + index))}
              </span>
            </div>
          ))}
          {nowShown && (
            <span className={styles.nowLabel} style={{ "--from": nowTop }}>
              {formats.time.format(now)}
            </span>
          )}
        </div>
        {days.map(day => {
          const dayCourses = grid.filter(course => sameDay(course.from, day));
          return (
            <ol
              key={day.getTime()}
              className={styles.dayColumn}
              aria-label={formats.longDate.format(day)}
            >
              {showBreaks &&
                withBreaks(dayCourses).map(
                  entry =>
                    entry.kind === "break" &&
                    entry.lunch && (
                      <li
                        key={`midi-${entry.from.getTime()}`}
                        className={styles.lunchBand}
                        style={{
                          "--from": top(minutesOf(entry.from)),
                          "--to": top(minutesOf(entry.to)),
                        }}
                      >
                        <Cutlery size={16} aria-hidden="true" />
                        <span className={styles.visuallyHidden}>
                          {t("cours.lunch")}
                        </span>
                      </li>
                    )
                )}
              {placeDay(dayCourses).map(placed => {
                // Segment d'un événement multi-jours : pastille « → » s'il se poursuit
                // le lendemain (fin à minuit), « ↩ » si c'est la suite de la veille
                // (début à minuit). Le titre complet est au survol (`title` sur la carte).
                const isMultiDay = multiDay.has(placed.item.id);
                return (
                  <li
                    key={placed.item.id}
                    className={styles.slot}
                    style={{
                      "--from": top(placed.start),
                      "--to": top(placed.end),
                      "--column": placed.column,
                      "--columns": placed.columns,
                    }}
                  >
                    <CourseCard
                      course={placed.item}
                      variant="compact"
                      selected={selected === placed.item.id}
                      onOpen={onOpen}
                      badge={
                        isMultiDay ? (
                          <>
                            {endsAtMidnight(
                              placed.item.from,
                              placed.item.to
                            ) && (
                              <span
                                className={styles.status}
                                title={t("cours.continuesNextDay")}
                              >
                                →
                              </span>
                            )}
                            {startsAtMidnight(placed.item.from) && (
                              <span
                                className={styles.status}
                                title={t("cours.continuedFromPreviousDay")}
                              >
                                ↩
                              </span>
                            )}
                          </>
                        ) : undefined
                      }
                    >
                      <span className={styles.visuallyHidden}>
                        {t("cours.time", {
                          from: formats.time.format(placed.item.from),
                          to: formats.time.format(placed.item.to),
                        })}
                      </span>
                    </CourseCard>
                  </li>
                );
              })}
              {nowShown && sameDay(day, now) && (
                <li
                  className={styles.nowLine}
                  style={{ "--from": nowTop }}
                  aria-hidden="true"
                />
              )}
            </ol>
          );
        })}
        {grid.length === 0 && !hasBanner && (
          <div className={styles.weekEmpty}>
            {waiting ? (
              <Spinner size="large" label={t("app.loading")} fill />
            ) : (
              <Card className={styles.weekEmptyCard}>
                <EmptyState
                  icon={Sun}
                  title={t("cours.empty.title")}
                  text={t("cours.empty.text")}
                />
              </Card>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
