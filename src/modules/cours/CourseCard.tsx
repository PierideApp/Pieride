// Un cours (maquettes : `course_card`) : fond dégradé de la couleur de sa matière, trait
// vertical, nom, pièces jointes du cahier de textes, salle, enseignant et statut. `compact` dans
// la grille de la semaine, `full` dans la liste du jour. Ouvre son détail au clic.
import { MapPin, User } from "@getpapillon/papicons";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { AttachmentCount } from "@/components/AttachmentCount/AttachmentCount";
import type { CourseView } from "@/hooks/useTimetable";
import { subjectStyle } from "@/lib/subjects";

import styles from "./cours.module.scss";

export function CourseCard({
  course,
  variant,
  selected,
  badge,
  onOpen,
  children,
}: {
  course: CourseView;
  variant: "compact" | "full";
  /** Son détail est ouvert dans le panneau. */
  selected: boolean;
  /** Pastille à la place de celle du statut (« En cours · encore 33 min »). */
  badge?: ReactNode;
  onOpen: (course: CourseView) => void;
  /** Sous la salle et l'enseignant : la durée… */
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const iconSize = variant === "compact" ? 11 : 13;
  return (
    <button
      type="button"
      className={styles.course}
      style={subjectStyle(course.color)}
      data-variant={variant}
      data-status={course.status}
      data-selected={selected || undefined}
      aria-pressed={selected}
      title={course.label}
      onClick={() => onOpen(course)}
    >
      <span className={styles.courseBar} aria-hidden="true" />
      <span className={styles.courseHead}>
        <span className={styles.courseName}>{course.label}</span>
        <AttachmentCount
          count={
            course.contents?.reduce(
              (sum, content) => sum + content.attachments.length,
              0
            ) ?? 0
          }
          size={iconSize}
        />
        {badge ??
          (course.status && (
            <span className={styles.status}>
              {t(
                `${variant === "compact" ? "cours.status" : "cours.statusLong"}.${course.status}`
              )}
            </span>
          ))}
      </span>
      {(course.room || course.teacher) && (
        <span className={styles.courseMeta}>
          {course.room && (
            <span className={styles.courseRoom}>
              <MapPin size={iconSize} aria-hidden="true" />
              {course.room}
            </span>
          )}
          {course.teacher && (
            <span className={styles.courseTeacher}>
              <User size={iconSize} aria-hidden="true" />
              {course.teacher}
            </span>
          )}
        </span>
      )}
      {children}
    </button>
  );
}
