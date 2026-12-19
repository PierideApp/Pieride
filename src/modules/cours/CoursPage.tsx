// Cours (maquettes 03-cours) : l'emploi du temps de la semaine ou d'un jour, et le détail
// d'un cours dans le panneau de droite. Une autre semaine que celle de la synchro est demandée
// au service à la première visite (hooks/useWeekData).
import { Calendar, Gears, Plus } from "@getpapillon/papicons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router";

import { AddCalendarDialog } from "@/app/settings/AddCalendarDialog";
import { DateNav } from "@/components/DateNav/DateNav";
import { EmptyState } from "@/components/EmptyState/EmptyState";
import { Menu, type MenuItem } from "@/components/Menu/Menu";
import { Page } from "@/components/Page/Page";
import { Segmented } from "@/components/Segmented/Segmented";
import { Spinner } from "@/components/Spinner/Spinner";
import { SubjectEmoji } from "@/components/SubjectEmoji/SubjectEmoji";
import { type AccountService, useAccounts } from "@/hooks/useAccounts";
import { capitalize, useDateFormats } from "@/hooks/useFormats";
import { useHolidayDays } from "@/hooks/useHolidayDays";
import { useJump } from "@/hooks/useJump";
import { useNow } from "@/hooks/useNow";
import { type CourseView, useTimetable } from "@/hooks/useTimetable";
import {
  addDays,
  displayedToday,
  isoWeek,
  isWeekend,
  shiftDay,
  weekDays,
  weekStart,
} from "@/lib/week";
import type { ModulePageProps } from "@/modules/registry";
import { accountManager } from "@/services";
import { SERVICE_GROUPS } from "@/services/shared/plugin";
import { useAccountStore } from "@/stores/accounts";
import { type DetailContent, useDetailStore } from "@/stores/detail";
import { useSettingsStore } from "@/stores/settings";
import { useSettingsDialog } from "@/stores/settingsDialog";
import { useSyncStore } from "@/stores/sync";

import { calendarMenuEntry } from "./calendarMenu";
import { CourseDetail } from "./CourseDetail";
import { DayView } from "./DayView";
import { WeekView } from "./WeekView";

type View = "week" | "day";

