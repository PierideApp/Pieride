import { Cross } from "@getpapillon/papicons";
import { useTranslation } from "react-i18next";

import type { DetailContent } from "@/stores/detail";

import styles from "./layout.module.scss";

export function DetailHeader({
  content,
  onClose,
  dragRegion = false,
}: {
  content: DetailContent;
  onClose: () => void;
  dragRegion?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <>
      <header
        className={styles.detailBar}
        data-tauri-drag-region={dragRegion || undefined}
      >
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
      <div className={styles.detailHead}>
        <div>
          <h2 className={styles.detailTitle}>{content.title}</h2>
          {content.subtitle && (
            <p className={styles.detailSubtitle}>{content.subtitle}</p>
          )}
        </div>
        {content.media}
      </div>
    </>
  );
}
