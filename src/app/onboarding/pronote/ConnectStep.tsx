// Connexion à l'établissement choisi : la page de PRONOTE (ou de l'ENT) s'ouvre dans une
// fenêtre à part (maquette 08), puis le code PIN si PRONOTE le demande, puis la première
// synchro (maquette 15-connexion-en-cours). Crée le compte, ou reconnecte un service refusé.
import { Check } from "@getpapillon/papicons";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/Button/Button";
import { Card } from "@/components/Card/Card";
import { InfoCard } from "@/components/InfoCard/InfoCard";
import { SettingRow } from "@/components/SettingRow/SettingRow";
import { Spinner } from "@/components/Spinner/Spinner";
import { TextField } from "@/components/TextField/TextField";
import { syncedCapabilities, visibleModules } from "@/modules/registry";
import { accountManager } from "@/services";
import type { SyncedCapability } from "@/services/account-manager";
import {
  closeEntLogin,
  findInstance,
  isSameStudent,
  loadPhoto,
  loginDemo,
  loginWithCredentials,
  loginWithEnt,
  openEntLogin,
  type PronoteLogin,
  WrongPin,
} from "@/services/pronote/login";
import { DEMO_URL } from "@/services/pronote/session";
import { capabilitiesOf } from "@/services/shared/plugin";
import { useAccountStore } from "@/stores/accounts";
import { useSettingsStore } from "@/stores/settings";
import { useSyncStore } from "@/stores/sync";

import { BackButton } from "../BackButton";
import styles from "../onboarding.module.scss";
import { DemoStep } from "./DemoStep";
import { AlreadyLinked, errorKey } from "./errors";
import pronote from "./pronote.module.scss";

/** Un service à reconnecter (Paramètres > Comptes liés). */
export interface Relink {
  accountId: string;
  serviceId: string;
  url: string;
  name: string;
}

type Phase =
  | { id: "ready" }
  | { id: "waiting" }
  | { id: "credentials" }
  | { id: "pin"; finish: (pin: string) => Promise<PronoteLogin> }
  /** `done` : le nombre d'étapes terminées, la connexion comprise. */
  | { id: "syncing"; done: number };

/** Dans l'ordre de la maquette. Les autres données suivent juste après, en arrière-plan. */
const SYNC_STEPS = [
  "TIMETABLE",
  "GRADES",
  "HOMEWORK",
] as const satisfies readonly SyncedCapability[];

