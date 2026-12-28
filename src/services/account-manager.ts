// Point d'entrée unique des données scolaires. Il synchronise les services liés dans la
// base locale ; les écrans lisent la base (hooks), jamais un service directement.
// Inspiré de l'AccountManager de Papillon (services/shared/index.ts, GPLv3).
import { and, eq, gte, inArray, lt, ne, or } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import type { Db } from "@/database/client";
import {
  accounts,
  attendance,
  attendancePeriods,
  courses,
  downloads,
  grades,
  holidayDays,
  homework,
  news,
  periods,
  services,
  subjectAverages,
  subjects,
  syncState,
} from "@/database/schema";
import { devPlugin } from "@/lib/devlog";
import {
  chooseDownloadsFolder,
  deleteFiles,
  filesInfo,
  forgetFiles,
  openFile,
  openSavedFile,
  type SavedFile,
  saveFile,
} from "@/lib/files";
import { allowInstance } from "@/lib/http";
import { deleteSecret, getSecret, setSecret } from "@/lib/keyring";
import { log } from "@/lib/log";
import { addDays, isWeekend, schoolYear, startOfDay, weekStart } from "@/lib/week";

import { type Change, changedCourses, newGrades, unseenNews } from "./changes";
import { ServiceAuth } from "./shared/auth";
import {
  AuthenticationError,
  SecurityChallenge,
  ServiceUnavailable,
  UnsupportedService,
} from "./shared/errors";
import type {
  Account,
  Attachment,
  Attendance,
  Course,
  DownloadableFile,
  FileModule as SchoolFileModule,
  LinkedService,
  News,
  ServiceKind,
} from "./shared/models";
import {
  type Capability,
  type CapabilityMethods,
  type ConnectService,
  type FileSyncCapability,
  NO_SECRET,
  type SchoolServicePlugin,
  SERVICE_CAPABILITIES,
} from "./shared/plugin";

/** Les données synchronisées, avec une date propre à chaque section. */
export const SYNCED = [
  "TIMETABLE",
  "HOMEWORK",
  "GRADES",
  "NEWS",
  "ATTENDANCE",
  "FILES_DOCUMENTS",
  "FILES_CLOUD",
  "FILES_WORKSPACES",
] as const;
export type SyncedCapability = (typeof SYNCED)[number];

const FILE_MODULES: Record<FileSyncCapability, SchoolFileModule> = {
  FILES_DOCUMENTS: "documents",
  FILES_CLOUD: "cloud",
  FILES_WORKSPACES: "workspaces",
};

const SERVICE_CAPABILITY: Record<SyncedCapability, Capability> = {
  TIMETABLE: "TIMETABLE",
  HOMEWORK: "HOMEWORK",
  GRADES: "GRADES",
  NEWS: "NEWS",
  ATTENDANCE: "ATTENDANCE",
  FILES_DOCUMENTS: "FILES",
  FILES_CLOUD: "FILES",
  FILES_WORKSPACES: "FILES",
};

/**
 * Une donnée synchronisée il y a moins longtemps n'est pas redemandée au service : PRONOTE
 * suspend les adresses IP qui envoient trop de requêtes. Fixé dans le code, non réglable.
 */
export const SYNC_INTERVAL = 30 * 60_000;

/**
 * Synchro demandée (`Ctrl R`) : une donnée de moins de 5 minutes n'est pas redemandée, et le
 * store n'en accepte qu'une toutes les 5 minutes (`stores/sync.ts`).
 */
export const MANUAL_SYNC_INTERVAL = 5 * 60_000;

/** Les données rangées par semaine : `loadWeek` les charge pour une autre semaine. */
export type WeeklyCapability = "TIMETABLE" | "HOMEWORK";

const isWeekly = (
  capability: SyncedCapability
): capability is WeeklyCapability =>
  capability === "TIMETABLE" || capability === "HOMEWORK";

const syncCovers = (monday: Date, lastSync: Date | null) =>
  lastSync !== null && lastSync >= addDays(monday, -2);

type ServiceRow = typeof services.$inferSelect;
type Write = BatchItem<"sqlite">;

/** Un même `id` en double ferait échouer tout l'enregistrement. */
function uniqueById<T extends { id: string }>(items: T[]): T[] {
  return [...new Map(items.map(item => [item.id, item])).values()];
}

/** Le type d'erreur seulement : le message d'une bibliothèque peut contenir un jeton. */
function errorKind(error: unknown): string {
  return error instanceof AuthenticationError ||
    error instanceof ServiceUnavailable ||
    error instanceof SecurityChallenge ||
    error instanceof UnsupportedService
    ? error.name
    : "Unknown";
}

/**
 * Les services que la synchro prend en compte : un service masqué ne s'arrête
 * que s'il s'agit d'un calendrier iCal (issue #58). Décocher PRONOTE dans le
 * menu ne fait que cacher ses cours : sa synchro (notes, devoirs, actualités,
 * renouvellement du jeton) continue. Les lectures, elles,
 * cachent toujours les services masqués, quels qu'ils soient.
 */
export const syncable = () =>
  or(eq(services.hidden, false), ne(services.kind, "ical"));

/** Ce qui retrouve le téléchargement d'une pièce jointe d'une synchro à l'autre. */
const downloadKey = (attachment: Attachment) =>
  attachment.key ?? attachment.url;

/** Les modules dont les pièces jointes se téléchargent, chacun son dossier. */
export type FileModule =
  "cours" | "taches" | "actualites" | "documents" | "cloud" | "workspaces";

/**
 * Où ranger un fichier sous le dossier du compte : l'année scolaire de `date`, le module (son
 * nom affiché), puis la matière s'il y en a une. `date` date aussi le fichier.
 */
export interface Placement {
  module: string;
  subject?: string;
  folders?: readonly string[];
  date: Date;
}

/** Un fichier vu à la synchro ; `subject` : le nom de la matière chez le service. */
interface FoundFile {
  attachment: Attachment;
  module: FileModule;
  subject?: string;
  folders?: string[];
  date: Date;
}

interface Found {
  files: FoundFile[];
  changes: Change[];
  lastSync: Date;
}

const nothingFound = (lastSync?: Date | null): Found | undefined =>
  lastSync ? { files: [], changes: [], lastSync } : undefined;

export interface AvailableFile extends DownloadableFile {
  serviceId: string;
}

/** `chemin` : `<compte>/<année>/<module>/…/<fichier>`, découpé pour l'affichage. */
const foldersOf = (path: string) => path.split("/").slice(1, -1);

/** Les fichiers de `after` absents de `before` : apparus depuis la synchro d'avant. */
function newFiles(before: Attachment[], after: FoundFile[]): FoundFile[] {
  const known = new Set(before.map(downloadKey));
  return after.filter(
    ({ attachment }) =>
      attachment.kind === "file" && !known.has(downloadKey(attachment))
  );
}

const courseFiles = ({ contents, subject, from }: Course): FoundFile[] =>
  (contents ?? []).flatMap(content =>
    content.attachments.map(attachment => ({
      attachment,
      module: "cours" as const,
      subject,
      date: from,
    }))
  );

