// Gérer un calendrier iCal (issue #58) : renommer, changer sa couleur, le masquer ou
// l'afficher. Délier reste dans le menu d'actions de la ligne (Paramètres > Comptes liés).
import { Cross } from "@getpapillon/papicons";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/Button/Button";
import { ColorSwatches } from "@/components/ColorSwatches/ColorSwatches";
import { TextField } from "@/components/TextField/TextField";
import type { AccountService } from "@/hooks/useAccounts";
import { onOwnClose, useModalDialog } from "@/hooks/useModalDialog";
import { report } from "@/lib/log";
import { accountManager } from "@/services";
import { CALENDAR_COLORS } from "@/services/ical";
import { useSyncStore } from "@/stores/sync";

import styles from "./settings.module.scss";

export function ManageCalendarDialog({
  service,
  onClose,
}: {
  service: AccountService | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const dialog = useModalDialog(service !== null);
  const reload = useSyncStore(state => state.reload);
  // Les champs partent du calendrier géré. Le dialogue est remonté à chaque
  // changement de calendrier (`key={managing?.id ?? "none"}` au point
  // d'usage), donc ces valeurs initiales sont relues à chaque ouverture : pas
  // d'effet qui réinitialise l'état, et pas de `setState` dans un effet.
  const [name, setName] = useState(service?.name ?? "");
  // Les 8 couleurs des calendriers, les mêmes que dans la fenêtre d'ajout
  // (revue de Zeikrom) : pas les 20 couleurs des matières.
  const [color, setColor] = useState<string>(
    service?.color ?? CALENDAR_COLORS[0]
  );
  const [hidden, setHidden] = useState(service?.hidden ?? false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  const close = () => {
    setFailed(false);
    onClose();
  };

  const save = async () => {
    if (!service) {
      return;
    }
    setSaving(true);
    try {
      await accountManager.updateCalendar(service.id, {
        name: name.trim() || null,
        color,
        hidden,
      });
    } catch (error) {
      report("settings", error);
      setFailed(true);
      setSaving(false);
      return;
    }
    setSaving(false);
    reload();
    close();
  };

  return (
    <dialog
      ref={dialog}
      className={styles.addAccount}
      aria-label={t("ical.manageCalendar")}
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
          void save();
        }}
      >
        <p className={styles.calendarEyebrow}>{t("ical.eyebrow")}</p>
        <h2 className={styles.calendarTitle}>{t("ical.manageCalendar")}</h2>

        <div className={styles.calendarFields}>
          <TextField
            label={t("ical.name")}
            required
            maxLength={50}
            value={name}
            onChange={event => setName(event.target.value)}
            autoFocus
          />
        </div>

        <p className={styles.calendarLabel} id="manage-calendar-color">
          {t("ical.color")}
        </p>
        <ColorSwatches
          name="manage-calendar-color"
          labelledBy="manage-calendar-color"
          value={color}
          options={CALENDAR_COLORS.map((option, index) => ({
            value: option,
            color: option,
            label: t("settings.subjects.colorNumber", { number: index + 1 }),
          }))}
          onChange={setColor}
        />

        <label className={styles.calendarCheck}>
          <input
            type="checkbox"
            checked={hidden}
            onChange={event => setHidden(event.target.checked)}
          />
          {t("ical.hideCalendar")}
        </label>

        {failed && (
          <p className={styles.error} role="alert">
            {t("settings.linked.failed")}
          </p>
        )}

        <footer className={styles.calendarFooter}>
          <Button variant="ghost" onClick={close}>
            {t("dialog.cancel")}
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={saving || name.trim() === ""}
          >
            {t("ical.save")}
          </Button>
        </footer>
      </form>
    </dialog>
  );
}
