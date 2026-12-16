// Logique pure de la pop-up « Ajouter un calendrier » (issue #58), testée sans
// rendu React : le projet n'a pas de bibliothèque de test de composants, donc la
// pop-up elle-même (`AddCalendarDialog.tsx`) délègue ici sa validation et son
// contrôle de doublon. Les deux sources de la pop-up (« Lien iCal » et
// « Google, Outlook, iCloud ») aboutissent au même ajout : il n'y a pas de
// chemin différent selon la source, juste une aide différente.
import { calendarOrigin, normalizeCalendarUrl } from "./parse";

/** Les 8 couleurs proposées pour un calendrier, dans l'ordre : violet, bleu foncé, bleu clair, vert, jaune, orange, rouge, rose. */
export const CALENDAR_COLORS = [
  "#7600ca",
  "#3a56d0",
  "#2db9d8",
  "#37bb12",
  "#e8b048",
  "#dd6b00",
  "#c50017",
  "#c50066",
] as const;

export type CalendarInputError = "emptyName" | "invalidUrl" | "httpNotAllowed";

/** Nom, adresse complète (le secret) et origine (ce que la base garde). */
export type ValidCalendarInput = {
  name: string;
  fullUrl: string;
  origin: string;
};

/**
 * Valide le nom et l'adresse saisis dans la pop-up, avant tout appel réseau :
 * un doublon ou une adresse invalide ne doit pas déclencher de téléchargement.
 * `webcal://` devient `https://` ; `http://` et le reste sont refusés.
 */
export function validateNewCalendar(
  name: string,
  url: string
): ValidCalendarInput | { error: CalendarInputError } {
  if (name.trim() === "") {
    return { error: "emptyName" };
  }
  let fullUrl: string;
  try {
    fullUrl = normalizeCalendarUrl(url);
  } catch (error) {
    return {
      error:
        error instanceof Error && error.message === "http_not_allowed"
          ? "httpNotAllowed"
          : "invalidUrl",
    };
  }
  return { name: name.trim(), fullUrl, origin: calendarOrigin(fullUrl) };
}

/**
 * Le calendrier est-il déjà lié ? Même origine et même adresse complète : la
 * comparaison porte sur le secret entier, pas seulement sur le domaine — deux
 * calendriers Google différents ne sont pas le même calendrier.
 */
export function isDuplicateCalendar(
  secrets: readonly string[],
  fullUrl: string
): boolean {
  return secrets.includes(fullUrl);
}

/**
 * Où afficher une erreur de la pop-up (charte Pieride : le message d'erreur
 * va juste sous le champ concerné, avec l'icône et la couleur d'erreur) :
 * - `"name"` : juste sous le champ « Nom » (nom vide) ;
 * - `"url"` : juste sous le champ « Adresse du calendrier » — adresse
 *   invalide, `http://`, déjà ajoutée, lien qui ne répond pas ou qui n'est
 *   pas un calendrier ;
 * - `"form"` : en bas du formulaire, pour les erreurs qui ne concernent
 *   aucun champ (pas de compte, échec sans précision).
 */
export type CalendarErrorField = "name" | "url" | "form";

export function calendarErrorField(messageKey: string): CalendarErrorField {
  switch (messageKey) {
    case "ical.emptyName":
      return "name";
    case "ical.invalidUrl":
    case "ical.httpNotAllowed":
    case "ical.alreadyAdded":
    case "ical.alreadyAddedOtherAccount":
    case "ical.unreachable":
    case "ical.checkFailed":
      return "url";
    default:
      return "form";
  }
}