/** Attend tout, puis signale la première erreur : un échec n'arrête pas les autres. */
async function settleAll(tasks: Promise<unknown>[]): Promise<void> {
  const failed = (await Promise.allSettled(tasks)).find(
    result => result.status === "rejected"
  );
  if (failed) {
    throw failed.reason;
  }
}

export class AccountManager {
  private readonly plugins = new Map<string, Promise<SchoolServicePlugin>>();
  /** La connexion de chaque service pendant ce lancement : elle survit aux plugins refaits. */
  private readonly auth = new Map<string, ServiceAuth>();
  /** Semaines chargées par `loadWeek` pendant la session, par service et par lundi. */
  private readonly weeks = new Map<string, Promise<boolean>>();
  /** Les adresses rouvertes par `start` : une connexion les attend. */
  private started: Promise<unknown> = Promise.resolve();
  /** Par service : les fichiers apparus à cette synchro (`saveNewAttachments`). */
  private readonly fresh = new Map<string, FoundFile[]>();
  private readonly changes = new Map<string, Change[]>();
  private readonly fileLists = new Map<
    string,
    Partial<Record<SchoolFileModule, DownloadableFile[]>>
  >();

  constructor(
    private readonly db: Db,
    private readonly connectors: Partial<Record<ServiceKind, ConnectService>>
  ) {}

  /**
   * Au démarrage : rouvre au réseau l'adresse de chaque service enregistré. Une adresse
   * refusée n'empêche pas d'ouvrir l'app : ce service sera en erreur à la synchro. La synchro
   * du lancement part avant la fin : ses connexions attendent.
   */
  async start(): Promise<void> {
    this.started = this.db
      .select({ url: services.instanceUrl, kind: services.kind })
      .from(services)
      .then(rows =>
        Promise.allSettled(
          rows.flatMap(({ url, kind }) =>
            url ? [allowInstance(url, kind)] : []
          )
        )
      );
    await this.started;
  }

  /**
   * Le compte où ce service est déjà lié (même service, même adresse, et un secret que
   * `same` reconnaît), pour ne pas ajouter deux fois le même élève.
   */
  async findLinkedAccount(
    kind: ServiceKind,
    instanceUrl: string,
    same: (secret: string) => boolean
  ): Promise<string | undefined> {
    const linked = await this.db
      .select({ id: services.id, accountId: services.accountId })
      .from(services)
      .where(
        and(eq(services.kind, kind), eq(services.instanceUrl, instanceUrl))
      );
    for (const { id, accountId } of linked) {
      const secret = await getSecret(id);
      if (secret !== null && same(secret)) {
        return accountId;
      }
    }
    return undefined;
  }

  async addAccount(account: Account): Promise<void> {
    await this.db.insert(accounts).values(account);
  }

  /** Modifie le profil (Paramètres > Mon compte). `avatar: null` retire la photo. */
  async updateAccount(
    accountId: string,
    profile: Partial<{
      firstName: string;
      lastName: string;
      avatar: string | null;
    }>
  ): Promise<void> {
    await this.db
      .update(accounts)
      .set(profile)
      .where(eq(accounts.id, accountId));
  }

  /** Récupère la photo du service scolaire choisi, s'il en fournit une. */
  async getProfilePhoto(
    accountId: string,
    kind: "pronote" | "ecoledirecte"
  ): Promise<string | undefined> {
    const linked = await this.db
      .select()
      .from(services)
      .where(and(eq(services.accountId, accountId), eq(services.kind, kind)));
    for (const service of linked) {
      const photo = await (await this.plugin(service)).getProfilePhoto?.();
      if (photo) {
        return photo;
      }
    }
    return undefined;
  }

  /** Les fichiers disponibles dans un espace ÉcoleDirecte, issus de la dernière synchro. */
  async downloadableFiles(
    accountId: string,
    module: DownloadableFile["module"]
  ): Promise<AvailableFile[]> {
    const linked = await this.db
      .select()
      .from(services)
      .where(eq(services.accountId, accountId));
    const lists = await Promise.all(
      linked.map(async service => {
        if (!SERVICE_CAPABILITIES[service.kind].includes("FILES")) {
          return [];
        }
        let files = this.fileLists.get(service.id);
        if (!files?.[module]) {
          const methods = (await this.plugin(service)).capabilities.FILES;
          if (!methods) {
            return [];
          }
          const requested = await methods.getDownloadableFiles([module]);
          files = { ...files, [module]: requested };
          this.fileLists.set(service.id, files);
        }
        return (files[module] ?? []).map(file => ({
          ...file,
          serviceId: service.id,
        }));
      })
    );
    return lists.flat();
  }

  async uploadCloudFile(
    accountId: string,
    file: File,
    folders: readonly string[]
  ): Promise<void> {
    const [service] = await this.db
      .select()
      .from(services)
      .where(
        and(
          eq(services.accountId, accountId),
          eq(services.kind, "ecoledirecte")
        )
      );
    if (!service) {
      throw new UnsupportedService("Aucun compte ÉcoleDirecte lié");
    }
    const methods = (await this.plugin(service)).capabilities.FILES;
    if (!methods?.uploadToCloud) {
      throw new UnsupportedService(
        "Le Cloud ÉcoleDirecte n'est pas disponible"
      );
    }
    await methods.uploadToCloud(file, folders);
    this.fileLists.delete(service.id);
  }

  async cloudStorage(accountId: string) {
    const [service] = await this.db
      .select()
      .from(services)
      .where(
        and(
          eq(services.accountId, accountId),
          eq(services.kind, "ecoledirecte")
        )
      );
    if (!service) {
      return undefined;
    }
    return (await this.plugin(service)).capabilities.FILES?.getCloudStorage?.();
  }

  async createCloudFolder(
    accountId: string,
    name: string,
    folders: readonly string[]
  ): Promise<void> {
    const [service] = await this.db
      .select()
      .from(services)
      .where(
        and(
          eq(services.accountId, accountId),
          eq(services.kind, "ecoledirecte")
        )
      );
    if (!service) {
      throw new UnsupportedService("Aucun compte ÉcoleDirecte lié");
    }
    const method = (await this.plugin(service)).capabilities.FILES
      ?.createCloudFolder;
    if (!method) {
      throw new UnsupportedService(
        "La création de dossier Cloud est indisponible"
      );
    }
    await method(name, folders);
    this.fileLists.delete(service.id);
  }

  async deleteCloudFile(
    accountId: string,
    attachment: Attachment
  ): Promise<void> {
    const [service] = await this.db
      .select()
      .from(services)
      .where(
        and(
          eq(services.accountId, accountId),
          eq(services.kind, "ecoledirecte")
        )
      );
    if (!service) {
      throw new UnsupportedService("Aucun compte ÉcoleDirecte lié");
    }
    const method = (await this.plugin(service)).capabilities.FILES
      ?.deleteCloudFile;
    if (!method) {
      throw new UnsupportedService(
        "La suppression dans le Cloud est indisponible"
      );
    }
    await method(attachment);
    this.fileLists.delete(service.id);
  }

