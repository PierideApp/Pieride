// Le genre d'une pièce jointe : son type (qui colore l'icône dans le SCSS) et son icône.
// Ajouter un genre = une ligne dans `KINDS`, et sa couleur dans `AttachmentList.module.scss`.
import {
  Archive,
  Code,
  Font,
  Gallery,
  Grid,
  Link,
  Paper,
  Play,
} from "@getpapillon/papicons";

import type { Attachment } from "@/services/shared/models";

/** L'extension d'un fichier en capitales (« PDF »), s'il en a une. */
export const typeOf = (name: string) => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toUpperCase() : undefined;
};

const KINDS = [
  {
    type: "word",
    Icon: Font,
    extensions: ["DOC", "DOCX", "ODT", "RTF", "TXT"],
  },
  {
    type: "spreadsheet",
    Icon: Grid,
    extensions: ["XLS", "XLSX", "ODS", "CSV"],
  },
  {
    type: "presentation",
    Icon: Play,
    extensions: ["PPT", "PPTX", "ODP"],
  },
  {
    type: "image",
    Icon: Gallery,
    extensions: ["JPG", "JPEG", "PNG", "GIF", "WEBP", "SVG", "HEIC"],
  },
  {
    type: "code",
    Icon: Code,
    extensions: ["HTML", "HTM", "JS", "TS", "CSS", "JSON", "XML"],
  },
  {
    type: "archive",
    Icon: Archive,
    extensions: ["ZIP", "RAR", "7Z", "TAR", "GZ"],
  },
];

/** Le type (`data-type` de l'icône) et l'icône d'une pièce jointe, d'après son extension. */
export const kindOf = ({ kind, name }: Attachment) => {
  if (kind === "link") {
    return { type: "link", Icon: Link };
  }
  const extension = typeOf(name) ?? "";
  return (
    KINDS.find(({ extensions }) => extensions.includes(extension)) ?? {
      type: "file",
      Icon: Paper,
    }
  );
};
