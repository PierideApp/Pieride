import type {
  Attachment,
  CloudStorage,
  DownloadableFile,
  FileModule,
} from "../shared/models";
import { EcoledirecteSession } from "./session";

const API_ORIGIN = "https://api.ecoledirecte.com";
const CLOUD_DEPTH = 100;

interface CloudNode {
  type?: string;
  libelle?: string;
  date?: string;
  id?: string;
  taille?: number;
  quota?: number;
  isLoaded?: boolean;
  children?: CloudNode[];
  url?: string;
}

interface Workspace {
  id?: number;
  titre?: string;
  cloud?: boolean;
  estMembre?: boolean;
}

interface AdministrativeDocument {
  id?: number;
  libelle?: string;
  date?: string;
}

interface AdministrativeDocuments {
  notes?: AdministrativeDocument[];
  administratifs?: AdministrativeDocument[];
  viescolaire?: AdministrativeDocument[];
  entreprise?: AdministrativeDocument[];
  factures?: AdministrativeDocument[];
  inscriptions?: AdministrativeDocument[];
}

function parseDate(value?: string): Date | undefined {
  if (!value) {
    return undefined;
  }
  const input = value.trim();
  const french = input.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  const date = french
    ? new Date(+french[3]!, +french[2]! - 1, +french[1]!)
    : new Date(
        /^\d{4}-\d{2}-\d{2}\s/.test(input) ? input.replace(" ", "T") : input
      );
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function records<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function documentName(name: string): string {
  return /\.[a-z0-9]{1,8}$/i.test(name) ? name : `${name}.pdf`;
}

function cloudNodes(value: unknown): CloudNode[] {
  if (Array.isArray(value)) {
    return value as CloudNode[];
  }
  return typeof value === "object" && value !== null
    ? [value as CloudNode]
    : [];
}

function attachment(
  name: string,
  key: string,
  source: "cloud" | "document",
  id: string,
  type?: string,
  entity?: { id: number; type: "E" | "W" }
): Attachment {
  const url = new URL("/v3/telechargement.awp", API_ORIGIN);
  url.searchParams.set("verbe", "get");
  url.searchParams.set("fichierId", id);
  if (type) {
    url.searchParams.set("leTypeDeFichier", type);
  }
  return {
    kind: "file",
    name: name || "Document",
    url: url.href,
    key,
    ref: JSON.stringify({
      source,
      id,
      type,
      ...(entity !== undefined && {
        entityId: entity.id,
        entityType: entity.type,
      }),
    }),
  };
}

async function cloudFiles(
  session: EcoledirecteSession,
  type: "E" | "W",
  id: number,
  module: "cloud" | "workspaces",
  title?: string
): Promise<DownloadableFile[]> {
  const path = `/v3/cloud/${type}/${id}.awp`;
  const files: DownloadableFile[] = [];
  const visited = new Set<string>();

  const readNodes = (folder?: string) =>
    session.requestData<unknown>(path, folder ? { idfolder: folder } : {}, {
      profondeur: CLOUD_DEPTH,
    });

  const visit = async (
    value: unknown,
    parents: string[] = []
  ): Promise<void> => {
    const nodes = cloudNodes(value);
    for (const node of nodes) {
      if (node.type === "folder") {
        if (!node.id || visited.has(node.id)) {
          continue;
        }
        visited.add(node.id);
        const children =
          node.isLoaded === false || !node.children
            ? await readNodes(node.id)
            : node.children;
        const name = node.libelle?.trim() || "Dossier";
        await visit(children, name === "/" ? parents : [...parents, name]);
        continue;
      }
      if (node.type !== "file" || !node.id || !node.libelle || node.url) {
        continue;
      }
      const date = parseDate(node.date);
      if (!date) {
        continue;
      }
      const idKey = `${type}:${id}:${node.id}`;
      files.push({
        attachment: attachment(
          node.libelle,
          `ecoledirecte:${idKey}`,
          "cloud",
          node.id,
          "CLOUD",
          // L'entité est nommée dans la ref : certains identifiants ne
          // suivent pas la forme UNC dont le téléchargement extrait
          // l'entité, et le serveur refuse alors le fichier.
          { id, type }
        ),
        module,
        path: [...(title ? [title] : []), ...parents],
        ...(parents.length > 0 || title
          ? { subject: [title, ...parents].filter(Boolean).join(" – ") }
          : {}),
        date,
      });
    }
  };

  await visit(await readNodes());
  return files;
}

export async function getEcoledirecteFiles(
  session: EcoledirecteSession,
  modules: readonly FileModule[]
): Promise<DownloadableFile[]> {
  const studentId = session.selectedAccount.id;
  const [documents, cloud, workspaces] = await Promise.all([
    modules.includes("documents")
      ? session.requestData<AdministrativeDocuments>(
          "/v3/elevesDocuments.awp",
          { archive: "" }
        )
      : Promise.resolve<AdministrativeDocuments>({}),
    modules.includes("cloud")
      ? cloudFiles(session, "E", studentId, "cloud")
      : Promise.resolve<DownloadableFile[]>([]),
    modules.includes("workspaces")
      ? session.requestData<unknown>(`/v3/E/${studentId}/espacestravail.awp`)
      : Promise.resolve<unknown>([]),
  ]);

  const documentFiles = [
    ...records<AdministrativeDocument>(documents.notes).map(document => ({
      document,
      category: "Notes",
    })),
    ...records<AdministrativeDocument>(documents.administratifs).map(
      document => ({ document, category: "Administratifs" })
    ),
    ...records<AdministrativeDocument>(documents.viescolaire).map(document => ({
      document,
      category: "Vie scolaire",
    })),
    ...records<AdministrativeDocument>(documents.entreprise).map(document => ({
      document,
      category: "Entreprise",
    })),
    ...records<AdministrativeDocument>(documents.factures).map(document => ({
      document,
      category: "Factures",
    })),
    ...records<AdministrativeDocument>(documents.inscriptions).map(
      document => ({ document, category: "Inscriptions" })
    ),
  ].flatMap(({ document, category }): DownloadableFile[] => {
    if (!document.id || !document.libelle) {
      return [];
    }
    const date = parseDate(document.date);
    if (!date) {
      return [];
    }
    return [
      {
        attachment: attachment(
          documentName(document.libelle),
          `ecoledirecte:document:${category}:${document.id}`,
          "document",
          String(document.id)
        ),
        module: "documents",
        path: [category],
        subject: category,
        date,
      },
    ];
  });

  const workspaceFiles: DownloadableFile[] = [];
  for (const workspace of records<Workspace>(workspaces)) {
    if (!workspace.id || !workspace.cloud || !workspace.estMembre) {
      continue;
    }
    workspaceFiles.push(
      ...(await cloudFiles(
        session,
        "W",
        workspace.id,
        "workspaces",
        workspace.titre || "Espace de travail"
      ))
    );
  }

  return [...documentFiles, ...cloud, ...workspaceFiles];
}

export async function uploadEcoledirecteFile(
  session: EcoledirecteSession,
  file: File,
  folders: readonly string[]
): Promise<void> {
  const account = session.selectedAccount;
  if (!account.codeOgec) {
    throw new Error("Code établissement ÉcoleDirecte manquant");
  }
  const destination = [
    `\\\\${account.codeOgec}\\E\\${account.id}`,
    ...folders,
  ].join("\\");
  await session.uploadCloudFile(file, destination);
}

export async function getEcoledirecteCloudStorage(
  session: EcoledirecteSession
): Promise<CloudStorage | undefined> {
  const value = await session.requestData<unknown>(
    `/v3/cloud/E/${session.selectedAccount.id}.awp`,
    {},
    { profondeur: 0 }
  );
  const root = cloudNodes(value).find(
    node => node.type === "folder" && node.libelle === "/"
  );
  const used = Number(root?.taille);
  const quota = Number(root?.quota);
  return Number.isFinite(used) && Number.isFinite(quota) && quota > 0
    ? { used, quota }
    : undefined;
}

export async function createEcoledirecteFolder(
  session: EcoledirecteSession,
  name: string,
  folders: readonly string[]
): Promise<void> {
  const account = session.selectedAccount;
  if (!account.codeOgec || !name.trim()) {
    throw new Error("Nom de dossier ou code établissement manquant");
  }
  const parentNode = [
    `\\\\${account.codeOgec}\\E\\${account.id}`,
    ...folders,
  ].join("\\");
  await session.mutateData(`/v3/cloud/E/${account.id}.awp`, "post", {
    parentNode: { id: parentNode },
    libelle: name.trim(),
    typeRessource: "folder",
  });
}

export async function deleteEcoledirecteCloudFile(
  session: EcoledirecteSession,
  attachmentFile: Attachment
): Promise<void> {
  let ref: unknown;
  try {
    ref = JSON.parse(attachmentFile.ref ?? "");
  } catch {
    throw new Error("Référence de fichier Cloud invalide");
  }
  if (
    typeof ref !== "object" ||
    ref === null ||
    !("source" in ref) ||
    ref.source !== "cloud" ||
    !("id" in ref) ||
    typeof ref.id !== "string"
  ) {
    throw new Error("Référence de fichier Cloud invalide");
  }
  await session.mutateData(
    `/v3/cloud/E/${session.selectedAccount.id}.awp`,
    "delete",
    { tabNodes: [{ id: ref.id }] }
  );
}