  /**
   * Lie un service : adresse ouverte au réseau, ligne en base, puis secret dans le trousseau.
   * Si le trousseau échoue, la ligne est retirée : pas de service sans secret, ni l'inverse.
   * Un service sans identifiants (`NO_SECRET`) ne touche pas au trousseau.
   */
  async linkService(service: LinkedService, secret?: string): Promise<void> {
    const secretless = NO_SECRET.has(service.kind);
    if (!secretless && secret === undefined) {
      throw new AuthenticationError("Identifiants manquants");
    }
    if (service.instanceUrl) {
      await allowInstance(service.instanceUrl, service.kind);
    }
    await this.db.insert(services).values(service);
    if (secretless || secret === undefined) {
      return;
    }
    try {
      await setSecret(service.id, secret);
    } catch (error) {
      await this.db.delete(services).where(eq(services.id, service.id));
      throw error;
    }
  }

  /**
   * Reconnecte un service refusé : le nouveau secret remplace l'ancien, et la connexion en
   * mémoire est oubliée pour que la prochaine synchro reparte de lui.
   */
  async relinkService(serviceId: string, secret: string): Promise<void> {
    await setSecret(serviceId, secret);
    this.plugins.delete(serviceId);
    this.auth.delete(serviceId);
    this.fileLists.delete(serviceId);
    await this.db
      .update(services)
      .set({ needsLogin: false, authStep: null, authFailure: null })
      .where(eq(services.id, serviceId));
  }

  /**
   * `Ctrl R` : l'utilisateur redemande tout de suite. Lève l'attente après un échec, pas une
   * suspension de l'adresse IP ni le refus d'un jeton (seule la reconnexion le lève).
   */
  allowAuthRetries(): void {
    for (const auth of this.auth.values()) {
      auth.allowRetry();
    }
  }

  /**
   * Retire un compte et toutes ses données, même si le trousseau est indisponible.
   * Renvoie les services dont le secret n'a pas pu être effacé (à retenter avec `deleteSecrets`).
   */
  async removeAccount(accountId: string): Promise<string[]> {
    const linked = await this.db
      .select({ id: services.id, kind: services.kind })
      .from(services)
      .where(eq(services.accountId, accountId));
    const failed = await this.deleteSecrets(
      linked.filter(({ kind }) => !NO_SECRET.has(kind)).map(({ id }) => id)
    );
    for (const { id } of linked) {
      this.plugins.delete(id);
      this.auth.delete(id);
      this.fileLists.delete(id);
    }
    const saved = await Promise.all(
      linked.map(({ id }) => this.downloadPaths(id))
    );
    await this.db.delete(accounts).where(eq(accounts.id, accountId));
    await Promise.all(
      linked.map(({ id }, index) => this.forgetFiles(id, saved[index] ?? []))
    );
    return failed;
  }

  private async downloadPaths(serviceId: string): Promise<string[]> {
    const rows = await this.db
      .select({ path: downloads.path })
      .from(downloads)
      .where(eq(downloads.serviceId, serviceId));
    return rows.map(row => row.path);
  }

  /**
   * Les fichiers ouverts et téléchargés d'un service. Un échec n'empêche rien : le lancement
   * vide le cache, mais un téléchargement resté là n'est plus suivi par l'app.
   */
  private async forgetFiles(serviceId: string, paths: string[]): Promise<void> {
    try {
      await forgetFiles(serviceId, paths);
    } catch (error) {
      log("warn", "fichiers", `Pièces jointes non effacées : ${String(error)}`);
    }
  }

  /**
   * Nom, couleur et emoji choisis pour une matière, dans tous les services du compte qui la
   * fournissent (Paramètres > Matières). `null` revient au choix par défaut.
   */
  async updateSubject(
    accountId: string,
    name: string,
    choice: Partial<{
      displayName: string | null;
      color: string | null;
      emoji: string | null;
    }>
  ): Promise<void> {
    await this.db
      .update(subjects)
      .set(choice)
      .where(
        and(
          eq(subjects.name, name),
          inArray(subjects.serviceId, this.servicesOf(accountId))
        )
      );
  }

  /** Oublie les choix faits pour toutes les matières du compte. */
  async resetSubjects(accountId: string): Promise<void> {
    await this.db
      .update(subjects)
      .set({ displayName: null, color: null, emoji: null })
      .where(inArray(subjects.serviceId, this.servicesOf(accountId)));
  }

  private servicesOf(accountId: string) {
    return this.db
      .select({ id: services.id })
      .from(services)
      .where(eq(services.accountId, accountId));
  }

  /** Efface les secrets de ces services ; renvoie ceux que le trousseau a refusé d'effacer. */
  async deleteSecrets(serviceIds: readonly string[]): Promise<string[]> {
    const results = await Promise.allSettled(serviceIds.map(deleteSecret));
    return serviceIds.filter((_, i) => results[i]?.status === "rejected");
  }

  /**
   * Délie un service : son secret d'abord, puis sa ligne et toutes ses données (cascade).
   * Si le trousseau échoue, rien n'est effacé : pas de secret sans service.
   */
  async unlinkService(serviceId: string): Promise<void> {
    const [service] = await this.db
      .select({ kind: services.kind })
      .from(services)
      .where(eq(services.id, serviceId));
    if (!service) {
      return;
    }
    if (!NO_SECRET.has(service.kind)) {
      await deleteSecret(serviceId);
    }
    this.plugins.delete(serviceId);
    this.auth.delete(serviceId);
    this.fileLists.delete(serviceId);
    const saved = await this.downloadPaths(serviceId);
    await this.db.delete(services).where(eq(services.id, serviceId));
    await this.forgetFiles(serviceId, saved);
  }

  /**
   * Renomme un calendrier iCal, change sa couleur ou le masque/affiche (issue #58). Masquer
   * ne supprime rien : la prochaine synchro repartira de zéro s'il est réaffiché.
   */
  async updateCalendar(
    serviceId: string,
    patch: Partial<{
      name: string | null;
      color: string | null;
      hidden: boolean;
    }>
  ): Promise<void> {
    await this.db.update(services).set(patch).where(eq(services.id, serviceId));
    if (patch.hidden === true) {
      // Masqué : on oublie la connexion en mémoire, comme `relinkService` :
      // la prochaine synchro, s'il est réaffiché, se reconnecte et repart
      // de zéro, au lieu de réutiliser la connexion mise en cache. Seulement
      // pour un calendrier iCal : un service scolaire masqué continue de se
      // synchroniser, sa connexion doit rester.
      const [service] = await this.db
        .select({ kind: services.kind })
        .from(services)
        .where(eq(services.id, serviceId));
      if (service?.kind === "ical") {
        this.plugins.delete(serviceId);
        this.auth.delete(serviceId);
      }
    }
  }

