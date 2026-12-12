import { Cross } from "@getpapillon/papicons";
import { useTranslation } from "react-i18next";

import { CloseButton } from "@/components/CloseButton/CloseButton";
import type { DetailContent } from "@/stores/detail";

import styles from "./layout.module.scss";

export function DetailHeader({
  content,
  onClose,
  modal = false,
}: {
  content: DetailContent;
  onClose: () => void;
  modal?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <>
      {!modal && (
        <header className={styles.detailBar} data-tauri-drag-region="deep">
          <button
            type="button"
            className={styles.detailClose}
            aria-label={t("detail.close")}
            onClick={onClose}
          >
            <Cross size={16} />
          </button>
          <span className={styles.detailHint}>{t("detail.hint")}</span>
        </header>
      )}
      <div className={styles.detailHead}>
        {modal && content.media}
        <div>
          <h2 className={styles.detailTitle}>{content.title}</h2>
          {content.subtitle && (
            <p className={styles.detailSubtitle}>{content.subtitle}</p>
          )}
        </div>
        {modal ? (
          <CloseButton
            className={styles.modalClose}
            label={t("detail.close")}
            onClick={onClose}
          />
        ) : (
          content.media
        )}
      </div>
    </>
  );
}
