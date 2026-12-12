// Service iCal (issue #58) : un calendrier externe en lecture seule. L'adresse complète est
// le secret du service (dans le trousseau, souvent avec un jeton) ; la base ne garde que son
// origine dans `services.instance_url`. Le fichier est téléchargé à chaque synchro et gardé
// en mémoire le temps d'en extraire la semaine demandée.
// Un lien mort (401, 403, 404) ou un fichier qui n'est pas un calendrier est un
// `ServiceUnavailable`, jamais une `AuthenticationError` : aucun bandeau « à reconnecter »,
// les données en cache restent et l'erreur est visible dans Paramètres > Comptes liés.
import { ServiceUnavailable } from "../shared/errors";
import type { ConnectService } from "../shared/plugin";
import { normalizeCalendarUrl, parseIcs } from "./parse";

export type { CalendarErrorField } from "./addCalendar";
export {
  CALENDAR_COLORS,
  calendarErrorField,
  isDuplicateCalendar,
  validateNewCalendar,
} from "./addCalendar";
export { calendarOrigin, normalizeCalendarUrl } from "./parse";

/** Un lien mort ou un fichier qui n'est pas un calendrier. */
const DEAD_LINK = [401, 403, 404];

export const connectIcal: ConnectService = async (_service, secret) => {
  let url: string;
  try {
    url = normalizeCalendarUrl(secret);
  } catch {
    throw new ServiceUnavailable("Adresse iCal illisible");
  }
  const getWeeklyTimetable = async (weekStart: Date) => {
    let response: Response;
    try {
      // Le fetch global passe par le plugin http de Tauri (`lib/http.ts`) : l'origine a été
      // ouverte par `allowInstance` quand le calendrier a été lié.
      response = await fetch(url);
    } catch {
      throw new ServiceUnavailable("Calendrier injoignable");
    }
    if (DEAD_LINK.includes(response.status)) {
      throw new ServiceUnavailable("Lien iCal mort");
    }
    if (!response.ok) {
      throw new ServiceUnavailable("Calendrier injoignable");
    }
    let text: string;
    try {
      text = await response.text();
    } catch {
      throw new ServiceUnavailable("Calendrier illisible");
    }
    try {
      return await parseIcs(text, weekStart);
    } catch {
      throw new ServiceUnavailable("Fichier iCal illisible");
    }
  };
  return {
    kind: "ical",
    capabilities: { TIMETABLE: { getWeeklyTimetable } },
  };
};
