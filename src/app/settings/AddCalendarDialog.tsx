// Ajouter un calendrier iCal (issue #58) : nom, adresse, couleur, et l'aide pour trouver le
// lien privé (lien iCal direct, ou Google / Outlook / iCloud). L'adresse complète est le
// secret du service : elle va au trousseau, la base ne garde que son origine. Les événements
// apparaissent tout de suite : la première synchro est lancée avant de fermer, et un lien
// qui ne répond pas ou qui n'est pas un calendrier n'est pas gardé.
//
// Mise en page inspirée de la maquette « Ajouter un calendrier » de l'issue (renvoyée par
// Nathanaël le 12 déc. 2026) : à gauche, la source du calendrier ; à droite, le nom,
// l'adresse, la couleur. La maquette n'est qu'un schéma : on n'en reprend que la
// disposition. Pas d'encadré « ADE détecté » ni de lecture intelligente ADE (hors #58),
// pas de « Vacances et jours fériés » ni de « Calendrier vide » (hors périmètre : #84 et
// plus tard) — uniquement des calendriers iCal externes, en lecture seule, comme le
// demande l'issue #58.
import {
  AlertCircle,
  Calendar,
  Cross,
  Link,
  Plus,
} from "@getpapillon/papicons";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/Button/Button";
import { ChoiceCard } from "@/components/ChoiceCard/ChoiceCard";
import { ColorSwatches } from "@/components/ColorSwatches/ColorSwatches";
import { TextField } from "@/components/TextField/TextField";
import { onOwnClose, useModalDialog } from "@/hooks/useModalDialog";
import { allowInstance } from "@/lib/http";
import { report } from "@/lib/log";
import { accountManager } from "@/services";
import {
  CALENDAR_COLORS,
  calendarErrorField,
  isDuplicateCalendar,
  validateNewCalendar,
} from "@/services/ical";
import { useSyncStore } from "@/stores/sync";

import styles from "./settings.module.scss";

type Source = "link" | "providers";

