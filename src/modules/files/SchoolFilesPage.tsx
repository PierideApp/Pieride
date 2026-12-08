import { Folder } from "@getpapillon/papicons";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { AttachmentList } from "@/components/AttachmentList/AttachmentList";
import { Button } from "@/components/Button/Button";
import { Card } from "@/components/Card/Card";
import { EmptyState } from "@/components/EmptyState/EmptyState";
import { Page } from "@/components/Page/Page";
import { SearchField } from "@/components/SearchField/SearchField";
import { Section } from "@/components/Section/Section";
import { SettingRow } from "@/components/SettingRow/SettingRow";
import { Spinner } from "@/components/Spinner/Spinner";
import { useDateFormats } from "@/hooks/useFormats";
import { useOpenAttachment } from "@/hooks/useOpenAttachment";
import type { ModulePageProps } from "@/modules/registry";
import { accountManager } from "@/services";
import type { AvailableFile } from "@/services/account-manager";
import type { DownloadableFile } from "@/services/shared/models";
import { useAccountStore } from "@/stores/accounts";
import { useSyncStore } from "@/stores/sync";

import styles from "./files.module.scss";

function ServiceFiles({
  serviceId,
  files,
  moduleId,
  dateFormat,
}: {
  serviceId: string;
  files: AvailableFile[];
  moduleId: DownloadableFile["module"];
  dateFormat: Intl.DateTimeFormat;
}) {
  const { t } = useTranslation();
  const attachments = files.map(file => file.attachment);
  const byUrl = new Map(files.map(file => [file.attachment.url, file]));
  const actions = useOpenAttachment(serviceId, attachments, attachment => {
    const file = byUrl.get(attachment.url);
    return {
      module: t(`modules.${moduleId}`),
      subject: file?.path.join(" – ") || undefined,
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
      {...actions}
    />
  );
}

export function SchoolFilesPage({ module }: ModulePageProps) {
  const { t } = useTranslation();
  const accountId = useAccountStore(state => state.currentAccountId);
  const syncing = useSyncStore(state => state.syncing);
  const syncVersion = useSyncStore(state => state.versions.sync);
  const formats = useDateFormats();
  const dateFormat = new Intl.DateTimeFormat(formats.locale, {
    dateStyle: "long",
  });
  const [query, setQuery] = useState("");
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
          />
        ))}
      </div>
    );

  return (
    <Page
      title={t(`modules.${module.id}`)}
      navigation={navigation}
      actions={
        <div className={styles.search}>
          <SearchField
            value={query}
            onChange={setQuery}
            placeholder={t("files.search")}
          />
        </div>
      }
    >
      {body}
    </Page>
  );
}
