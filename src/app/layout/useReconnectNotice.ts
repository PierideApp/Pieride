// Une notification du système quand un service passe à « reconnexion nécessaire » : l'app tourne
// souvent réduite dans la barre des tâches, où le bandeau des pages ne se voit pas. Une fois par
// refus ; sans permission, rien (la demander ici surprendrait).
import { useEffect } from "react";
import { useTranslation } from "react-i18next";

import type { AccountSummary } from "@/hooks/useAccounts";
import type { Loaded } from "@/hooks/useLoaded";
import { report } from "@/lib/log";
import { notify } from "@/lib/notify";
import { SERVICE_NAMES } from "@/services/shared/plugin";

import { newlyRefused, refusedServices } from "./reconnect";

/** Les services refusés à la dernière lecture ; `null` avant la première du lancement. */
let known: Set<string> | null = null;

export function useReconnectNotice(accounts: Loaded<AccountSummary[]>) {
  const { t } = useTranslation();
  useEffect(() => {
    if (accounts.status !== "ready") {
      return;
    }
    const refused = refusedServices(accounts.data, undefined);
    const fresh = newlyRefused(known, refused);
    // Un service reconnecté sort de la liste : un refus plus tard sera annoncé de nouveau.
    known = new Set(refused.map(({ service }) => service.id));
    for (const { account, service } of fresh) {
      notify(
        t("reconnect.notification.title", {
          service: SERVICE_NAMES[service.kind],
        }),
        t("reconnect.notification.body", { name: account.firstName })
      )
        // Un code d'erreur du système, jamais une donnée.
        .catch((error: unknown) => report("sync", error));
    }
  }, [accounts, t]);
}
