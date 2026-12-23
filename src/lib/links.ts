// Liens ouverts dans le navigateur de l'ordinateur.
import { invoke } from "@tauri-apps/api/core";

const REPOSITORY = "https://github.com/PierideApp/Pieride";

export const LINKS = {
  repository: REPOSITORY,
  contributors: `${REPOSITORY}/graphs/contributors`,
  issues: `${REPOSITORY}/issues/new/choose`,
  releases: `${REPOSITORY}/releases`,
  license: `${REPOSITORY}/blob/main/LICENSE`,
  translate: `${REPOSITORY}/tree/main/src/locales`,
  papillon: "https://github.com/PapillonApp/Papillon",
} as const;

export const openUrl = (url: string) => invoke<void>("open_url", { url });

export const openLink = (link: keyof typeof LINKS) => openUrl(LINKS[link]);