  /** `wanted` : les données des modules affichés (`syncedCapabilities` du registre). */
  async refreshAll(
    accountId: string,
    wanted: readonly SyncedCapability[],
    now = new Date(),
    interval = SYNC_INTERVAL
  ): Promise<void> {
    this.fresh.clear();
    this.changes.clear();
    const errors: unknown[] = [];
    for (const capability of SYNCED.filter(item => wanted.includes(item))) {
      await this.refresh(accountId, capability, now, interval).catch(
        (error: unknown) => errors.push(error)
      );
    }
    await this.keepAlive(accountId, wanted).catch((error: unknown) =>
      errors.push(error)
    );
    if (errors.length > 0) {
      throw errors[0];
    }
  }

  /**
   * Connecte, sans rien lui demander, un service dont tous les modules sont masqués : PRONOTE
   * ne renouvelle le jeton qu'à la connexion. Une fois par lancement, la connexion est gardée.
   */
  private async keepAlive(
    accountId: string,
    wanted: readonly SyncedCapability[]
  ): Promise<void> {
    const linked = await this.db
      .select()
      .from(services)
      .where(
        and(
          eq(services.accountId, accountId),
          eq(services.needsLogin, false),
          syncable()
        )
      );
    const idle = linked.filter(service => {
      const provided = [
        ...new Set(
          SYNCED.map(item => SERVICE_CAPABILITY[item]).filter(capability =>
            SERVICE_CAPABILITIES[service.kind].includes(capability)
          )
        ),
      ];
      const requested = new Set(wanted.map(item => SERVICE_CAPABILITY[item]));
      return provided.length > 0 && !provided.some(item => requested.has(item));
    });
    await settleAll(
      idle.map(service =>
        this.plugin(service).then(
          () => undefined,
          async (error: unknown) => {
            log(
              "warn",
              "sync",
              `${service.kind} connexion : ${errorKind(error)}`
            );
            if (error instanceof AuthenticationError) {
              await this.db
                .update(services)
                .set({ needsLogin: true })
                .where(eq(services.id, service.id));
            }
          }
        )
      )
    );
  }

  /**
   * Synchronise une capability pour chaque service du compte qui la fournit, s'il n'a pas
   * réussi depuis `interval` (`SYNC_INTERVAL`, ou `MANUAL_SYNC_INTERVAL` pour `Ctrl R`).
   * Un service en panne garde ses données en base ; l'erreur est notée dans `sync_state`.
   * Un service à reconnecter est laissé de côté jusqu'à la reconnexion (`connect`).
   * Ne rejette que si la base elle-même refuse d'écrire.
   */
  async refresh(
    accountId: string,
    capability: SyncedCapability,
    now = new Date(),
    interval = SYNC_INTERVAL
  ): Promise<void> {
    const linked = await this.db
      .select({ service: services, lastSync: syncState.lastSync })
      .from(services)
      .leftJoin(
        syncState,
        and(
          eq(syncState.serviceId, services.id),
          eq(syncState.capability, capability)
        )
      )
      .where(
        and(
          eq(services.accountId, accountId),
          eq(services.needsLogin, false),
          // Un calendrier iCal masqué ne se synchronise plus (issue #58) ; ses données
          // restent en base, masquées par les lectures. Un service scolaire masqué,
          // lui, continue de se synchroniser : seuls ses cours sont cachés.
          syncable()
        )
      );
    // `abs` : une horloge reculée ne bloque pas la synchro jusqu'à ce qu'elle rattrape.
    const due = linked.filter(
      ({ lastSync }) =>
        !lastSync || Math.abs(now.getTime() - lastSync.getTime()) >= interval
    );
    await settleAll(
      due.map(({ service, lastSync }) =>
        this.refreshService(service, capability, now, lastSync)
      )
    );
  }

  /**
   * Synchronise un seul service, jamais les autres : l'ajout d'un calendrier ne
   * relance pas PRONOTE, même si l'ajout finit
   * par échouer, les autres services ne sont pas touchés. Renvoie le type
   * d'erreur de la synchro, `null` si elle a réussi. Un composant ne lit jamais
   * la base : c'est cette méthode qui rend le résultat.
   */
  async refreshOnly(
    serviceId: string,
    capability: SyncedCapability,
    now = new Date()
  ): Promise<string | null> {
    const [service] = await this.db
      .select()
      .from(services)
      .where(eq(services.id, serviceId));
    if (!service) {
      return "Unknown";
    }
    const [state] = await this.db
      .select({ lastSync: syncState.lastSync })
      .from(syncState)
      .where(
        and(
          eq(syncState.serviceId, serviceId),
          eq(syncState.capability, capability)
        )
      );
    await this.refreshService(service, capability, now, state?.lastSync);
    const [after] = await this.db
      .select({ lastError: syncState.lastError })
      .from(syncState)
      .where(
        and(
          eq(syncState.serviceId, serviceId),
          eq(syncState.capability, capability)
        )
      );
    return after?.lastError ?? null;
  }

  /**
   * Charge les cours ou les devoirs d'une autre semaine que celle de la synchro, une fois par
   * session : y revenir ne redemande rien au service. Chaque écran ne demande que ce qu'il lit,
   * l'autre donnée peut appartenir à un module masqué. La semaine en cours reste à la synchro
   * et à son délai, la suivante aussi dès que celle du week-end est passée. Hors ligne ou en
   * panne, la base garde ce qu'elle a et l'erreur va au journal ; la semaine sera redemandée à
   * la prochaine visite.
   * Renvoie vrai si la base a changé.
   */
  async loadWeek(
    accountId: string,
    week: Date,
    capability: WeeklyCapability,
    now = new Date()
  ): Promise<boolean> {
    const monday = weekStart(week);
    if (monday.getTime() === weekStart(now).getTime()) {
      return false;
    }
    const linked = await this.db
      .select({ service: services, lastSync: syncState.lastSync })
      .from(services)
      .leftJoin(
        syncState,
        and(
          eq(syncState.serviceId, services.id),
          eq(syncState.capability, capability)
        )
      )
      .where(
        and(
          eq(services.accountId, accountId),
          eq(services.needsLogin, false),
          syncable()
        )
      );
    const wanted = linked.filter(
      ({ lastSync }) => monday < now || !syncCovers(monday, lastSync)
    );
    const changed = await Promise.all(
      wanted.map(({ service }) => {
        const key = `${service.id}:${capability}:${monday.getTime()}`;
        const loading = this.weeks.get(key);
        if (loading) {
          return loading.then(() => false);
        }
        const load = this.loadServiceWeek(service, capability, monday).catch(
          (error: unknown) => {
            this.weeks.delete(key);
            if (error instanceof AuthenticationError) {
              this.plugins.delete(service.id);
            }
            log(
              "warn",
              "sync",
              `${service.kind} ${capability} semaine : ${errorKind(error)}`
            );
            return false;
          }
        );
        this.weeks.set(key, load);
        return load;
      })
    );
    return changed.some(Boolean);
  }

