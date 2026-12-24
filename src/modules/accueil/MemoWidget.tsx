// Widget Pense-bête : une zone de texte libre, synchronisée avec PRONOTE (SaisiePenseBete).
// Enregistre sur le disque puis envoie au service dès que l'utilisateur arrête d'écrire, quitte
// le champ ou ferme le widget. En taille `mini`, la carte ouvre une fenêtre d'édition.
import { PenAlt } from "@getpapillon/papicons";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/Button/Button";
import { Card } from "@/components/Card/Card";
import type { MemoView } from "@/hooks/useMemoNote";
import { useModalDialog } from "@/hooks/useModalDialog";
import { accountManager } from "@/services";
import { useSyncStore } from "@/stores/sync";

import styles from "./accueil.module.scss";
import type { WidgetLevel } from "./layout";
import { WidgetHead } from "./Widgets";

/** Délai après la dernière frappe avant d'enregistrer sur le disque et sur le service. */
const SAVE_DELAY = 800;

type SaveState = "idle" | "saving" | "saved" | "local";

/** Première ligne non vide du pense-bête, pour l'aperçu en carte `mini`. */
function previewOf(content: string): string {
  return (
    content
      .split(/\r?\n/)
      .map(line => line.trim())
      .find(Boolean) ?? ""
  );
}

export function MemoWidget({
  level,
  memo,
}: {
  level: WidgetLevel;
  memo: MemoView | null;
}) {
  const { t } = useTranslation();
  const reload = useSyncStore(state => state.reload);
  const serviceId = memo?.serviceId;
  const remoteContent = memo?.content ?? "";
  const [draft, setDraft] = useState(remoteContent);
  const [state, setState] = useState<SaveState>(memo?.dirty ? "local" : "idle");
  const [modalOpen, setModalOpen] = useState(false);
  const dialogRef = useModalDialog(modalOpen);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedRef = useRef<{ serviceId: string | undefined; text: string }>({
    serviceId,
    text: remoteContent,
  });
  const latestRef = useRef({ serviceId, draft, focused: false });
  const mountedRef = useRef(true);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const persist = useCallback(
    async (targetServiceId: string, text: string) => {
      if (
        lastSavedRef.current.serviceId === targetServiceId &&
        lastSavedRef.current.text === text
      ) {
        return;
      }
      lastSavedRef.current = { serviceId: targetServiceId, text };
      if (mountedRef.current) {
        setState("saving");
      }
      try {
        await accountManager.saveMemoLocal(targetServiceId, text);
      } catch {
        if (mountedRef.current) {
          setState("local");
        }
        return;
      }
      try {
        await accountManager.pushMemo(targetServiceId, text);
        reload("memo");
        if (
          mountedRef.current &&
          latestRef.current.serviceId === targetServiceId &&
          latestRef.current.draft === text
        ) {
          setState("saved");
        }
      } catch {
        reload("memo");
        if (
          mountedRef.current &&
          latestRef.current.serviceId === targetServiceId
        ) {
          setState("local");
        }
      }
    },
    [reload]
  );

  const flush = useCallback(() => {
    clearTimer();
    const { serviceId: target, draft: text } = latestRef.current;
    if (target) {
      void persist(target, text);
    }
  }, [persist]);

  // Enregistre avant de changer de compte ou de fermer le widget.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimer();
      const { serviceId: target, draft: text } = latestRef.current;
      if (
        target &&
        (lastSavedRef.current.serviceId !== target ||
          lastSavedRef.current.text !== text)
      ) {
        void persist(target, text);
      }
    };
  }, [persist]);

  // Change de compte : on envoie d'abord le brouillon du compte précédent, puis on charge le nouveau.
  useEffect(() => {
    const previous = latestRef.current;
    if (previous.serviceId !== serviceId) {
      clearTimer();
      if (
        previous.serviceId &&
        (lastSavedRef.current.serviceId !== previous.serviceId ||
          lastSavedRef.current.text !== previous.draft)
      ) {
        void persist(previous.serviceId, previous.draft);
      }
      latestRef.current = {
        serviceId,
        draft: remoteContent,
        focused: false,
      };
      lastSavedRef.current = { serviceId, text: remoteContent };
      setDraft(remoteContent);
      setState(memo?.dirty ? "local" : "idle");
      return;
    }
    // Même compte : met à jour le champ après une synchro si aucune saisie locale n'est en cours.
    if (
      !latestRef.current.focused &&
      timerRef.current === null &&
      remoteContent !== lastSavedRef.current.text
    ) {
      latestRef.current.draft = remoteContent;
      lastSavedRef.current.text = remoteContent;
      setDraft(remoteContent);
      setState(memo?.dirty ? "local" : "idle");
    } else if (
      !latestRef.current.focused &&
      timerRef.current === null &&
      memo?.dirty
    ) {
      setState("local");
    }
  }, [serviceId, remoteContent, memo?.dirty, persist]);

  const handleChange = (text: string) => {
    setDraft(text);
    latestRef.current.draft = text;
    if (!serviceId) {
      return;
    }
    setState("saving");
    clearTimer();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      void persist(serviceId, text);
    }, SAVE_DELAY);
  };

  const handleBlur = () => {
    latestRef.current.focused = false;
    flush();
  };

  const statusLabel =
    state === "saving"
      ? t("accueil.memo.saving")
      : state === "saved"
        ? t("accueil.memo.saved")
        : state === "local"
          ? t("accueil.memo.localOnly")
          : null;

  const statusChip = statusLabel && (
    <span
      className={styles.memoStatus}
      data-state={state}
      role="status"
      aria-live="polite"
    >
      {statusLabel}
    </span>
  );

  const editor = (
    <textarea
      className={styles.memoInput}
      aria-label={t("accueil.widgets.memo")}
      placeholder={t("accueil.memo.placeholder")}
      value={draft}
      disabled={!serviceId}
      spellCheck
      onFocus={() => {
        latestRef.current.focused = true;
      }}
      onBlur={handleBlur}
      onChange={event => handleChange(event.target.value)}
    />
  );

  if (level === "mini") {
    const line = previewOf(draft);
    return (
      <>
        <button
          type="button"
          className={styles.shortcut}
          data-tone="accent"
          onClick={() => setModalOpen(true)}
        >
          <span aria-hidden="true">
            <PenAlt size={20} />
          </span>
          <strong>{t("accueil.widgets.memo")}</strong>
          <small>{line || t("accueil.memo.empty")}</small>
        </button>
        <dialog
          ref={dialogRef}
          className={styles.memoDialog}
          aria-labelledby="memo-dialog-title"
          onClose={event => {
            if (event.target === event.currentTarget) {
              setModalOpen(false);
              flush();
            }
          }}
          onClick={event => {
            if (event.target === event.currentTarget) {
              setModalOpen(false);
            }
          }}
        >
          <div className={styles.memoDialogBody}>
            <header className={styles.widgetHead}>
              <PenAlt size={18} aria-hidden="true" />
              <h2 id="memo-dialog-title">{t("accueil.widgets.memo")}</h2>
              {statusChip}
            </header>
            {editor}
            <footer className={styles.memoDialogFoot}>
              <Button variant="primary" onClick={() => setModalOpen(false)}>
                {t("accueil.done")}
              </Button>
            </footer>
          </div>
        </dialog>
      </>
    );
  }

  return (
    <Card className={styles.widget}>
      <WidgetHead icon={PenAlt} title={t("accueil.widgets.memo")}>
        {statusChip}
      </WidgetHead>
      {editor}
    </Card>
  );
}