export function AddCalendarDialog({
  open,
  accountId,
  onClose,
}: {
  open: boolean;
  accountId: string | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const dialog = useModalDialog(open);
  const reload = useSyncStore(state => state.reload);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [color, setColor] = useState<string>(CALENDAR_COLORS[0]);
  const [source, setSource] = useState<Source>("link");
  const [saving, setSaving] = useState(false);
  // Une erreur par champ, affichée juste sous le champ concerné (charte
  // Pieride : icône AlertCircle et couleur d'erreur, bordure du champ en
  // rouge) — plus un seul message en bas du formulaire, loin du champ.
  // `formError` ne sert que pour les erreurs sans champ (pas de compte,
  // échec sans précision) : celles-là restent en bas, à leur place.
  const [nameError, setNameError] = useState<string | null>(null);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const setError = (messageKey: string) => {
    switch (calendarErrorField(messageKey)) {
      case "name":
        setNameError(messageKey);
        break;
      case "url":
        setUrlError(messageKey);
        break;
      default:
        setFormError(messageKey);
    }
  };

  const close = () => {
    // L'adresse privée contient souvent un jeton : elle ne reste pas dans le
    // formulaire après l'ajout (ni après un abandon), même si la pop-up est rouverte.
    setName("");
    setUrl("");
    setColor(CALENDAR_COLORS[0]);
    setSource("link");
    setNameError(null);
    setUrlError(null);
    setFormError(null);
    onClose();
  };

  const add = async () => {
    if (!accountId) {
      setError("ical.noAccount");
      return;
    }
    // Validation pure (testée dans `addCalendar.test.ts`), avant tout appel
    // réseau : une adresse invalide ou déjà ajoutée ne télécharge rien.
    const validated = validateNewCalendar(name, url);
    if ("error" in validated) {
      setError(
        validated.error === "httpNotAllowed"
          ? "ical.httpNotAllowed"
          : validated.error === "emptyName"
            ? "ical.emptyName"
            : "ical.invalidUrl"
      );
      return;
    }
    const { name: trimmedName, fullUrl, origin } = validated;
    // Même domaine et même adresse complète : le calendrier est déjà là.
    // Vérifié avant `allowInstance` : pas d'appel réseau pour un doublon.
    const existing = await accountManager.findLinkedAccount(
      "ical",
      origin,
      secret => isDuplicateCalendar([secret], fullUrl)
    );
    if (existing) {
      // Le même calendrier peut être lié à un autre compte : le message doit
      // dire lequel (revue de Zeikrom).
      setError(
        existing === accountId
          ? "ical.alreadyAdded"
          : "ical.alreadyAddedOtherAccount"
      );
      return;
    }
    setSaving(true);
    try {
      // L'origine doit être ouverte au réseau avant la première synchro.
      await allowInstance(fullUrl, "ical");
    } catch {
      setError("ical.unreachable");
      setSaving(false);
      return;
    }
    const id = crypto.randomUUID();
    try {
      await accountManager.linkService(
        {
          id,
          accountId,
          kind: "ical",
          instanceUrl: origin,
          name: trimmedName,
          color,
          hidden: false,
        },
        fullUrl
      );
    } catch (error) {
      report("settings", error);
      setError("ical.failed");
      setSaving(false);
      return;
    }
    // Les événements apparaissent tout de suite : la synchro est forcée, et un lien qui ne
    // répond pas ou qui n'est pas un calendrier n'est pas gardé. Seul le nouveau
    // calendrier est synchronisé, jamais les autres services du compte
    // (revue de Zeikrom) : `refreshOnly` rend l'erreur, la pop-up ne lit pas la base.
    const lastError = await accountManager.refreshOnly(
      id,
      "TIMETABLE",
      new Date()
    );
    setSaving(false);
    if (lastError) {
      await accountManager.unlinkService(id);
      setError("ical.checkFailed");
      return;
    }
    reload();
    close();
  };

  return (
    <dialog
      ref={dialog}
      className={`${styles.addAccount} ${styles.calendarDialog}`}
      aria-label={t("ical.addCalendar")}
      onClose={onOwnClose(close)}
    >
      <button
        type="button"
        className={styles.dialogClose}
        aria-label={t("dialog.close")}
        onClick={close}
      >
        <Cross size={18} />
      </button>
      <form
        className={styles.calendarForm}
        onSubmit={event => {
          event.preventDefault();
          void add();
        }}
      >
        <h2 className={styles.calendarTitle}>{t("ical.addCalendar")}</h2>
        <p className={styles.calendarText}>{t("ical.addSubtitle")}</p>

        <div className={styles.calendarColumns}>
          <div
            className={styles.calendarSources}
            role="radiogroup"
            aria-label={t("ical.addCalendar")}
          >
            <ChoiceCard
              icon={Link}
              title={t("ical.helpLinkTitle")}
              text={t("ical.sourceLinkText")}
              selected={source === "link"}
              onClick={() => setSource("link")}
            />
            <ChoiceCard
              icon={Calendar}
              title={t("ical.helpProvidersTitle")}
              text={t("ical.sourceProvidersText")}
              selected={source === "providers"}
              onClick={() => setSource("providers")}
            />
            <p className={styles.calendarNote}>{t("ical.readOnlyNote")}</p>
          </div>

          <div className={styles.calendarDetails}>
            <TextField
              label={t("ical.name")}
              required
              maxLength={50}
              placeholder={t("ical.namePlaceholder")}
              value={name}
              onChange={event => {
                setName(event.target.value);
                // L'erreur disparaît dès que le champ est corrigé.
                setNameError(null);
              }}
              aria-invalid={nameError !== null}
              aria-describedby={nameError ? "calendar-name-error" : undefined}
              className={nameError ? styles.fieldError : undefined}
              autoFocus
            />
            {nameError && (
              <p
                id="calendar-name-error"
                className={styles.fieldErrorText}
                role="alert"
              >
                <AlertCircle size={16} aria-hidden="true" />
                {t(nameError)}
              </p>
            )}
            <TextField
              label={t("ical.url")}
              required
              inputMode="url"
              autoComplete="off"
              placeholder="https://planning.univ-rennes.fr/.../anonymous_cal.jsp?..."
              value={url}
              onChange={event => {
                setUrl(event.target.value);
                // L'erreur disparaît dès que l'adresse est corrigée.
                setUrlError(null);
              }}
              aria-invalid={urlError !== null}
              aria-describedby={urlError ? "calendar-url-error" : undefined}
              className={urlError ? styles.fieldError : undefined}
            />
            {urlError && (
              <p
                id="calendar-url-error"
                className={styles.fieldErrorText}
                role="alert"
              >
                <AlertCircle size={16} aria-hidden="true" />
                {t(urlError)}
              </p>
            )}
            <p className={styles.calendarText}>
              {t(source === "link" ? "ical.helpLink" : "ical.helpProviders")}
            </p>

            <p className={styles.calendarLabel} id="calendar-color">
              {t("ical.color")}
            </p>
            <ColorSwatches
              name="calendar-color"
              labelledBy="calendar-color"
              value={color}
              options={CALENDAR_COLORS.map((option, index) => ({
                value: option,
                color: option,
                label: t("settings.subjects.colorNumber", {
                  number: index + 1,
                }),
              }))}
              onChange={setColor}
            />
          </div>
        </div>

        {formError && (
          <p className={styles.error} role="alert">
            {t(formError)}
          </p>
        )}

        <footer className={styles.calendarFooter}>
          <Button variant="ghost" onClick={close}>
            {t("dialog.cancel")}
          </Button>
          <Button
            type="submit"
            variant="primary"
            icon={Plus}
            disabled={saving || name.trim() === "" || url.trim() === ""}
          >
            {t("ical.add")}
          </Button>
        </footer>
      </form>
    </dialog>
  );
}
