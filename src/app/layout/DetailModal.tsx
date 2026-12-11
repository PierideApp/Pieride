import { useEffect, useRef } from "react";

import { useModalDialog } from "@/hooks/useModalDialog";
import { useDetailStore } from "@/stores/detail";

import { DetailHeader } from "./DetailHeader";
import styles from "./layout.module.scss";

export function DetailModal() {
  const { content, close } = useDetailStore();
  const open = content !== null;
  const dialog = useModalDialog(open);
  const pressedBackdrop = useRef(false);

  useEffect(() => {
    if (open) {
      dialog.current?.focus();
    }
  }, [open, dialog]);

  return (
    <dialog
      ref={dialog}
      className={styles.modal}
      aria-label={content?.title}
      tabIndex={-1}
      data-detail-modal
      onClose={event => {
        if (event.target === event.currentTarget && !event.currentTarget.open) {
          close();
        }
      }}
      onPointerDown={event => {
        pressedBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={event => {
        if (pressedBackdrop.current && event.target === event.currentTarget) {
          close();
        }
      }}
    >
      {content && (
        <>
          <div className={styles.modalHead}>
            <DetailHeader content={content} onClose={close} modal />
          </div>
          <div className={styles.modalBody}>{content.body}</div>
        </>
      )}
    </dialog>
  );
}
