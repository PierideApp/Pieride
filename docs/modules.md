# Modules

Chaque page de la barre latérale est un **module**. Un module s'affiche seulement si trois conditions sont réunies :

1. **L'équipe l'a activé.** Chaque module a un statut fixé dans le code : `stable`, `beta` ou `off`. Un module `off` n'existe pas pour l'utilisateur, ce qui permet de livrer une page en préparation sans la montrer.
2. **Un service du compte sait le fournir.** Le module déclare les capabilities dont il a besoin. Il apparaît si au moins un service lié au compte en cours en déclare une.
3. **L'utilisateur ne l'a pas masqué.** Dans Paramètres > Barre latérale, pour chaque compte, comme `disabledTabsByAccount` dans Papillon (`hiddenModules` dans `src/stores/settings.ts`). L'Accueil ne se masque pas : c'est la page d'ouverture.

**Masquer un module le désactive pour ce compte.** Ses données ne sont plus demandées au service, son widget quitte l'Accueil (il reviendra à sa place) et ses erreurs de synchro ne comptent plus dans la barre latérale. Ce qui est en base reste : réafficher le module le montre tout de suite, puis relance la synchro. Une donnée lue par deux modules reste synchronisée tant que l'un d'eux est affiché (`syncs` ci-dessous). Si tous les modules d'un service sont masqués, l'app s'y connecte quand même une fois par lancement, sans rien demander : PRONOTE ne renouvelle le jeton qu'à la connexion.

**Masquer un calendrier iCal le fait disparaître partout pour ce compte** (Cours, Accueil, palette de commandes, coup d'œil de la barre des tâches), comme un module masqué : il n'est plus synchronisé, ses données restent en base, et le réafficher le montre tout de suite. Un événement iCal n'est pas un cours : il ne compte pas dans « cours restants », ne crée pas de matière et n'apparaît ni dans le coup d'œil ni dans la palette, même affiché.

Un **compte** est une personne avec ses services liés : par exemple PRONOTE + TurboSelf pour Camille. La barre latérale change donc quand on change de compte.

## Les modules

| Module     | Capabilities nécessaires (une suffit) | Données synchronisées (`syncs`) | Fourni par                                                                     | Statut                              |
| ---------- | ------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------- |
| Accueil    | aucune                                | aucune (celles des widgets)     | toujours                                                                       | stable                              |
| Cours      | `TIMETABLE`, ou un calendrier         | `TIMETABLE`, `HOMEWORK`         | PRONOTE, ÉcoleDirecte, Skolengo, APPSCHO, ESUP Multi, iCal, calendriers locaux | stable                              |
| Tâches     | `HOMEWORK`                            | `HOMEWORK`                      | PRONOTE, ÉcoleDirecte, Skolengo                                                | stable                              |
| Notes      | `GRADES`                              | `GRADES`                        | PRONOTE, ÉcoleDirecte, Skolengo                                                | stable                              |
| Actualités | `NEWS`                                | `NEWS`                          | PRONOTE, ÉcoleDirecte, Skolengo, APPSCHO, ESUP Multi                           | stable                              |
| Assiduité  | `ATTENDANCE`                          | `ATTENDANCE`                    | PRONOTE, ÉcoleDirecte, Skolengo                                                | stable                              |
| Messagerie | `CHAT_READ`                           |                                 | PRONOTE, Skolengo                                                              | **off** (pas d'écran dans Papillon) |

Cours lit les devoirs (détail d'un cours, vue jour). Assiduité range les absences dans les périodes de la vie scolaire, enregistrées avec elles : elle ne lit pas les notes. Chaque widget de l'Accueil suit son module.

Comme « Mes événements » existe toujours, Cours est en pratique toujours disponible, y compris pour un compte hors ligne.

**La cantine n'est pas un module.** Les capabilities `CANTEEN_*` (TurboSelf, ARD, Izly, Alise) et `CANTEEN_MENU` (PRONOTE) alimentent des éléments d'autres modules : la pause méridienne dans Cours, le raccourci et la fenêtre « Réserver la semaine » sur l'Accueil. Ces éléments suivent la même règle : ils n'apparaissent que si un service du compte les fournit.

## Exemples

| Compte            | Services liés       | Barre latérale                                                          |
| ----------------- | ------------------- | ----------------------------------------------------------------------- |
| Camille, lycéenne | PRONOTE + TurboSelf | Accueil, Cours, Tâches, Notes, Actualités, Assiduité ; repas dans Cours |
| Étudiant          | APPSCHO + Izly      | Accueil, Cours, Actualités ; solde Izly sur l'Accueil                   |
| Compte hors ligne | aucun               | Accueil, Cours (événements et calendriers iCal)                         |

## Dans le code

Un simple tableau de modules, pas de système de plugins ni de chargement dynamique :

```ts
// src/modules/registry.ts
export const MODULES: readonly ModuleManifest[] = [
  {
    id: "accueil", // clé i18n `modules.accueil`, chemin `/`
    icon: Home,
    page: AccueilPage, // src/modules/accueil/AccueilPage.tsx
    requires: [], // quand le module apparaît
    syncs: [], // ce qu'il lit : la synchro ne demande que les données des modules affichés
    status: "stable",
    group: "main",
  },
  {
    id: "notes",
    icon: Pie,
    page: NotesPage,
    requires: ["GRADES"],
    syncs: ["GRADES"],
    status: "stable",
    group: "main",
  },
  // …
];

// Modules affichés : capabilities des services du compte, moins ceux masqués,
// groupe par groupe dans l'ordre choisi
export function visibleModules(capabilities, hidden = [], order = []) {
  return MODULES.filter(
    module =>
      module.status !== "off" &&
      !hidden.includes(module.id) &&
      (module.requires.length === 0 ||
        module.requires.some(capability => capabilities.has(capability)))
  ).sort(/* groupe, puis place dans `order` */);
}
```

- Chaque module vit dans son dossier `src/modules/<id>/` : sa page, ses composants, ses hooks.
- Le routeur ne déclare que les routes des modules visibles. Une adresse vers un module caché affiche l'état « Page introuvable ».
- L'utilisateur réordonne les modules de chaque compte dans Paramètres > Barre latérale (`moduleOrder` dans `src/stores/settings.ts`), sans les faire changer de groupe. Les raccourcis `Ctrl/⌘ 1` à `9` suivent cet ordre.
- Un module peut afficher une pastille dans la barre latérale (`badge`, une fonction qui compte dans la base, comme les tâches à faire). L'utilisateur peut couper les pastilles.
- Un module `beta` s'affiche avec une pastille « Bêta » dans la barre latérale.
- Ajouter un module = un dossier dans `src/modules/` + une ligne dans `MODULES`.
