import { Client } from "@blockshub/blocksdirecte";

import { resizeImage } from "@/lib/image";

import { AuthenticationError } from "../shared/errors";
import type { FileModule } from "../shared/models";
import type { ConnectService } from "../shared/plugin";
import {
  downloadEcoledirecteAttachment,
  ecoledirecteCapabilities,
} from "./data";
import { getEcoledirecteFiles } from "./files";
import { EcoledirecteSession, parseEcoledirecteSecret } from "./session";

/** Service ÉcoleDirecte branché sur l'AccountManager et ses tables hors ligne. */
export const connectEcoledirecte: ConnectService = async (
  _service,
  secret,
  saveSecret
) => {
  const parsed = parseEcoledirecteSecret(secret);
  if (!parsed) {
    throw new AuthenticationError("Secret ÉcoleDirecte illisible");
  }
  const session = new EcoledirecteSession(new Client(), parsed, saveSecret);
  await session.open();
  const capabilities = {
    ...ecoledirecteCapabilities(session),
    FILES: {
      getDownloadableFiles: (modules: readonly FileModule[]) =>
        getEcoledirecteFiles(session, modules),
    },
  };
  return {
    kind: "ecoledirecte",
    capabilities,
    downloadAttachment: attachment =>
      downloadEcoledirecteAttachment(session, attachment),
    getProfilePhoto: async () => {
      const photo = await session.getProfilePhoto();
      return photo ? resizeImage(photo, 2048) : undefined;
    },
  };
};
