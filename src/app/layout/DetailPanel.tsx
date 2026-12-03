// Panneau détail (UX §3 et §4) : à côté du contenu à partir de 1280 px, par-dessus entre
// 960 et 1279 px, à sa place en dessous (layout.module.scss). `Échap` le ferme.
import { useEffect } from "react";

import { useDetailStore } from "@/stores/detail";

import { DetailHeader } from "./DetailHeader";
import styles from "./layout.module.scss";

export function DetailPanel() {
  const { content, close } = useDetailStore();

  useEffect(() => {
    if (!content) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      // `Échap` dans la palette ne ferme qu'elle.
      if (event.key === "Escape" && !document.querySelector("dialog[open]")) {
        close();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [content, close]);

  if (!content) {
    return null;
  }
  return (
    <aside className={styles.detail} aria-label={content.title}>
      <DetailHeader content={content} onClose={close} dragRegion />
      <div className={styles.detailBody}>{content.body}</div>
    </aside>
  );
}