  /**
   * Coche ou décoche un devoir : chez le service d'abord, puis dans la base. Hors ligne ou en
   * panne, rien ne change et l'erreur remonte à l'écran.
   */
  async setHomeworkDone(
    serviceId: string,
    id: string,
    done: boolean
  ): Promise<void> {
    const [service] = await this.db
      .select()
      .from(services)
      .where(eq(services.id, serviceId));
    if (!service) {
      return;
    }
    const methods = (await this.plugin(service)).capabilities.HOMEWORK;
    if (!methods) {
      throw new UnsupportedService(`${service.kind} ne gère pas les devoirs`);
    }
    await methods.setHomeworkCompletion(id, done);
    await this.db
      .update(homework)
      .set({ done })
      .where(and(eq(homework.serviceId, serviceId), eq(homework.id, id)));
  }

  private async newsMethods(
    serviceId: string
  ): Promise<CapabilityMethods["NEWS"] | undefined> {
    const [service] = await this.db
      .select()
      .from(services)
      .where(eq(services.id, serviceId));
    return service && (await this.plugin(service)).capabilities.NEWS;
  }

  /**
   * Ouvre une pièce jointe : sa copie téléchargée s'il y en a une (hors ligne aussi), sinon
   * le service, avec une adresse à jour (la sienne expire).
   */
  async openAttachment(
    serviceId: string,
    attachment: Attachment
  ): Promise<void> {
    const path = await this.downloaded(serviceId, attachment);
    if (path) {
      try {
        await openSavedFile(path);
        return;
      } catch (error) {
        if (error !== "not_found") {
          throw error;
        }
      }
    }
    const bytes = await this.downloadAttachment(serviceId, attachment);
    await openFile(serviceId, attachment.name, bytes);
  }

  async saveAttachment(
    serviceId: string,
    attachment: Attachment,
    { module, subject, folders, date }: Placement
  ): Promise<void> {
    const bytes = await this.downloadAttachment(serviceId, attachment);
    const [owner] = await this.db
      .select({ firstName: accounts.firstName, lastName: accounts.lastName })
      .from(services)
      .innerJoin(accounts, eq(accounts.id, services.accountId))
      .where(eq(services.id, serviceId));
    const account = `${owner?.firstName ?? ""} ${owner?.lastName ?? ""}`.trim();
    // `attachment_save` (Rust) refuse plus de 5 dossiers : les dossiers
    // du chemin sont regroupés en un seul, le compte, l'année et le
    // module gardent chacun le leur.
    const extra = folders ?? (subject ? [subject] : []);
    const path = await saveFile(
      [
        account || serviceId,
        schoolYear(date),
        module,
        ...(extra.length > 0 ? [extra.join(" – ")] : []),
      ],
      attachment.name,
      bytes,
      date
    );
    await this.db
      .insert(downloads)
      .values({ serviceId, key: downloadKey(attachment), path })
      .onConflictDoUpdate({
        target: [downloads.serviceId, downloads.key],
        set: { path },
      });
  }

  async revealAttachment(
    serviceId: string,
    attachment: Attachment
  ): Promise<void> {
    const path = await this.downloaded(serviceId, attachment);
    if (!path) {
      throw new Error("Pièce jointe pas téléchargée");
    }
    await openSavedFile(path, true);
  }

  /** Par adresse (`url`). */
  async savedAttachments(
    serviceId: string,
    attachments: readonly Attachment[]
  ): Promise<Map<string, SavedFile>> {
    const files = attachments.filter(attachment => attachment.kind === "file");
    if (files.length === 0) {
      return new Map();
    }
    const rows = await this.db
      .select({ key: downloads.key, path: downloads.path })
      .from(downloads)
      .where(
        and(
          eq(downloads.serviceId, serviceId),
          inArray(downloads.key, files.map(downloadKey))
        )
      );
    const paths = new Map(rows.map(row => [row.key, row.path]));
    const found = files.flatMap(attachment => {
      const path = paths.get(downloadKey(attachment));
      return path ? [{ url: attachment.url, path }] : [];
    });
    if (found.length === 0) {
      return new Map();
    }
    const info = await filesInfo(found.map(item => item.path));
    return new Map(
      found.map(({ url, path }, index): [string, SavedFile] => [
        url,
        { folders: foldersOf(path), location: info[index]?.[0] },
      ])
    );
  }

  /** Les téléchargements du compte par année scolaire, de la plus récente à la plus ancienne. */
  async downloadsByYear(
    accountId: string
  ): Promise<{ year: string; count: number; size: number }[]> {
    const paths = await this.accountDownloads(accountId);
    const info = await filesInfo(paths);
    const years = new Map<string, { count: number; size: number }>();
    paths.forEach((path, index) => {
      const year = path.split("/")[1] ?? "";
      const size = info[index]?.[1];
      if (size !== undefined && /^\d{4}-\d{4}$/.test(year)) {
        const total = years.get(year) ?? { count: 0, size: 0 };
        years.set(year, { count: total.count + 1, size: total.size + size });
      }
    });
    return [...years]
      .map(([year, total]) => ({ year, ...total }))
      .sort((a, b) => b.year.localeCompare(a.year));
  }

  /** Efface du dossier les fichiers d'une année scolaire, puis les oublie. */
  async deleteDownloads(accountId: string, year: string): Promise<void> {
    const ids = (await this.servicesOf(accountId)).map(({ id }) => id);
    const rows = (
      await this.db
        .select()
        .from(downloads)
        .where(inArray(downloads.serviceId, ids))
    ).filter(row => row.path.split("/")[1] === year);
    await deleteFiles([...new Set(rows.map(row => row.path))]);
    const writes = rows.map(row =>
      this.db
        .delete(downloads)
        .where(
          and(
            eq(downloads.serviceId, row.serviceId),
            eq(downloads.key, row.key)
          )
        )
    );
    const [first, ...rest] = writes;
    if (first) {
      await this.db.batch([first, ...rest]);
    }
  }

  private async accountDownloads(accountId: string): Promise<string[]> {
    const ids = (await this.servicesOf(accountId)).map(({ id }) => id);
    const rows = await this.db
      .select({ path: downloads.path })
      .from(downloads)
      .where(inArray(downloads.serviceId, ids));
    return [...new Set(rows.map(row => row.path))];
  }

  async takeChanges(accountId: string): Promise<Change[]> {
    const linked = await this.servicesOf(accountId);
    return linked.flatMap(({ id }) => {
      const changes = this.changes.get(id) ?? [];
      this.changes.delete(id);
      return changes;
    });
  }

