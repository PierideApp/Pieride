// Une ligne du menu « Calendriers » de Cours (issue #58) : le service scolaire
// et chaque calendrier du compte, chacun avec sa couleur et une coche pour
// l'afficher ou le masquer. Un calendrier iCal garde la couleur choisie à
// l'ajout ; un service scolaire n'en a pas en base, il prend la couleur stable
// déduite de son nom (`lib/subjects.ts`), la même à chaque ouverture.
import type { AccountService } from "@/hooks/useAccounts";
import { defaultSubjectColor } from "@/lib/subjects";
import { SERVICE_NAMES } from "@/services/shared/plugin";

export interface CalendarMenuEntry {
  label: string;
  /** Adresse du calendrier (son origine), pour un calendrier iCal. */
  hint?: string;
  color: string;
  /** Coché = affiché partout ; décoché = masqué partout. */
  checked: boolean;
}

export function calendarMenuEntry(service: AccountService): CalendarMenuEntry {
  const label =
    service.kind === "ical"
      ? (service.name ?? SERVICE_NAMES.ical)
      : SERVICE_NAMES[service.kind];
  return {
    label,
    hint: service.kind === "ical" ? service.instanceUrl : undefined,
    color:
      service.kind === "ical" && service.color
        ? service.color
        : defaultSubjectColor(label),
    checked: !service.hidden,
  };
}
