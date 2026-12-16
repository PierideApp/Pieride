// Une ligne du menu « Calendriers » de Cours (issue #58) : le service scolaire
// et chaque calendrier du compte, chacun avec sa couleur et une coche pour
// l'afficher ou le masquer. Un calendrier iCal garde la couleur choisie à
// l'ajout ; un service scolaire n'en a pas en base, il prend la couleur stable
// déduite de son nom (`lib/subjects.ts`), la même à chaque ouverture.
// La maquette montre « iCal » à la place de l'adresse du calendrier, une
// icône par ligne (chapeau pour le scolaire, calendrier pour iCal) et des
// pastilles carrées (voir `Menu.module.scss`).
import { Calendar, GraduationHat, type Home } from "@getpapillon/papicons";

import type { AccountService } from "@/hooks/useAccounts";
import { defaultSubjectColor } from "@/lib/subjects";
import { SERVICE_NAMES } from "@/services/shared/plugin";

export interface CalendarMenuEntry {
  label: string;
  /** « iCal » pour un calendrier, rien pour un service scolaire. */
  hint?: string;
  color: string;
  /** Icône de la ligne : chapeau pour le scolaire, calendrier pour iCal. */
  icon: typeof Home;
  /** Coché = affiché partout ; décoché = masqué partout. */
  checked: boolean;
}

export function calendarMenuEntry(service: AccountService): CalendarMenuEntry {
  const isCalendar = service.kind === "ical";
  const label = isCalendar
    ? (service.name ?? SERVICE_NAMES.ical)
    : SERVICE_NAMES[service.kind];
  return {
    label,
    hint: isCalendar ? SERVICE_NAMES.ical : undefined,
    color:
      isCalendar && service.color ? service.color : defaultSubjectColor(label),
    icon: isCalendar ? Calendar : GraduationHat,
    checked: !service.hidden,
  };
}