  /**
   * Télécharge, l'un après l'autre, les fichiers apparus à la dernière synchro du compte
   * (Paramètres > Fonctionnalités), chacun une seule fois : un échec va au journal, il reste
   * le bouton. `modules` : le nom affiché de chaque module, son dossier. Renvoie vrai si un
   * fichier a été rangé.
   */
  async saveNewAttachments(
    accountId: string,
    modules: Partial<Record<FileModule, string>>
  ): Promise<boolean> {
    let saved = false;
    for (const { id } of await this.servicesOf(accountId)) {
      const files = this.fresh.get(id) ?? [];
      this.fresh.delete(id);
      if (files.length === 0) {
        continue;
      }
      const chosen = await this.db
        .select({ name: subjects.name, displayName: subjects.displayName })
        .from(subjects)
        .where(eq(subjects.serviceId, id));
      const labels = new Map(
        chosen.map(row => [row.name, row.displayName ?? row.name])
      );
      for (const { attachment, module, subject, folders, date } of files) {
        if (await this.downloaded(id, attachment)) {
          continue;
        }
        try {
          await this.saveAttachment(id, attachment, {
            module: modules[module] ?? module,
            subject: subject && (labels.get(subject) ?? subject),
            folders,
            date,
          });
          saved = true;
        } catch (error) {
          log(
            "warn",
            "fichiers",
            `Téléchargement automatique en échec : ${
              typeof error === "string" ? error : errorKind(error)
            }`
          );
        }
      }
    }
    return saved;
  }

  /**
   * Le dossier choisi dans le sélecteur du système ; les fichiers déjà téléchargés y sont
   * déplacés. Faux si l'élève a annulé.
   */
  async changeDownloadsFolder(title: string): Promise<boolean> {
    const rows = await this.db.select().from(downloads);
    // Un fichier repris pour deux pièces jointes (cours et devoir) ne se déplace qu'une fois.
    const before = [...new Set(rows.map(row => row.path))];
    const after = await chooseDownloadsFolder(title, before);
    if (!after) {
      return false;
    }
    const moved = new Map(before.map((path, index) => [path, after[index]]));
    const writes = rows.flatMap((row): Write[] => {
      const path = moved.get(row.path);
      return path && path !== row.path
        ? [
            this.db
              .update(downloads)
              .set({ path })
              .where(
                and(
                  eq(downloads.serviceId, row.serviceId),
                  eq(downloads.key, row.key)
                )
              ),
          ]
        : [];
    });
    const [first, ...rest] = writes;
    if (first) {
      await this.db.batch([first, ...rest]);
    }
    return true;
  }

  private async downloaded(
    serviceId: string,
    attachment: Attachment
  ): Promise<string | undefined> {
    const [row] = await this.db
      .select({ path: downloads.path })
      .from(downloads)
      .where(
        and(
          eq(downloads.serviceId, serviceId),
          eq(downloads.key, downloadKey(attachment))
        )
      );
    return row?.path;
  }

  private async downloadAttachment(
    serviceId: string,
    attachment: Attachment
  ): Promise<Uint8Array> {
    const [service] = await this.db
      .select()
      .from(services)
      .where(eq(services.id, serviceId));
    const plugin = service && (await this.plugin(service));
    if (!plugin?.downloadAttachment) {
      throw new UnsupportedService(
        "Ce service ne donne pas ses pièces jointes"
      );
    }
    return plugin.downloadAttachment(attachment);
  }

  /** Marque une actualité comme lue : chez le service d'abord, puis dans la base. */
  async markNewsRead(serviceId: string, id: string): Promise<void> {
    const methods = await this.newsMethods(serviceId);
    if (!methods) {
      return;
    }
    await methods.setNewsAsRead(id);
    await this.db
      .update(news)
      .set({ read: true })
      .where(and(eq(news.serviceId, serviceId), eq(news.id, id)));
  }

  /**
   * Envoie l'accusé de réception demandé par l'établissement : chez le service d'abord, puis
   * dans la base. Hors ligne ou en panne, rien ne change et l'erreur remonte à l'écran.
   */
  async acknowledgeNews(serviceId: string, id: string): Promise<void> {
    const methods = await this.newsMethods(serviceId);
    if (!methods) {
      throw new UnsupportedService("Ce service ne gère pas les actualités");
    }
    await methods.setNewsAsAcknowledged(id);
    await this.db
      .update(news)
      .set({ read: true, acknowledged: true })
      .where(and(eq(news.serviceId, serviceId), eq(news.id, id)));
  }

  private async loadServiceWeek(
    service: ServiceRow,
    capability: WeeklyCapability,
    monday: Date,
    found?: Found
  ): Promise<boolean> {
    const plugin = await this.plugin(service);
    const [first, ...rest] =
      (await this.fetch(plugin, service.id, capability, monday, found)) ?? [];
    if (!first) {
      return false;
    }
    await this.db.batch([first, ...rest]);
    return true;
  }

  private keepFound(
    { id, kind, hidden }: ServiceRow,
    { files, changes }: Found
  ): void {
    const showsCourses = !hidden && kind !== "ical";
    this.fresh.set(id, [...(this.fresh.get(id) ?? []), ...files]);
    this.changes.set(id, [
      ...(this.changes.get(id) ?? []),
      ...changes.filter(change => change.kind !== "course" || showsCourses),
    ]);
  }

  private async refreshNextWeek(
    service: ServiceRow,
    capability: WeeklyCapability,
    now: Date,
    lastSync?: Date | null
  ): Promise<void> {
    const monday = addDays(weekStart(now), 7);
    const found = nothingFound(lastSync);
    try {
      await this.loadServiceWeek(service, capability, monday, found);
    } catch (error) {
      if (error instanceof AuthenticationError) {
        this.plugins.delete(service.id);
      }
      log(
        "warn",
        "sync",
        `${service.kind} ${capability} semaine suivante : ${errorKind(error)}`
      );
      return;
    }
    if (found) {
      this.keepFound(service, found);
    }
  }

  /** Sans `lastSync`, première synchro : tout serait nouveau, rien n'est téléchargé. */
  private async refreshService(
    service: ServiceRow,
    capability: SyncedCapability,
    now: Date,
    lastSync?: Date | null
  ): Promise<void> {
    const state = { serviceId: service.id, capability };
    const found = nothingFound(lastSync);
    let writes: Write[] | null;
    try {
      writes = await this.fetch(
        await this.plugin(service),
        service.id,
        capability,
        now,
        found
      );
    } catch (error) {
      const mustLogin = error instanceof AuthenticationError;
      if (mustLogin) {
        this.plugins.delete(service.id);
      }
      const lastError = errorKind(error);
      // En mémoire seulement, masqué par `log` (lib/log.ts) : de quoi comprendre une erreur
      // inconnue sans garder un jeton qu'une bibliothèque aurait mis dans son message.
      log(
        lastError === "Unknown" ? "error" : "warn",
        "sync",
        `${service.kind} ${capability} : ${
          lastError === "Unknown" && error instanceof Error
            ? `${error.name} ${error.message.slice(0, 200)}`
            : lastError
        }`
      );
      await this.db.batch([
        this.db
          .insert(syncState)
          .values({ ...state, lastError })
          .onConflictDoUpdate({
            target: [syncState.serviceId, syncState.capability],
            set: { lastError },
          }),
        ...(mustLogin
          ? [
              this.db
                .update(services)
                .set({ needsLogin: true })
                .where(eq(services.id, service.id)),
            ]
          : []),
      ]);
      return;
    }
    if (!writes) {
      return;
    }
    // Les données et leur date de synchro passent ensemble, ou pas du tout.
    await this.db.batch([
      this.db
        .insert(syncState)
        .values({ ...state, lastSync: now, lastError: null })
        .onConflictDoUpdate({
          target: [syncState.serviceId, syncState.capability],
          set: { lastSync: now, lastError: null },
        }),
      this.db
        .update(services)
        .set({ needsLogin: false })
        .where(eq(services.id, service.id)),
      ...writes,
    ]);
  if (found) {
    this.keepFound(service, found);
  }
  if (isWeekend(now) && isWeekly(capability)) {
    await this.refreshNextWeek(service, capability, now, lastSync);
  }
  if (found && found.files.length > 0) {
    const recent =
      capability.startsWith("FILES_") && lastSync
        ? found.files.filter(({ date }) => {
            const since = new Date(
              lastSync.getFullYear(),
              lastSync.getMonth(),
              lastSync.getDate()
            );
            return date >= since;
          })
        : found.files;
    this.fresh.set(service.id, [
      ...(this.fresh.get(service.id) ?? []),
      ...recent,
    ]);
  }
  }