export function ConnectStep({
  school,
  relink,
  onBack,
  onDone,
}: {
  school: { url: string; name: string; ent?: string };
  relink?: Relink;
  onBack: () => void;
  onDone?: () => void;
}) {
  const { t } = useTranslation();
  const setCurrentAccount = useAccountStore(state => state.setCurrentAccount);
  const reload = useSyncStore(state => state.reload);
  const sync = useSyncStore(state => state.sync);
  // Une reconnexion ne demande pas les données des modules masqués ; un nouveau compte n'en a pas.
  const hidden = useSettingsStore(state =>
    relink ? state.hiddenModules[relink.accountId] : undefined
  );
  const wanted = syncedCapabilities(
    visibleModules(capabilitiesOf(["pronote"]), hidden)
  );
  const syncSteps = SYNC_STEPS.filter(step => wanted.includes(step));
  // Le jeton de PRONOTE ne vaut que pour cet identifiant d'appareil.
  const [deviceUUID] = useState(() => crypto.randomUUID());
  const [phase, setPhase] = useState<Phase>({ id: "ready" });
  /** Clé i18n du dernier échec. */
  const [error, setError] = useState<string | null>(null);
  const [entFailed, setEntFailed] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [pin, setPin] = useState("");
  const knownEnt = school.ent ? Boolean(school.ent) : undefined;
  const [entLookup, setEntLookup] = useState<{
    url: string;
    hasEnt: boolean;
  } | null>(null);

  useEffect(() => {
    if (knownEnt !== undefined || school.url === DEMO_URL) {
      return;
    }
    let cancelled = false;
    findInstance(school.url)
      .then(info => {
        if (!cancelled) {
          setEntLookup({ url: school.url, hasEnt: Boolean(info.ent) });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [knownEnt, school.url]);

  const hasEnt =
    knownEnt ?? (entLookup?.url === school.url ? entLookup.hasEnt : false);

  // Quitter l'étape (Retour, fenêtre des Paramètres fermée) ferme aussi la page de connexion.
  useEffect(() => () => void closeEntLogin(), []);

  const fail = (failure: unknown, nextPhase: Phase = { id: "ready" }) => {
    setPhase(nextPhase);
    setError(errorKey(failure));
    setPassword("");
  };

  /** Crée le compte (ou remplace le secret du service refusé), puis la première synchro. */
  const complete = async (login: PronoteLogin) => {
    setPhase({ id: "syncing", done: 1 });
    const secret = JSON.stringify(login.secret);
    const accountId = relink?.accountId ?? crypto.randomUUID();
    if (relink) {
      await accountManager.relinkService(relink.serviceId, secret);
    } else {
      if (
        await accountManager.findLinkedAccount(
          "pronote",
          login.secret.url,
          isSameStudent(login)
        )
      ) {
        throw new AlreadyLinked();
      }
      const avatar = login.resource && (await loadPhoto(login.resource));
      await accountManager.addAccount({
        id: accountId,
        ...login.profile,
        avatar: avatar || undefined,
      });
      try {
        await accountManager.linkService(
          {
            id: crypto.randomUUID(),
            accountId,
            kind: "pronote",
            instanceUrl: login.secret.url,
          },
          secret
        );
      } catch (failure) {
        // Pas de compte PRONOTE sans son secret.
        await accountManager.removeAccount(accountId);
        throw failure;
      }
    }
    for (const [index, capability] of syncSteps.entries()) {
      setPhase({ id: "syncing", done: index + 1 });
      await accountManager.refresh(accountId, capability);
    }
    setCurrentAccount(accountId);
    reload();
    // Actualités, carnet… : une synchro complète, qui ne redemande pas les étapes ci-dessus
    // (moins de 30 minutes). Sans elle, ils attendraient un clic sur « Synchroniser ».
    void sync([{ accountId, capabilities: wanted }]);
    onDone?.();
  };

  const open = async () => {
    setError(null);
    setPhase({ id: "waiting" });
    try {
      const credentials = await openEntLogin(
        school.url,
        deviceUUID,
        t("onboarding.pronote.windowTitle")
      );
      if (!credentials) {
        setPhase({ id: "ready" });
        setError("onboarding.pronote.closed");
        setEntFailed(true);
        return;
      }
      setPhase({ id: "syncing", done: 0 });
      const result = await loginWithEnt(school.url, credentials, deviceUUID);
      if (result.kind === "pin") {
        setPhase({ id: "pin", finish: result.finish });
      } else {
        await complete(result.login);
      }
    } catch (failure) {
      setEntFailed(true);
      fail(failure);
    }
  };

  const submitCredentials = async () => {
    setError(null);
    setPhase({ id: "syncing", done: 0 });
    try {
      const result = await loginWithCredentials(
        school.url,
        username.trim(),
        password,
        deviceUUID
      );
      if (result.kind === "pin") {
        setPhase({ id: "pin", finish: result.finish });
      } else {
        await complete(result.login);
      }
    } catch (failure) {
      fail(failure, { id: "credentials" });
    }
  };

  // Au clic seulement : lancée par un effet, elle repartait à chaque fois que l'étape se
  // fermait, et chaque connexion créait un compte de plus.
  const loginWithDemo = async () => {
    setError(null);
    setPhase({ id: "syncing", done: 0 });
    try {
      const result = await loginDemo();
      await complete(result.login);
    } catch (failure) {
      fail(failure);
    }
  };

  const confirmPin = async (finish: (pin: string) => Promise<PronoteLogin>) => {
    setError(null);
    setPhase({ id: "syncing", done: 0 });
    let login: PronoteLogin;
    try {
      login = await finish(pin);
    } catch (failure) {
      if (failure instanceof WrongPin) {
        setPhase({ id: "pin", finish });
        setError(errorKey(failure));
      } else {
        fail(failure);
      }
      return;
    }
    try {
      await complete(login);
    } catch (failure) {
      fail(failure);
    }
  };

  const message = error && (
    <p className={styles.error} role="alert">
      {t(error)}
    </p>
  );

  if (phase.id === "syncing") {
    const steps = ["login", ...syncSteps];
    return (
      <div className={styles.step}>
        <h1 className={styles.title}>{t("onboarding.pronote.syncTitle")}</h1>
        <p className={styles.text}>{t("onboarding.pronote.syncText")}</p>
        <Spinner size="large" label={t("onboarding.pronote.syncTitle")} />
        <Card rows className={pronote.progress}>
          {steps.map((step, index) => (
            <SettingRow
              key={step}
              className={index > phase.done ? pronote.todo : undefined}
              media={
                index < phase.done ? (
                  <span className={pronote.doneIcon} aria-hidden="true">
                    <Check size={12} />
                  </span>
                ) : index === phase.done ? (
                  <Spinner />
                ) : (
                  <span className={pronote.todoIcon} aria-hidden="true" />
                )
              }
              title={t(`onboarding.pronote.steps.${step}`)}
            >
              {index < phase.done && (
                <span className={pronote.doneText}>
                  {t("onboarding.pronote.done")}
                </span>
              )}
            </SettingRow>
          ))}
        </Card>
      </div>
    );
  }

  if (phase.id === "credentials") {
    return (
      <>
        <BackButton
          onClick={() => {
            setError(null);
            setPhase({ id: "ready" });
            setPassword("");
          }}
        />
        <form
          className={styles.step}
          onSubmit={event => {
            event.preventDefault();
            void submitCredentials();
          }}
        >
          <p className={styles.eyebrow}>
            {t("onboarding.pronote.loginEyebrow")}
          </p>
          <h1 className={styles.title}>
            {t("onboarding.pronote.loginTitle", { name: school.name })}
          </h1>
          <p className={styles.text}>
            {t("onboarding.pronote.credentialsText")}
          </p>

          <InfoCard type="info" title={t("onboarding.pronote.safeTitle")}>
            <p className={styles.text}>
              {t("onboarding.pronote.credentialsInfoText")}
            </p>
          </InfoCard>
          <br></br>
          <div className={pronote.stack}>
            <TextField
              size="large"
              label={t("onboarding.pronote.usernameLabel")}
              required
              autoComplete="username"
              spellCheck={false}
              value={username}
              onChange={event => setUsername(event.target.value)}
              autoFocus
            />
            <TextField
              size="large"
              label={t("onboarding.pronote.passwordLabel")}
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={event => setPassword(event.target.value)}
            />
          </div>
          {message}
          <footer className={styles.footer}>
            <Button
              type="submit"
              variant="primary"
              size="large"
              disabled={username.trim() === "" || password === ""}
            >
              {t("onboarding.pronote.connect")}
            </Button>
          </footer>
        </form>
      </>
    );
  }

  if (phase.id === "pin") {
    return (
      <>
        <BackButton onClick={onBack} />
        <form
          className={styles.step}
          onSubmit={event => {
            event.preventDefault();
            void confirmPin(phase.finish);
          }}
        >
          <p className={styles.eyebrow}>{t("onboarding.pronote.pinEyebrow")}</p>
          <h1 className={styles.title}>{t("onboarding.pronote.pinTitle")}</h1>
          <p className={styles.text}>{t("onboarding.pronote.pinText")}</p>
          <TextField
            size="large"
            label={t("onboarding.pronote.pinLabel")}
            type="password"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={8}
            value={pin}
            onChange={event => setPin(event.target.value.replace(/\D/g, ""))}
            // L'étape ne sert qu'à ça.
            autoFocus
          />
          {message}
          <footer className={styles.footer}>
            <Button
              type="submit"
              variant="primary"
              size="large"
              disabled={pin.length < 4}
            >
              {t("onboarding.pronote.confirm")}
            </Button>
          </footer>
        </form>
      </>
    );
  }

  if (school.url === DEMO_URL) {
    return (
      <>
        <BackButton onClick={onBack} />
        <DemoStep onNext={() => void loginWithDemo()} message={message} />
      </>
    );
  }

  return (
    <>
      <BackButton onClick={onBack} />
      <div className={styles.step}>
        <p className={styles.eyebrow}>{t("onboarding.pronote.loginEyebrow")}</p>
        <h1 className={styles.title}>
          {t("onboarding.pronote.loginTitle", { name: school.name })}
        </h1>
        <p className={styles.text}>{t("onboarding.pronote.loginText")}</p>

        {phase.id === "waiting" ? (
          <Card className={pronote.waiting} role="status">
            <Spinner />
            <span className={pronote.waitingText}>
              {t("onboarding.pronote.waiting")}
            </span>
            <Button
              onClick={() =>
                // Déjà ouverte : la commande la ramène au premier plan.
                void openEntLogin(
                  school.url,
                  deviceUUID,
                  t("onboarding.pronote.windowTitle")
                ).catch(() => undefined)
              }
            >
              {t("onboarding.pronote.show")}
            </Button>
          </Card>
        ) : (
          <InfoCard title={t("onboarding.pronote.safeTitle")}>
            <p>{t("onboarding.pronote.safeText")}</p>
          </InfoCard>
        )}
        {message}

        <footer className={styles.footer}>
          {hasEnt && entFailed && (
            <Button
              variant="ghost"
              size="large"
              className={styles.footerStart}
              disabled={phase.id === "waiting"}
              onClick={() => {
                setError(null);
                setPhase({ id: "credentials" });
              }}
            >
              {t("onboarding.pronote.withoutEnt")}
            </Button>
          )}
          <Button
            variant="primary"
            size="large"
            disabled={phase.id === "waiting"}
            onClick={() => void open()}
          >
            {t(error ? "onboarding.pronote.retry" : "onboarding.pronote.open")}
          </Button>
        </footer>
      </div>
    </>
  );
}
