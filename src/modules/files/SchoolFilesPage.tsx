import { ArrowUp, ExternalLink, Folder, Trash } from "@getpapillon/papicons";
import { openUrl } from "@tauri-apps/plugin-opener";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { AttachmentList } from "@/components/AttachmentList/AttachmentList";
import { Button } from "@/components/Button/Button";
import { Card } from "@/components/Card/Card";
import { EmptyState } from "@/components/EmptyState/EmptyState";
import { Page } from "@/components/Page/Page";
import { ProgressBar } from "@/components/ProgressBar/ProgressBar";
import { SearchField } from "@/components/SearchField/SearchField";
import { Section } from "@/components/Section/Section";
import { SettingRow } from "@/components/SettingRow/SettingRow";
import { Spinner } from "@/components/Spinner/Spinner";
import { useDateFormats } from "@/hooks/useFormats";
import { onOwnClose, useModalDialog } from "@/hooks/useModalDialog";
import { useOpenAttachment } from "@/hooks/useOpenAttachment";
import type { ModulePageProps } from "@/modules/registry";
import { accountManager } from "@/services";
import type { AvailableFile } from "@/services/account-manager";
import type {
  Attachment,
  CloudStorage,
  DownloadableFile,
} from "@/services/shared/models";
import { useAccountStore } from "@/stores/accounts";
import { useSyncStore } from "@/stores/sync";

import styles from "./files.module.scss";

function formatBytes(bytes: number, locale: string) {
  const unit =
    bytes >= 1_000_000_000
      ? "gigabyte"
      : bytes >= 1_000_000
        ? "megabyte"
        : "kilobyte";
  const divisor =
    unit === "gigabyte"
      ? 1_000_000_000
      : unit === "megabyte"
        ? 1_000_000
        : 1_000;
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit,
    maximumFractionDigits: 1,
  }).format(bytes / divisor);
}

function ServiceFiles({
  serviceId,
  files,
  moduleId,
  dateFormat,
  onDelete,
  deleting,
}: {
  serviceId: string;
  files: AvailableFile[];
  moduleId: DownloadableFile["module"];
  dateFormat: Intl.DateTimeFormat;
  onDelete?: (attachment: Attachment) => void;
  deleting?: string;
}) {
  const { t } = useTranslation();
  const attachments = files.map(file => file.attachment);
  const byUrl = new Map(files.map(file => [file.attachment.url, file]));
  const actions = useOpenAttachment(serviceId, attachments, attachment => {
    const file = byUrl.get(attachment.url);
    return {
      module: t(`modules.${moduleId}`),
      folders: file?.path,
      subject: file?.path.length === 0 ? undefined : file?.path.join(" – "),
      date: file?.date ?? new Date(),
    };
  });

  return (
    <AttachmentList
      attachments={attachments}
      metadata={attachment => {
        const file = byUrl.get(attachment.url);
        return file && dateFormat.format(file.date);
      }}
      onDelete={onDelete}
      deleting={deleting}
      {...actions}
    />
  );
}