  /** Connexion gardée pour la session ; refaite si elle a échoué. */
  private plugin(service: ServiceRow): Promise<SchoolServicePlugin> {
    const cached = this.plugins.get(service.id);
    if (cached) {
      return cached;
    }
    const plugin = this.connect(service);
    this.plugins.set(service.id, plugin);
    plugin.catch(() => {
      if (this.plugins.get(service.id) === plugin) {
        this.plugins.delete(service.id);
      }
    });
    return plugin;
  }

  private async connect(service: ServiceRow): Promise<SchoolServicePlugin> {
    // Un jeton refusé ne redevient jamais valable (PRONOTE n'accepte que le dernier émis) : le
    // renvoyer, même à un autre lancement, ne ferait qu'ajouter une erreur d'authentification au
    // compteur du service, qui finit par bloquer la reconnexion elle-même. Papillon, lui, le
    // renvoie à chaque lancement.
    if (service.needsLogin) {
      throw new AuthenticationError("Reconnexion nécessaire");
    }
    await this.started;
    const connect = this.connectors[service.kind];
    if (!connect) {
      throw new UnsupportedService(
        `Service non pris en charge : ${service.kind}`
      );
    }
    const secret = NO_SECRET.has(service.kind)
      ? ""
      : await getSecret(service.id);
    if (secret === null) {
      throw new AuthenticationError("Aucun secret enregistré pour ce service");
    }
    const plugin = await connect(
      {
        id: service.id,
        accountId: service.accountId,
        kind: service.kind,
        instanceUrl: service.instanceUrl ?? undefined,
      },
      secret,
      newSecret => setSecret(service.id, newSecret),
      this.authOf(service)
    );
    return import.meta.env.DEV ? devPlugin(plugin) : plugin;
  }

  /** Créée au premier usage du lancement, avec l'étape et l'échec laissés en base. */
  private authOf(service: ServiceRow): ServiceAuth {
    let auth = this.auth.get(service.id);
    if (!auth) {
      auth = new ServiceAuth(
        service.kind,
        { step: service.authStep, failure: service.authFailure },
        async ({ step, failure }) => {
          await this.db
            .update(services)
            .set({ authStep: step, authFailure: failure })
            .where(eq(services.id, service.id));
        }
      );
      this.auth.set(service.id, auth);
    }
    return auth;
  }

  /**
   * Les écritures à faire, ou `null` si le service ne fournit pas cette capability. `found`
   * reçoit les fichiers et les nouveautés apparus depuis la synchro d'avant.
   */
  private async fetch(
    plugin: SchoolServicePlugin,
    serviceId: string,
    capability: SyncedCapability,
    now: Date,
    found?: Found
  ): Promise<Write[] | null> {
    const { TIMETABLE, HOMEWORK, GRADES, NEWS, ATTENDANCE, FILES } =
      plugin.capabilities;
    switch (capability) {
      case "TIMETABLE":
        return TIMETABLE
          ? this.timetable(serviceId, TIMETABLE, now, found, plugin.kind)
          : null;
      case "HOMEWORK":
        return HOMEWORK ? this.homework(serviceId, HOMEWORK, now, found) : null;
      case "GRADES":
        return GRADES ? this.grades(serviceId, GRADES, found) : null;
      case "NEWS":
        return NEWS ? this.news(serviceId, NEWS, found) : null;
      case "ATTENDANCE":
        return ATTENDANCE ? this.attendance(serviceId, ATTENDANCE) : null;
      case "FILES_DOCUMENTS":
      case "FILES_CLOUD":
      case "FILES_WORKSPACES":
        return FILES
          ? this.files(serviceId, FILES, FILE_MODULES[capability], found?.files)
          : null;
      default:
        return capability satisfies never;
    }
  }

  private subjectsOf(serviceId: string, names: string[]): Write[] {
    if (names.length === 0) {
      return [];
    }
    return [
      this.db
        .insert(subjects)
        .values([...new Set(names)].map(name => ({ serviceId, name })))
        .onConflictDoNothing(),
    ];
  }

  private async timetable(
    serviceId: string,
    methods: CapabilityMethods["TIMETABLE"],
    now: Date,
    found?: Found,
    kind?: ServiceKind
  ): Promise<Write[]> {
    const from = weekStart(now);
    const to = addDays(from, 7);
    // La semaine d'abord : un cours d'une autre semaine ne doit pas en remplacer un de celle-ci.
    const [fetchedCourses, fetchedHolidays] = await Promise.all([
      methods.getWeeklyTimetable(from),
      methods.getHolidayDays?.(from) ?? Promise.resolve([]),
    ]);
    const list = uniqueById(
      fetchedCourses.filter(course => course.from >= from && course.from < to)
    );
    // Jours de congés de la semaine (à minuit), quand le service les envoie
    // (ÉcoleDirecte : « CONGÉS »). Même règle que les cours : limités à la
    // semaine, sans doublon. Un service qui ne les fournit pas n'en écrit aucun.
    const holidays = [
      ...new Map(
        fetchedHolidays
          .map(day => startOfDay(day))
          .filter(day => day >= from && day < to)
          .map(day => [day.getTime(), day] as const)
      ).values(),
    ];
    const week = and(
      eq(courses.serviceId, serviceId),
      gte(courses.from, from),
      lt(courses.from, to)
    );
    const holidayWeek = and(
      eq(holidayDays.serviceId, serviceId),
      gte(holidayDays.day, from),
      lt(holidayDays.day, to)
    );
    if (found) {
      const before = await this.db
        .select({
          subject: courses.subject,
          from: courses.from,
          status: courses.status,
          room: courses.room,
          teacher: courses.teacher,
          contents: courses.contents,
        })
        .from(courses)
        .where(week);
      const compared = syncCovers(from, found.lastSync) ? before : [];
      found.changes.push(...changedCourses(serviceId, compared, list, now));
      found.files.push(
        ...newFiles(
          before.flatMap(row =>
            (row.contents ?? []).flatMap(content => content.attachments)
          ),
          list.flatMap(courseFiles)
        )
      );
    }
    return [
      this.db.delete(courses).where(week),
      this.db.delete(holidayDays).where(holidayWeek),
      // Un événement iCal n'est pas un cours : son titre ne devient pas une matière
      // (Paramètres > Matières) et n'hérite d'aucune couleur ou emoji de matière.
      ...(kind === "ical"
        ? []
        : this.subjectsOf(
            serviceId,
            list.map(course => course.subject)
          )),
      ...(list.length > 0
        ? [
            this.db
              .insert(courses)
              .values(list.map(course => ({ ...course, serviceId }))),
          ]
        : []),
      ...(holidays.length > 0
        ? [
            this.db
              .insert(holidayDays)
              .values(holidays.map(day => ({ serviceId, day }))),
          ]
        : []),
    ];
  }

