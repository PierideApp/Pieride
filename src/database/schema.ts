// Schéma de la base locale (section 5 du schéma d'architecture). Après une modification :
// `pnpm db:generate` écrit la migration dans `migrations/`.
// Aucun secret ici : mots de passe, jetons et cookies vont dans le trousseau.
import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

import type { AuthFailure, AuthStep } from "@/services/shared/auth";
import type {
  Attachment,
  Attendance,
  Course,
  CourseContent,
  News,
  ServiceKind,
} from "@/services/shared/models";
import type { SyncCapability } from "@/services/shared/plugin";

const createdAt = () =>
  integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch() * 1000)`);

// Chaque donnée porte `service_id` : retirer un compte supprime ses services en cascade,
// et délier un service supprime ses données.
const serviceId = () =>
  text("service_id")
    .notNull()
    .references(() => services.id, { onDelete: "cascade" });

export const accounts = sqliteTable("accounts", {
  id: text("id").primaryKey(),
  firstName: text("first_name").notNull(),
  lastName: text("last_name").notNull(),
  schoolName: text("school_name"),
  className: text("class_name"),
  avatar: text("avatar"),
  createdAt: createdAt(),
});

export const services = sqliteTable("services", {
  id: text("id").primaryKey(),
  accountId: text("account_id")
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  kind: text("kind").$type<ServiceKind>().notNull(),
  instanceUrl: text("instance_url"),
  /** Nom choisi par l'élève pour un calendrier iCal (issue #58). */
  name: text("name"),
  /** Couleur choisie par l'élève pour un calendrier iCal (issue #58). */
  color: text("color"),
  /** Calendrier iCal masqué : ses événements disparaissent partout (issue #58). */
  hidden: integer("hidden", { mode: "boolean" }).notNull().default(false),
  /** Vrai quand le service a refusé les identifiants : il faut se reconnecter. */
  needsLogin: integer("needs_login", { mode: "boolean" })
    .notNull()
    .default(false),
  /** Où en est la connexion, écrit à chaque étape : une app coupée le relit au lancement. */
  authStep: text("auth_step").$type<AuthStep>(),
  /** Pourquoi la dernière connexion a échoué (`credential_lost`…), jamais le message. */
  authFailure: text("auth_failure").$type<AuthFailure>(),
  createdAt: createdAt(),
});

export const syncState = sqliteTable(
  "sync_state",
  {
    serviceId: serviceId(),
    capability: text("capability").$type<SyncCapability>().notNull(),
    lastSync: integer("last_sync", { mode: "timestamp_ms" }),
    /** Le type d'erreur seulement (`ServiceUnavailable`…), jamais son message. */
    lastError: text("last_error"),
  },
  t => [primaryKey({ columns: [t.serviceId, t.capability] })]
);

export const subjects = sqliteTable(
  "subjects",
  {
    serviceId: serviceId(),
    name: text("name").notNull(),
    displayName: text("display_name"),
    color: text("color"),
    emoji: text("emoji"),
  },
  t => [primaryKey({ columns: [t.serviceId, t.name] })]
);

/**
 * Les périodes de la vie scolaire, où se rangent les absences. Elles peuvent différer de
 * celles des notes, et Assiduité n'a pas à synchroniser les notes pour les connaître.
 */
export const attendancePeriods = sqliteTable(
  "attendance_periods",
  {
    serviceId: serviceId(),
    id: text("id").notNull(),
    name: text("name").notNull(),
    start: integer("start", { mode: "timestamp_ms" }).notNull(),
    end: integer("end", { mode: "timestamp_ms" }).notNull(),
    isDefault: integer("is_default", { mode: "boolean" })
      .notNull()
      .default(false),
  },
  t => [primaryKey({ columns: [t.serviceId, t.id] })]
);

export const periods = sqliteTable(
  "periods",
  {
    serviceId: serviceId(),
    id: text("id").notNull(),
    name: text("name").notNull(),
    start: integer("start", { mode: "timestamp_ms" }).notNull(),
    end: integer("end", { mode: "timestamp_ms" }).notNull(),
    isDefault: integer("is_default", { mode: "boolean" })
      .notNull()
      .default(false),
    /** Moyennes générales de l'élève et de la classe, quand le service les donne. */
    average: real("average"),
    classAverage: real("class_average"),
  },
  t => [primaryKey({ columns: [t.serviceId, t.id] })]
);

/** Actualités de l'établissement. `content` est du HTML du service, à ramener à du texte. */
export const news = sqliteTable(
  "news",
  {
    serviceId: serviceId(),
    id: text("id").notNull(),
    // Les valeurs par défaut ne servent qu'aux lignes d'avant la migration, remplacées à la
    // synchro suivante.
    kind: text("kind").$type<News["kind"]>().notNull().default("information"),
    title: text("title"),
    category: text("category"),
    author: text("author").notNull(),
    date: integer("date", { mode: "timestamp_ms" }).notNull(),
    content: text("content").notNull(),
    read: integer("read", { mode: "boolean" }).notNull(),
    needsAcknowledgement: integer("needs_acknowledgement", { mode: "boolean" })
      .notNull()
      .default(false),
    acknowledged: integer("acknowledged", { mode: "boolean" })
      .notNull()
      .default(false),
    attachments: text("attachments", { mode: "json" })
      .$type<Attachment[]>()
      .notNull(),
  },
  t => [
    primaryKey({ columns: [t.serviceId, t.id] }),
    index("news_date").on(t.serviceId, t.date),
  ]
);

/** Absences et retards. Un même identifiant peut servir à une absence et à un retard. */
export const attendance = sqliteTable(
  "attendance",
  {
    serviceId: serviceId(),
    id: text("id").notNull(),
    kind: text("kind").$type<Attendance["kind"]>().notNull(),
    from: integer("from", { mode: "timestamp_ms" }).notNull(),
    to: integer("to", { mode: "timestamp_ms" }).notNull(),
    durationMinutes: integer("duration_minutes").notNull(),
    reason: text("reason"),
    justified: integer("justified", { mode: "boolean" }).notNull(),
  },
  t => [primaryKey({ columns: [t.serviceId, t.kind, t.id] })]
);

/** Moyennes par matière et par période, calculées par le service (`SubjectAverage`). */
export const subjectAverages = sqliteTable(
  "subject_averages",
  {
    serviceId: serviceId(),
    periodId: text("period_id").notNull(),
    subject: text("subject").notNull(),
    subjectId: text("subject_id").notNull(),
    student: real("student"),
    classAverage: real("class_average"),
    min: real("min"),
    max: real("max"),
    outOf: real("out_of").notNull(),
  },
  t => [primaryKey({ columns: [t.serviceId, t.periodId, t.subjectId] })]
);

export const courses = sqliteTable(
  "courses",
  {
    serviceId: serviceId(),
    id: text("id").notNull(),
    subject: text("subject").notNull(),
    from: integer("from", { mode: "timestamp_ms" }).notNull(),
    to: integer("to", { mode: "timestamp_ms" }).notNull(),
    room: text("room"),
    teacher: text("teacher"),
    group: text("group"),
    status: text("status").$type<NonNullable<Course["status"]>>(),
    /** Événement iCal sur une journée entière (issue #58). */
    allDay: integer("all_day", { mode: "boolean" }).notNull().default(false),
    /** Description d'un événement iCal (issue #58). */
    description: text("description"),
    contents: text("contents", { mode: "json" }).$type<CourseContent[]>(),
  },
  t => [
    primaryKey({ columns: [t.serviceId, t.id] }),
    index("courses_from").on(t.serviceId, t.from),
  ]
);

/**
 * Jours de congés d'un service (ÉcoleDirecte : « CONGÉS ») : des journées sans cours,
 * pas des cours. Écrits pendant la synchro de l'emploi du temps, lus par les vues
 * Cours pour la carte vide (« Ce sont les congés. »). Un jour de congés n'apparaît
 * ni dans l'emploi du temps, ni dans l'Accueil.
 */
export const holidayDays = sqliteTable(
  "holiday_days",
  {
    serviceId: serviceId(),
    /** Minuit, heure locale, du jour de congé. */
    day: integer("day", { mode: "timestamp_ms" }).notNull(),
  },
  t => [primaryKey({ columns: [t.serviceId, t.day] })]
);

export const homework = sqliteTable(
  "homework",
  {
    serviceId: serviceId(),
    id: text("id").notNull(),
    subject: text("subject").notNull(),
    content: text("content").notNull(),
    givenAt: integer("given_at", { mode: "timestamp_ms" }),
    dueAt: integer("due_at", { mode: "timestamp_ms" }).notNull(),
    done: integer("done", { mode: "boolean" }).notNull(),
    attachments: text("attachments", { mode: "json" })
      .$type<Attachment[]>()
      .notNull(),
  },
  t => [
    primaryKey({ columns: [t.serviceId, t.id] }),
    index("homework_due_at").on(t.serviceId, t.dueAt),
  ]
);

export const grades = sqliteTable(
  "grades",
  {
    serviceId: serviceId(),
    id: text("id").notNull(),
    periodId: text("period_id").notNull(),
    subject: text("subject").notNull(),
    subjectId: text("subject_id").notNull(),
    title: text("title").notNull(),
    date: integer("date", { mode: "timestamp_ms" }).notNull(),
    value: real("value"),
    status: text("status"),
    outOf: real("out_of").notNull(),
    coefficient: real("coefficient").notNull(),
    classAverage: real("class_average"),
    min: real("min"),
    max: real("max"),
    bonus: integer("bonus", { mode: "boolean" }).notNull(),
    optional: integer("optional", { mode: "boolean" }).notNull(),
  },
  t => [
    primaryKey({ columns: [t.serviceId, t.id] }),
    index("grades_period").on(t.serviceId, t.periodId),
  ]
);

/** Pièces jointes téléchargées : où chacune est rangée, sous le dossier des téléchargements. */
export const downloads = sqliteTable(
  "downloads",
  {
    serviceId: serviceId(),
    /** `Attachment.key`, sinon son adresse. */
    key: text("key").notNull(),
    /** Séparé par des `/`, sous le dossier choisi dans les Paramètres. */
    path: text("path").notNull(),
    createdAt: createdAt(),
  },
  t => [primaryKey({ columns: [t.serviceId, t.key] })]
);