export function CoursPage({ module }: ModulePageProps) {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const accountId =
    useAccountStore(state => state.currentAccountId) ?? undefined;
  const weekend = useSettingsStore(state => state.showWeekend);
  const setPreference = useSettingsStore(state => state.setPreference);
  const showSettings = useSettingsDialog(state => state.show);
  const reload = useSyncStore(state => state.reload);
  const accounts = useAccounts();
  const openDetail = useDetailStore(state => state.open);
  const detailOpen = useDetailStore(state => state.content !== null);
  const formats = useDateFormats();
  const now = useNow();
  const home = displayedToday(now, weekend);
  const [view, setView] = useState<View>("week");
  const [date, setDate] = useState(home);
  const [selected, setSelected] = useState<string | null>(null);
  const [addingCalendar, setAddingCalendar] = useState(false);
  const timetable = useTimetable(accountId, date);
  const holidays = useHolidayDays(accountId, date);

  // Le week-end s'affiche quand un calendrier y a un événement, même si le réglage le masque.
  const hasWeekendEvent =
    timetable.status === "ready" &&
    timetable.data.some(
      course =>
        course.service === "ical" &&
        isWeekend(course.from) &&
        weekStart(course.from).getTime() === weekStart(date).getTime()
    );
  const shownWeekend = weekend || hasWeekendEvent;
  const currentAccount =
    accounts.status === "ready"
      ? accounts.data.find(candidate => candidate.id === accountId)
      : undefined;
  const calendars = (currentAccount?.services ?? []).filter(
    service =>
      SERVICE_GROUPS[service.kind] === "school" ||
      SERVICE_GROUPS[service.kind] === "calendar"
  );
  // Groupes de la maquette : les comptes scolaires, puis les calendriers iCal.
  const school = calendars.filter(
    service => SERVICE_GROUPS[service.kind] === "school"
  );
  const icalCalendars = calendars.filter(service => service.kind === "ical");
  const calendarOption = (service: AccountService): MenuItem => {
    const entry = calendarMenuEntry(service);
    return {
      kind: "option",
      label: entry.label,
      hint: entry.hint,
      color: entry.color,
      checked: entry.checked,
      keepOpen: true,
      onSelect: () => {
        void accountManager
          .updateCalendar(service.id, { hidden: !service.hidden })
          .then(() => reload());
      },
    };
  };

  const week = view === "week";
  const detailOf = (course: CourseView): DetailContent => ({
    title: course.label,
    subtitle: course.allDay
      ? `${capitalize(formats.longDate.format(course.from), formats.locale)} · ${t("cours.allDay")}`
      : `${capitalize(formats.longDate.format(course.from), formats.locale)} · ${t(
          "cours.time",
          {
            from: formats.time.format(course.from),
            to: formats.time.format(course.to),
          }
        )}`,
    media: <SubjectEmoji emoji={course.emoji} color={course.color} size={48} />,
    body: <CourseDetail accountId={accountId} course={course} />,
  });
  const open = (course: CourseView) => {
    setSelected(course.id);
    openDetail(detailOf(course));
  };
  // Un cours choisi dans la palette : son jour, dans la vue en cours.
  useJump(
    timetable.status === "ready" ? timetable.data : [],
    !timetable.fetching,
    {
      aim: jump => {
        setDate(new Date(jump.at));
        setSelected(jump.id);
      },
      open: course => openDetail(detailOf(course)),
    }
  );

  const navigation = (
    <DateNav
      label={
        week
          ? t("cours.week")
          : capitalize(formats.weekday.format(date), formats.locale)
      }
      badge={week ? String(isoWeek(date)) : formats.shortDate.format(date)}
      onPrevious={() =>
        setDate(week ? addDays(date, -7) : shiftDay(date, -1, shownWeekend))
      }
      onNext={() =>
        setDate(week ? addDays(date, 7) : shiftDay(date, 1, shownWeekend))
      }
      onToday={() => setDate(home)}
    />
  );
  const actions = (
    <>
      <Menu
        label={t("cours.calendars")}
        items={[
          ...(school.length > 0
            ? ([
                { kind: "heading", label: t("cours.schoolAccounts") },
                ...school.map(calendarOption),
              ] satisfies MenuItem[])
            : []),
          ...(icalCalendars.length > 0
            ? ([
                { kind: "heading", label: t("cours.myCalendars") },
                ...icalCalendars.map(calendarOption),
              ] satisfies MenuItem[])
            : []),
          { kind: "heading", label: t("cours.inTimetable") },
          {
            kind: "option",
            label: t("cours.weekend"),
            icon: Calendar,
            checked: weekend,
            keepOpen: true,
            onSelect: () => setPreference("showWeekend", !weekend),
          },
          { kind: "separator" },
          {
            kind: "option",
            label: t("cours.addCalendar"),
            icon: Plus,
            onSelect: () => setAddingCalendar(true),
          },
          {
            kind: "option",
            label: t("cours.manageCalendars"),
            icon: Gears,
            onSelect: () =>
              showSettings(pathname, { section: "linkedAccounts" }),
          },
        ]}
      />
      <Segmented
        name="cours-view"
        label={t("cours.view")}
        value={view}
        options={[
          { value: "day", label: t("cours.day") },
          { value: "week", label: t("cours.week") },
        ]}
        onChange={setView}
      />
    </>
  );

  return (
    <>
      <Page
        title={t("modules.cours")}
        navigation={navigation}
        actions={actions}
        flat
      >
        {timetable.status === "error" ? (
          <EmptyState
            icon={module.icon}
            title={t("cours.error")}
            text={t("errors.database")}
          />
        ) : timetable.status === "loading" ? (
          <Spinner size="large" label={t("app.loading")} fill />
        ) : week ? (
          <WeekView
            days={weekDays(date, shownWeekend)}
            courses={timetable.data}
            holidays={holidays.status === "ready" ? holidays.data : []}
            waiting={
              (timetable.fetching || holidays.fetching) &&
              timetable.data.length === 0
            }
            now={now}
            selected={detailOpen ? selected : null}
            onOpen={open}
            onPickDay={day => {
              setDate(day);
              setView("day");
            }}
          />
        ) : (
          <DayView
            accountId={accountId}
            day={date}
            courses={timetable.data}
            holidays={holidays.status === "ready" ? holidays.data : []}
            waiting={
              (timetable.fetching || holidays.fetching) &&
              timetable.data.length === 0
            }
            now={now}
            selected={detailOpen ? selected : null}
            icon={module.icon}
            weekend={shownWeekend}
            onOpen={open}
            onPickDay={setDate}
          />
        )}
      </Page>
      <AddCalendarDialog
        open={addingCalendar}
        accountId={accountId}
        onClose={() => setAddingCalendar(false)}
      />
    </>
  );
}
