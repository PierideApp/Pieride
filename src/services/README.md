# services

- `shared/` : modèles communs, `Capabilities`, interface `SchoolServicePlugin`.
- `account-manager.ts` : point d'entrée unique pour les données. Choisit le service selon la capability, se replie sur le cache, gère plusieurs comptes. Une donnée n'est pas redemandée au service moins de 30 minutes après sa dernière synchro (`SYNC_INTERVAL`).
- Un dossier par service : `pronote/`, `ecoledirecte/`, `skolengo/`, `appscho/`, `multi/`, `ical/`, `turboself/`, `ard/`, `izly/`, `alise/`.
- `mock/` : des données fictives (emploi du temps, devoirs, notes), sans réseau ni trousseau, pour travailler sur les écrans sans compte scolaire. En dev seulement : l'app publiée ne le contient pas. On l'attache depuis Paramètres > Développeur.
- `ical/` : un calendrier externe en lecture seule (issue #58). L'adresse complète est le secret du service (trousseau) ; la base ne garde que son origine dans `services.instance_url`. Le fichier est téléchargé à chaque synchro, lu avec `ical.js` (chargée à la demande), ses événements vont dans `courses` avec `all_day` et `description`, sans créer de matière. Un lien mort (401, 403, 404) est un `ServiceUnavailable`, jamais une `AuthenticationError`.

Ajouter un service = un dossier qui implémente `SchoolServicePlugin` et déclare ses `Capabilities`. Toutes ses requêtes passent par la couche réseau de [`../lib`](../lib).