export function SchoolFilesPage({ module }: ModulePageProps) {
  const { t } = useTranslation();
  const accountId = useAccountStore(state => state.currentAccountId);
  const syncing = useSyncStore(state => state.syncing);
  const syncVersion = useSyncStore(state => state.versions.sync);
  const changed = useSyncStore(state => state.reload);
  const formats = useDateFormats();
  const dateFormat = new Intl.DateTimeFormat(formats.locale, {
    dateStyle: "long",
  });
  const [query, setQuery] = useState("");
  const uploadInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState<File | null>(null);
  const [uploadError, setUploadError] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [trashError, setTrashError] = useState(false);
  const [folderDialogOpen, setFolderDialogOpen] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [folderError, setFolderError] = useState(false);
  const [deleting, setDeleting] = useState<string>();
  const [deleteError, setDeleteError] = useState(false);
  const [storage, setStorage] = useState<
    { key: string; value?: CloudStorage } | undefined
  >();
  const folderDialog = useModalDialog(folderDialogOpen);
  const [location, setLocation] = useState<{
    accountId: string | null;
    moduleId: string;
    path: string[];
  }>();
  const [loaded, setLoaded] = useState<
    | { key: string; status: "loading" | "error" }
    | { key: string; status: "ready"; files: AvailableFile[] }
  >();
  const area = module.id as DownloadableFile["module"];
  const key = `${accountId ?? ""}:${module.id}:${syncVersion}`;
  const path =
    location?.accountId === accountId && location.moduleId === module.id
      ? location.path
      : [];

  const reload = async () => {
    if (!accountId) {
      return [];
    }
    const updated = await accountManager.downloadableFiles(accountId, area);
    setLoaded({ key, status: "ready", files: updated });
    if (module.id === "cloud") {
      void accountManager.cloudStorage(accountId).then(
        value => setStorage({ key, value }),
        () => setStorage({ key })
      );
    }
    return updated;
  };

  const uploadFile = async (file: File) => {
    if (!accountId) {
      return;
    }
    setUploading(file);
    setUploadError(false);
    setSaveError(false);
    try {
      const previous = await accountManager.downloadableFiles(
        accountId,
        "cloud"
      );
      const previousKeys = new Set(
        previous.map(item => item.attachment.key ?? item.attachment.url)
      );
      await accountManager.uploadCloudFile(accountId, file, path);
      const updated = await reload();
      const uploaded = updated
        .filter(
          item =>
            item.attachment.name === file.name &&
            item.path.length === path.length &&
            path.every((folder, index) => item.path[index] === folder) &&
            !previousKeys.has(item.attachment.key ?? item.attachment.url)
        )
        .sort((a, b) => b.date.getTime() - a.date.getTime())[0];
      if (uploaded) {
        try {
          await accountManager.saveAttachment(
            uploaded.serviceId,
            uploaded.attachment,
            {
              module: t("modules.cloud"),
              folders: uploaded.path,
              date: uploaded.date,
            }
          );
          changed("downloads");
        } catch {
          setSaveError(true);
        }
      } else {
        setSaveError(true);
      }
    } catch {
      setUploadError(true);
    } finally {
      setUploading(null);
      if (uploadInput.current) {
        uploadInput.current.value = "";
      }
    }
  };

  useEffect(() => {
    if (!accountId || syncing) {
      return;
    }
    let current = true;
    accountManager.downloadableFiles(accountId, area).then(
      files => current && setLoaded({ key, status: "ready", files }),
      () => current && setLoaded({ key, status: "error" })
    );
    return () => {
      current = false;
    };
  }, [accountId, area, key, syncing]);

  useEffect(() => {
    if (module.id !== "cloud" || !accountId || syncing) {
      return;
    }
    let current = true;
    accountManager.cloudStorage(accountId).then(
      value => current && setStorage({ key, value }),
      () => current && setStorage({ key })
    );
    return () => {
      current = false;
    };
  }, [accountId, key, module.id, syncing]);

  const removeCloudFile = async (attachment: Attachment) => {
    if (!accountId) {
      return;
    }
    setDeleting(attachment.url);
    setDeleteError(false);
    try {
      await accountManager.deleteCloudFile(accountId, attachment);
      await reload();
    } catch {
      setDeleteError(true);
    } finally {
      setDeleting(undefined);
    }
  };

  const addFolder = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!accountId || !folderName.trim()) {
      return;
    }
    setCreatingFolder(true);
    setFolderError(false);
    try {
      await accountManager.createCloudFolder(accountId, folderName, path);
      await reload();
      setFolderDialogOpen(false);
      setFolderName("");
    } catch {
      setFolderError(true);
    } finally {
      setCreatingFolder(false);
    }
  };

  const data = loaded?.key === key ? loaded : undefined;
  const files = data?.status === "ready" ? data.files : [];
  const inFolder = files.filter(
    file =>
      file.path.length >= path.length &&
      path.every((name, index) => file.path[index] === name)
  );
  const folderNames = syncing
    ? []
    : [
        ...new Set(
          inFolder
            .filter(file => file.path[path.length] !== undefined)
            .map(file => file.path[path.length]!)
        ),
      ].sort((a, b) => a.localeCompare(b));
  const visibleFiles = inFolder
    .filter(
      file =>
        file.path.length === path.length &&
        file.attachment.name
          .toLocaleLowerCase()
          .includes(query.toLocaleLowerCase())
    )
    .sort((a, b) => a.attachment.name.localeCompare(b.attachment.name));
  const documentOverview = module.id === "documents" && path.length === 0;
  const documentCategories = folderNames.flatMap(category => {
    const categoryFiles = inFolder
      .filter(
        file =>
          file.path[0] === category &&
          file.attachment.name
            .toLocaleLowerCase()
            .includes(query.toLocaleLowerCase())
      )
      .sort((a, b) => b.date.getTime() - a.date.getTime());
    return categoryFiles.length > 0 ? [{ category, files: categoryFiles }] : [];
  });
  const groups = new Map<string, AvailableFile[]>();
  for (const file of visibleFiles) {
    groups.set(file.serviceId, [...(groups.get(file.serviceId) ?? []), file]);
  }
  const cloudStorage = storage?.key === key ? storage.value : undefined;
  const cloudUsage = cloudStorage
    ? Math.min(100, (cloudStorage.used / cloudStorage.quota) * 100)
    : 0;
  const navigation = path.length > 0 && (
    <nav className={styles.breadcrumbs} aria-label={t("files.location")}>
      {[t(`modules.${module.id}`), ...path].map((name, index) => (
        <span className={styles.crumb} key={`${index}:${name}`}>
          {index > 0 && <span aria-hidden="true">›</span>}
          <button
            type="button"
            aria-current={index === path.length ? "page" : undefined}
            onClick={() => {
              setQuery("");
              setLocation({
                accountId,
                moduleId: module.id,
                path: path.slice(0, index),
              });
            }}
          >
            {name}
          </button>
        </span>
      ))}
    </nav>
  );

  const body =
    !data || syncing || data.status === "loading" ? (
      <Spinner size="large" label={t("files.loading")} fill />
    ) : data.status === "error" ? (
      <EmptyState
        icon={module.icon}
        title={t("files.errorTitle")}
        text={t("files.errorText")}
      />
    ) : documentOverview ? (
      documentCategories.length === 0 ? (
        <EmptyState
          icon={module.icon}
          title={
            files.length === 0 ? t("files.emptyTitle") : t("palette.empty")
          }
          text={
            files.length === 0 ? t("files.emptyText") : t("files.noResults")
          }
        />
      ) : (
        <div className={styles.results}>
          {documentCategories.map(({ category, files: categoryFiles }) => {
            const preview = categoryFiles.slice(0, 3);
            const serviceIds = [
              ...new Set(preview.map(file => file.serviceId)),
            ];
            return (
              <Section
                key={category}
                className={styles.documentCategory}
                title={category}
                aside={
                  <Button
                    variant="link"
                    onClick={() => {
                      setQuery("");
                      setLocation({
                        accountId,
                        moduleId: module.id,
                        path: [category],
                      });
                    }}
                  >
                    {t("files.viewAll")}
                  </Button>
                }
              >
                {serviceIds.map(serviceId => (
                  <ServiceFiles
                    key={serviceId}
                    serviceId={serviceId}
                    files={preview.filter(file => file.serviceId === serviceId)}
                    moduleId={area}
                    dateFormat={dateFormat}
                  />
                ))}
              </Section>
            );
          })}
        </div>
      )
    ) : files.length === 0 ? (
      <EmptyState
        icon={module.icon}
        title={t("files.emptyTitle")}
        text={t("files.emptyText")}
      />
    ) : folderNames.length === 0 && visibleFiles.length === 0 ? (
      <EmptyState
        icon={module.icon}
        title={t("palette.empty")}
        text={t("files.noResults")}
      />
    ) : (
      <div className={styles.results}>
        {folderNames.length > 0 && (
          <Card rows>
            {folderNames.map(name => (
              <SettingRow
                key={name}
                as="button"
                icon={Folder}
                title={name}
                text={t("files.folderCount", {
                  count: inFolder.filter(
                    file => file.path[path.length] === name
                  ).length,
                })}
                onClick={() => {
                  setQuery("");
                  setLocation({
                    accountId,
                    moduleId: module.id,
                    path: [...path, name],
                  });
                }}
              />
            ))}
          </Card>
        )}
        {[...groups].map(([serviceId, group]) => (
          <ServiceFiles
            key={serviceId}
            serviceId={serviceId}
            files={group}
            moduleId={area}
            dateFormat={dateFormat}
            onDelete={module.id === "cloud" ? removeCloudFile : undefined}
            deleting={deleting}
          />
        ))}
      </div>
    );

  return (
    <Page
      title={t(`modules.${module.id}`)}
      navigation={navigation}
      actions={
        <>
          {module.id === "cloud" && (
            <>
              <input
                ref={uploadInput}
                type="file"
                hidden
                onChange={event => {
                  const file = event.currentTarget.files?.[0];
                  if (file) {
                    void uploadFile(file);
                  }
                }}
              />
              <Button
                icon={ArrowUp}
                disabled={uploading !== null || syncing}
                onClick={() => uploadInput.current?.click()}
              >
                {t(uploading ? "files.uploading" : "files.upload")}
              </Button>
              <Button
                icon={Folder}
                disabled={syncing || creatingFolder}
                onClick={() => {
                  setFolderName("");
                  setFolderError(false);
                  setFolderDialogOpen(true);
                }}
              >
                {t("files.newFolder")}
              </Button>
              <Button
                icon={Trash}
                trailingIcon={ExternalLink}
                onClick={() => {
                  setTrashError(false);
                  void openUrl("https://www.ecoledirecte.com").catch(() =>
                    setTrashError(true)
                  );
                }}
              >
                {t("files.trash")}
              </Button>
            </>
          )}
          <div className={styles.search}>
            <SearchField
              value={query}
              onChange={setQuery}
              placeholder={t("files.search")}
            />
          </div>
        </>
      }
    >
      {module.id === "cloud" && cloudStorage && (
        <div className={styles.storage}>
          <div className={styles.storageHead}>
            <span>{t("files.storage")}</span>
            <strong>
              {formatBytes(cloudStorage.used, formats.locale)} /{" "}
              {formatBytes(cloudStorage.quota, formats.locale)}
            </strong>
          </div>
          <div
            className={styles.storageBar}
            role="progressbar"
            aria-label={t("files.storage")}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(cloudUsage)}
          >
            <span style={{ width: `${cloudUsage}%` }} />
          </div>
          <span className={styles.storagePercent}>
            {t("files.storagePercent", {
              percent: new Intl.NumberFormat(formats.locale, {
                maximumFractionDigits: 1,
              }).format(cloudUsage),
            })}
          </span>
        </div>
      )}
      {uploading && (
        <div className={styles.uploadProgress}>
          <span aria-live="polite">
            {t("files.uploadingFile", {
              name: uploading.name,
              size: formatBytes(uploading.size, formats.locale),
            })}
          </span>
          <div
            role="progressbar"
            aria-label={t("files.uploading")}
            aria-valuetext={t("files.uploading")}
          >
            <ProgressBar progress={null} />
          </div>
        </div>
      )}
      {uploadError && (
        <p className={styles.error} role="alert">
          {t("files.uploadError")}
        </p>
      )}
      {trashError && (
        <p className={styles.error} role="alert">
          {t("files.trashError")}
        </p>
      )}
      {saveError && (
        <p className={styles.error} role="alert">
          {t("files.saveError")}
        </p>
      )}
      {deleteError && (
        <p className={styles.error} role="alert">
          {t("files.deleteError")}
        </p>
      )}
      <dialog
        ref={folderDialog}
        className={styles.folderDialog}
        onClose={onOwnClose(() => setFolderDialogOpen(false))}
      >
        <form onSubmit={event => void addFolder(event)}>
          <h2>{t("files.newFolder")}</h2>
          <label htmlFor="cloud-folder-name">{t("files.folderName")}</label>
          <input
            id="cloud-folder-name"
            autoFocus
            maxLength={80}
            required
            value={folderName}
            onChange={event => setFolderName(event.currentTarget.value)}
          />
          {folderError && (
            <p className={styles.error} role="alert">
              {t("files.folderError")}
            </p>
          )}
          <footer>
            <Button
              disabled={creatingFolder}
              onClick={() => setFolderDialogOpen(false)}
            >
              {t("dialog.cancel")}
            </Button>
            <Button type="submit" variant="primary" disabled={creatingFolder}>
              {t(
                creatingFolder ? "files.creatingFolder" : "files.createFolder"
              )}
            </Button>
          </footer>
        </form>
      </dialog>
      {body}
    </Page>
  );
}