  private async homework(
    serviceId: string,
    methods: CapabilityMethods["HOMEWORK"],
    now: Date,
    found?: Found
  ): Promise<Write[]> {
    const from = weekStart(now);
    const to = addDays(from, 7);
    const list = uniqueById(
      (await methods.getHomeworks(from)).filter(
        item => item.dueAt >= from && item.dueAt < to
      )
    );
    const week = and(
      eq(homework.serviceId, serviceId),
      gte(homework.dueAt, from),
      lt(homework.dueAt, to)
    );
    if (found) {
      const before = await this.db
        .select({ attachments: homework.attachments })
        .from(homework)
        .where(week);
      found.files.push(
        ...newFiles(
          before.flatMap(row => row.attachments),
          list.flatMap(item =>
            item.attachments.map(attachment => ({
              attachment,
              module: "taches" as const,
              subject: item.subject,
              date: item.dueAt,
            }))
          )
        )
      );
    }
    return [
      this.db.delete(homework).where(week),
      ...this.subjectsOf(
        serviceId,
        list.map(item => item.subject)
      ),
      ...(list.length > 0
        ? [
            this.db
              .insert(homework)
              .values(list.map(item => ({ ...item, serviceId }))),
          ]
        : []),
    ];
  }

  private async grades(
    serviceId: string,
    methods: CapabilityMethods["GRADES"],
    found?: Found
  ): Promise<Write[]> {
    const periodList = uniqueById(await methods.getGradesPeriods());
    const gradeList = [];
    const averageRows = [];
    const periodRows = [];
    // L'un après l'autre : certains services (PRONOTE) numérotent leurs requêtes.
    for (const period of periodList) {
      const report = await methods.getGradesForPeriod(period);
      gradeList.push(...report.grades);
      // Une matière en double dans un relevé ferait échouer tout l'enregistrement.
      const bySubject = new Map(
        report.averages.map(average => [average.subjectId, average])
      );
      averageRows.push(
        ...[...bySubject.values()].map(average => ({
          ...average,
          serviceId,
          periodId: period.id,
        }))
      );
      periodRows.push({
        ...period,
        serviceId,
        average: report.overall?.student,
        classAverage: report.overall?.classAverage,
      });
    }
    const unique = uniqueById(gradeList);
    if (found) {
      const before = await this.db
        .select({
          subject: grades.subject,
          title: grades.title,
          date: grades.date,
        })
        .from(grades)
        .where(eq(grades.serviceId, serviceId));
      found.changes.push(...newGrades(serviceId, before, unique));
    }
    return [
      this.db.delete(grades).where(eq(grades.serviceId, serviceId)),
      this.db
        .delete(subjectAverages)
        .where(eq(subjectAverages.serviceId, serviceId)),
      this.db.delete(periods).where(eq(periods.serviceId, serviceId)),
      ...(periodRows.length > 0
        ? [this.db.insert(periods).values(periodRows)]
        : []),
      ...(averageRows.length > 0
        ? [this.db.insert(subjectAverages).values(averageRows)]
        : []),
      ...this.subjectsOf(serviceId, [
        ...averageRows.map(average => average.subject),
        ...unique.map(grade => grade.subject),
      ]),
      ...(unique.length > 0
        ? [
            this.db
              .insert(grades)
              .values(unique.map(grade => ({ ...grade, serviceId }))),
          ]
        : []),
    ];
  }

  private async news(
    serviceId: string,
    methods: CapabilityMethods["NEWS"],
    found?: Found
  ): Promise<Write[]> {
    const rows = await this.db
      .select()
      .from(news)
      .where(eq(news.serviceId, serviceId));
    const known = new Map(
      rows.map(({ serviceId: _serviceId, ...row }): [string, News] => [
        row.id,
        {
          ...row,
          title: row.title ?? undefined,
          category: row.category ?? undefined,
        },
      ])
    );
    const list = uniqueById(await methods.getNews(known));
    found?.changes.push(...unseenNews(serviceId, known, list));
    found?.files.push(
      ...newFiles(
        rows.flatMap(row => row.attachments),
        list.flatMap(item =>
          item.attachments.map(attachment => ({
            attachment,
            module: "actualites" as const,
            date: item.date,
          }))
        )
      )
    );
    return [
      this.db.delete(news).where(eq(news.serviceId, serviceId)),
      ...(list.length > 0
        ? [
            this.db
              .insert(news)
              .values(list.map(item => ({ ...item, serviceId }))),
          ]
        : []),
    ];
  }

  /** Absences et retards de toutes les périodes du carnet (l'année recoupe les trimestres). */
  private async attendance(
    serviceId: string,
    methods: CapabilityMethods["ATTENDANCE"]
  ): Promise<Write[]> {
    const found = new Map<string, Attendance>();
    const periodList = uniqueById(await methods.getAttendancePeriods());
    // L'un après l'autre : certains services (PRONOTE) numérotent leurs requêtes.
    for (const period of periodList) {
      for (const item of await methods.getAttendanceForPeriod(period)) {
        found.set(`${item.kind}:${item.id}`, item);
      }
    }
    const list = [...found.values()];
    return [
      this.db.delete(attendance).where(eq(attendance.serviceId, serviceId)),
      ...(list.length > 0
        ? [
            this.db
              .insert(attendance)
              .values(list.map(item => ({ ...item, serviceId }))),
          ]
        : []),
      this.db
        .delete(attendancePeriods)
        .where(eq(attendancePeriods.serviceId, serviceId)),
      ...(periodList.length > 0
        ? [
            this.db
              .insert(attendancePeriods)
              .values(periodList.map(period => ({ ...period, serviceId }))),
          ]
        : []),
    ];
  }

  private async files(
    serviceId: string,
    methods: CapabilityMethods["FILES"],
    module: SchoolFileModule,
    found?: FoundFile[]
  ): Promise<Write[]> {
    const files = await methods.getDownloadableFiles([module]);
    this.fileLists.set(serviceId, {
      ...this.fileLists.get(serviceId),
      [module]: files,
    });
    found?.push(
      ...files
        .filter(({ attachment }) => attachment.kind === "file")
        .map(({ attachment, module, subject, path, date }) => ({
          attachment,
          module,
          subject,
          folders: path,
          date,
        }))
    );
    return [];
  }
}
