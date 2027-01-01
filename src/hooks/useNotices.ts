import { onAction } from "@tauri-apps/plugin-notification";
import { useEffect, useEffectEvent, useRef } from "react";
import { useNavigate } from "react-router";

import { checkNotices, type NoticeAccount, targetOf } from "@/app/notices";
import { showWindow } from "@/app/tray";
import { report } from "@/lib/log";
import { useAccountStore } from "@/stores/accounts";
import { useSettingsDialog } from "@/stores/settingsDialog";
import { useSyncStore } from "@/stores/sync";

import { jumpTo } from "./useJump";

const CHECK_INTERVAL = 60_000;

const fail = (error: unknown) => report("notify", error);

export function useNotices(accounts: readonly NoticeAccount[]) {
  const navigate = useNavigate();
  const syncing = useSyncStore(state => state.syncing);
  const setCurrentAccount = useAccountStore(state => state.setCurrentAccount);
  const closeSettings = useSettingsDialog(state => state.close);
  const synced = useRef(false);

  const check = useEffectEvent(() => {
    for (const account of accounts) {
      checkNotices(account).catch(fail);
    }
  });
  useEffect(() => {
    if (syncing) {
      synced.current = true;
      return;
    }
    if (synced.current) {
      check();
    }
    const timer = setInterval(() => check(), CHECK_INTERVAL);
    return () => clearInterval(timer);
  }, [syncing]);

  const open = useEffectEvent((extra: unknown) => {
    showWindow().catch(fail);
    const target = targetOf(extra);
    if (!target || !accounts.some(({ id }) => id === target.accountId)) {
      return;
    }
    closeSettings();
    setCurrentAccount(target.accountId);
    void navigate(target.path, {
      state: target.jump && jumpTo(target.jump),
    });
  });
  useEffect(() => {
    const listener = onAction(event => open(event.notification?.extra));
    listener.catch(fail);
    return () => {
      listener.then(handle => handle.unregister()).catch(fail);
    };
  }, []);
}
