import type { ReactNode } from "react";

import styles from "./DetailColumns.module.scss";

export function DetailColumns({
  aside,
  wide,
  asideFirst = false,
  children,
}: {
  aside?: ReactNode;
  wide?: ReactNode;
  asideFirst?: boolean;
  children: ReactNode;
}) {
  const main = (
    <div className={aside ? styles.main : styles.full}>{children}</div>
  );
  const side = aside && <div className={styles.aside}>{aside}</div>;
  const below = wide && <div className={styles.wide}>{wide}</div>;
  return (
    <div className={styles.columns}>
      {asideFirst ? (
        <>
          {side}
          {below}
          {main}
        </>
      ) : (
        <>
          {main}
          {below}
          {side}
        </>
      )}
    </div>
  );
}
