// Service iCal (issue #58) : un calendrier externe en lecture seule. L'adresse complète est
// le secret du service (dans le trousseau, souvent avec un jeton) ; la base ne garde que son
// origine dans `services.instance_url`.
// Le fichier est téléchargé à chaque synchro de la semaine en cours (toutes les 30 minutes,
// comme le reste) et gardé en mémoire : les autres semaines sont tirées de cette copie,
// sans retélécharger. Le téléchargement passe par `fetcher` (`lib/http.ts`), qui coupe à
// 60 s : un serveur muet ne bloque plus la synchro, donc plus les devoirs ni les notes.
// Un lien mort (401, 403, 404) ou un fichier qui n'est pas un calendrier est un
// `ServiceUnavailable`, jamais une `AuthenticationError` : aucun bandeau « à reconnecter »,
// les données en cache restent et l'erreur est visible dans Paramètres > Comptes liés.
import { fetcher } from "@/lib/http";
import { weekStart } from "@/lib/week";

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

/** Télécharge le fichier iCal, ou lève un `ServiceUnavailable` sans jamais citer l'adresse. */
async function download(url: string): Promise<string> {
  let response: { status: number; content: string };
  try {
    response = await fetcher({ url: new URL(url) });
  } catch (error) {
    // `fetcher` lève déjà un `ServiceUnavailable` au bout de 60 s ou sans
    // réseau, avec un message propre : on le laisse passer tel quel.
    if (error instanceof ServiceUnavailable) {
      throw error;
    }
    throw new ServiceUnavailable("Calendrier injoignable");
  }
  if (DEAD_LINK.includes(response.status)) {
    throw new ServiceUnavailable("Lien iCal mort");
  }
  if (response.status < 200 || response.status >= 300) {
    throw new ServiceUnavailable("Calendrier injoignable");
  }
  return response.content;
}

export const connectIcal: ConnectService = async (_service, secret) => {
  let url: string;
  try {
    url = normalizeCalendarUrl(secret);
  } catch {
    throw new ServiceUnavailable("Adresse iCal illisible");
  }
  // Le fichier iCal, gardé en mémoire le temps de la connexion : la semaine en
  // cours est retéléchargée à chaque synchro, les autres semaines sont tirées
  // de la copie, sans nouvel appel réseau (issue #58).
  let cached: string | null = null;
  const getWeeklyTimetable = async (weekStartDate: Date) => {
    const currentWeek =
      weekStart(weekStartDate).getTime() === weekStart(new Date()).getTime();
    if (currentWeek || cached === null) {
      cached = await download(url);
    }
    try {
      return await parseIcs(cached, weekStartDate);
    } catch {
      throw new ServiceUnavailable("Fichier iCal illisible");
    }
  };
  return {
    kind: "ical",
    capabilities: { TIMETABLE: { getWeeklyTimetable } },
  };
};
