import { Cross } from "@getpapillon/papicons";
import { useTranslation } from "react-i18next";

import styles from "./CloseButton.module.scss";

export function CloseButton({
  label,
  onClick,
  className,
}: {
  label: string;
  onClick: () => void;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className={[styles.close, className].filter(Boolean).join(" ")}
      aria-label={label}
      onClick={onClick}
    >
      <Cross size={18} />
      <kbd>{t("keys.escape")}</kbd>
    </button>
  );
}
