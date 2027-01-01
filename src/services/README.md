# services

- `shared/` : modèles communs, `Capabilities`, interface `SchoolServicePlugin`.
- `account-manager.ts` : point d'entrée unique pour les données. Choisit le service selon la capability, se replie sur le cache, gère plusieurs comptes. Une donnée n'est pas redemandée au service moins de 30 minutes après sa dernière synchro (`SYNC_INTERVAL`). Le week-end, les cours et les tâches de la semaine suivante sont pris aussi.
- `changes.ts` : ce qui est nouveau entre deux synchros (notes, cours à venir, actualités), sans se fier à l'identifiant du service, qui peut changer. Lu par `app/notices.ts`.
- Un dossier par service : `pronote/`, `ecoledirecte/`, `skolengo/`, `appscho/`, `multi/`, `ical/`, `turboself/`, `ard/`, `izly/`, `alise/`.
- `mock/` : des données fictives (emploi du temps, devoirs, notes), sans réseau ni trousseau, pour travailler sur les écrans sans compte scolaire. En dev seulement : l'app publiée ne le contient pas. On l'attache depuis Paramètres > Développeur.
- `ical/` : un calendrier externe en lecture seule (issue #58). L'adresse complète est le secret du service (trousseau) ; la base ne garde que son origine dans `services.instance_url`. Le fichier est téléchargé à chaque synchro, lu avec `ical.js` (chargée à la demande), ses événements vont dans `courses` avec `all_day` et `description`, sans créer de matière. Un lien mort (401, 403, 404) est un `ServiceUnavailable`, jamais une `AuthenticationError`.

Ajouter un service = un dossier qui implémente `SchoolServicePlugin` et déclare ses `Capabilities`. Toutes ses requêtes passent par la couche réseau de [`../lib`](../lib).

## Déboguer un service

Sous `pnpm tauri dev`, chaque requête et chaque résultat s'affichent dans la console de la WebView (clic droit > Inspecter). Il n'y a rien à brancher : toute requête qui passe par `fetch`, `fetcher` ou `pronoteFetcher` est détaillée. Filtre la console sur `[ecoledirecte]`, `[pronote]`, ou `[http]` pour un service non déclaré, et sur `refusé` ou `échec` pour les erreurs.

- **La requête** : `paramètres`, `en-têtes`, `envoyé` et `reçu`.
- **`↳ GRADES.getGradesForPeriod`** : ce que le service rend à l'AccountManager. À comparer avec `reçu` pour vérifier un mapper.

Pour un affichage plus lisible, ajoute une entrée à `SERVICE_TRACES` ([`shared/devlog.ts`](shared/devlog.ts)). Tous les champs sont facultatifs :

| Champ      | Rôle                                                                                 |
| ---------- | ------------------------------------------------------------------------------------ |
| `hosts`    | domaines fixes du service, sous-domaines compris                                     |
| `name`     | nom affiché de la requête                                                            |
| `hidden`   | chemins (ou noms, pour `deferred`) au contenu jamais affiché, en plus des connexions |
| `hidePath` | cache le chemin et les paramètres, quand l'adresse elle-même est un secret (iCal)    |
| `failure`  | l'erreur lue dans la réponse, quand le service répond 200 malgré un refus            |
| `decode`   | rend lisible un texte encodé (Base64…)                                               |
| `deferred` | requêtes chiffrées, que la bibliothèque montre elle-même une fois lues (pawnote)     |

Une adresse propre à un compte est rattachée à son service par `allowInstance(url, kind)`.

Mots de passe, jetons, cookies et contenu des connexions sont masqués (`***`), et rien de tout cela n'existe dans l'app publiée. Si un secret propre à ton service s'affiche quand même, complète `SENSITIVE` dans [`../lib/devlog.ts`](../lib/devlog.ts), avec un test. Un secret se reconnaît au nom de son champ : rangé en `{ name: "token", value: "…" }`, il n'est pas masqué. Les noms et les notes restent en clair : ne publie ni capture ni copie de la console avec de vraies données d'élève.
