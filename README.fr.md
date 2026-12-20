<h1 align="center">Agent piloté par l’état de son environnement</h1>

<p align="center">
  <strong>Et si l’environnement lui-même pouvait déclencher la prochaine décision ?</strong>
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.es.md">Español</a> ·
  <strong>Français</strong>
</p>

<p align="center">
  <a href="#démarrage-rapide">Démarrage rapide</a> ·
  <a href="docs/architecture.md">Architecture</a> ·
  <a href="docs/actions.md">Actions</a> ·
  <a href="docs/adapters.md">Adaptateurs</a>
</p>

**ESDA est un framework généraliste pour créer des agents qui réagissent aux changements de leur environnement.** Le navigateur en est le premier exemple.

Dans une boucle classique, un message de l’utilisateur ou le résultat d’un outil déclenche le prochain appel au modèle. Avec ESDA, l’agent continue d’observer son environnement pendant que le modèle prépare sa réponse. **Un changement d’état peut déclencher une nouvelle décision avant même que cette réponse n’arrive.**

> **L’utilisateur fixe l’objectif. L’environnement déclenche une décision. Le modèle choisit une action et les outils l’exécutent.**

```text
   … [1] [2] [3] …
 Observation continue ━━━━ Changement d’état ━━━━▶   Le modèle décide
          ▲                                                 ┃
          ┃                                                 ┃
          ┃                                                 ▼
     Nouvel état      ◀━━ Résultat de l’action ━━━ Les outils agissent
```

La fonction `runAgent` relie un modèle et un [adaptateur d’environnement](docs/adapters.md#add-an-environment) au sein de la [boucle principale](src/core/loop.js). L’adaptateur définit ce que l’agent peut observer, les changements qui justifient une nouvelle décision et la façon de valider puis d’exécuter les actions. Une observation peut contenir du texte, des images ou les deux. Dans la [démonstration hors ligne](examples/offline.js), un autre camion occupe le quai que le modèle envisage d’utiliser. Ce seul changement déclenche une nouvelle décision. Un seul ordre est envoyé.

## Le navigateur comme premier exemple

La fonction `runBrowser` s’appuie sur cette même boucle pour piloter le navigateur à partir des seules captures d’écran. Imaginez que la page vous redirige pendant que le modèle cherche où cliquer. ESDA annule la requête en cours et envoie une nouvelle capture avec le même objectif et le même historique de conversation. [Le modèle peut alors prendre une nouvelle décision sans attendre la réponse précédente.](docs/architecture.md#watching-during-inference)

Une redirection peut interrompre l’inférence. Pour les changements visuels ordinaires sur une même page, le navigateur vérifie la cible juste avant d’agir.

Les résultats des outils restent essentiels. Après chaque série d’actions, le modèle voit quelles étapes ont été exécutées et ce qui s’affiche à l’écran. Il peut alors décider de continuer ou de terminer la tâche.

Pour produire des [données d’entraînement pour les modèles qui analysent les interfaces graphiques en continu](#entre-deux-captures-décran), vous pouvez déployer ESDA sur votre propre infrastructure et développer un enregistreur local qui synchronise les images avec les événements du clavier et de la souris.

> [!NOTE]
> **ESDA est encore au stade expérimental.** Lors des tâches longues, ESDA conserve le texte de la conversation mais retire les captures les plus anciennes du contexte du modèle. L’agent risque alors d’omettre des informations visibles uniquement sur ces images, comme un prix aperçu quelques pages plus tôt. Si la tâche exige un raisonnement complexe, il peut répéter des actions inefficaces ou tirer des conclusions erronées.
>
> Avant un déploiement commercial en production, nous devons améliorer la capacité de l’agent à retenir les informations et à se remettre des erreurs. Il reste aussi à vérifier la fiabilité et la sécurité du système en conditions réelles.

## Démarrage rapide

### 1. Installer les dépendances

Installez [Node.js](https://nodejs.org/) 22.18 ou une version ultérieure. Ouvrez un terminal dans le dossier du projet qui contient `package.json` et exécutez la commande suivante.

```sh
npm ci --ignore-scripts
```

Lancez `npm run demo` pour essayer la boucle avec un modèle simulé. La requête concernant le quai A est annulée, puis le camion est dirigé vers le quai B. Aucun navigateur, aucune clé API et aucune connexion réseau ne sont nécessaires.

### 2. Configurer le navigateur et choisir un modèle

Pour essayer l’exemple dans le navigateur, installez [ego lite](https://github.com/citrolabs/ego-lite), terminez la configuration du navigateur et vérifiez que `ego-browser skill` affiche le guide.

Consultez les [prérequis par plateforme et la configuration sous Windows](docs/platforms.md) pour le cœur du projet et l’adaptateur du navigateur.

Créez une copie privée de [config.example.json](config.example.json). Si vous disposez déjà d’un fichier `config.local.json`, modifiez-le directement.

```sh
(umask 077 && cp -n config.example.json config.local.json)
```

Ouvrez **`config.local.json`** dans un éditeur de texte. Choisissez un fournisseur et collez sa clé API entre les guillemets vides du champ `apiKey` correspondant. Laissez l’autre clé vide.

```json
{
  "defaultProvider": "deepseek",
  "deepseek": {
    "model": "deepseek-flash",
    "apiKey": ""
  },
  "openai": {
    "model": "gpt-6.1-terra",
    "apiKey": ""
  }
}
```

- Pour **DeepSeek**, conservez la valeur `"deepseek"` de `defaultProvider` et renseignez `deepseek.apiKey`. Le modèle par défaut est `deepseek-flash`.
- Pour **OpenAI**, attribuez la valeur `"openai"` à `defaultProvider` et renseignez `openai.apiKey`. Le modèle par défaut est `gpt-6.1-terra`.

Enregistrez le fichier. Les deux adaptateurs demandent la désactivation du mode de raisonnement. Git ignore le fichier local, qui contient les clés en clair. Ne placez aucun identifiant dans le fichier d’exemple.

### 3. Lancer une première tâche dans le navigateur

Vérifiez d’abord l’installation locale. Si une clé est configurée pour le fournisseur choisi, son format est contrôlé. Le diagnostic ne lance pas le navigateur et ne contacte pas le fournisseur. Vous pouvez aussi saisir la clé sans l’afficher au démarrage de la tâche.

```sh
npm start -- doctor
```

Les exemples suivants autorisent 20 requêtes au maximum par exécution, nouvelles tentatives et annulations comprises. Une requête peut produire plusieurs actions. L’exécution se termine dès que la tâche est accomplie.

Cette commande utilise le fournisseur que vous venez de choisir par défaut. Il recevra la tâche et les captures de la page de test.

```sh
npm start -- --rounds 20 --url https://example.com "Renvoie uniquement le titre principal de la page, sans le traduire."
```

Le terminal affiche le modèle, l’identifiant de session et la durée de chaque tour. ego lite ouvre [example.com](https://example.com/). Si la tâche réussit, le terminal affiche **Example Domain** et la durée totale. L’onglet se ferme automatiquement.

Pour sélectionner un fournisseur pour une seule exécution, utilisez la commande correspondant à votre clé. Le réglage par défaut reste inchangé.

**DeepSeek**

```sh
npm start -- --provider deepseek --rounds 20 --url https://example.com "Renvoie uniquement le titre principal de la page, sans le traduire."
```

**OpenAI**

```sh
npm start -- --provider openai --rounds 20 --url https://example.com "Renvoie uniquement le titre principal de la page, sans le traduire."
```

Pour lancer votre propre tâche, remplacez le texte entre guillemets et modifiez ou retirez `--url https://example.com`.

## Une décision pour plusieurs actions

OpenAI et DeepSeek peuvent décrire une recherche en une seule ligne dans le [langage de commande](docs/actions.md) d’ESDA. [ego lite](https://github.com/citrolabs/ego-lite) vérifie et exécute les étapes dans l’ordre. Regrouper ces trois actions évite deux allers-retours avec le modèle.

```text
click 420 96 || type clavier mécanique || press Enter
```

Si le clic ouvre un nouvel onglet, les étapes restantes sont abandonnées. La requête suivante contient une nouvelle capture et un compte rendu d’exécution. La mention `step 2` renvoie au texte de la deuxième étape de la proposition initiale.

```text
Executed 1/3 · click 420 96
Skipped · type (step 2) || press Enter
```

Le modèle peut réévaluer la situation sans répéter le clic. Il renvoie `done` avec sa réponse pour terminer ou `ask` pour passer la main à une personne. ESDA autorise deux frappes consécutives sur les [touches de navigation](docs/actions.md#navigation-keys). Avant la troisième, le modèle doit revoir l’écran et prendre une nouvelle décision.

- **Identité de la page.** Un changement de page, d’onglet ou de zone visible peut invalider une décision en cours. Les tours annulés ne figurent pas dans la conversation.
- **Mouvement.** La comparaison locale des images permet de repérer les mouvements récurrents, par exemple une vidéo. Avant d’envoyer une action, le pilote vérifie la page active et les pixels autour de la cible du clic.
- **Coordonnées.** Un curseur rose accompagné de ses coordonnées sert de repère sur chaque image envoyée au modèle. ESDA redimensionne une copie de la capture, puis convertit les coordonnées choisies par le modèle à l’échelle de la zone visible d’origine.
- **Historique.** Le texte des tours acceptés reste dans la conversation. Au bout de 25 tours acceptés, ESDA retire les images des 15 plus anciens. La requête suivante contient les 10 derniers groupes d’images et l’observation actuelle.

Le [guide des actions](docs/actions.md) détaille le défilement, le glisser-déposer, la saisie de texte et les captures intermédiaires. Un emplacement est prévu pour un futur pilote [Chrome](src/environments/chrome/README.md).

## Entre deux captures d’écran

Les deux captures montrent un bouton **Enregistrer**. Sur quelques images intermédiaires, son libellé passe brièvement à **Enregistré**. Ce bref changement permet à l’agent de savoir que le premier clic a fonctionné.

Votre enregistreur pourrait conserver toutes les images échantillonnées avant la sélection des images clés. Une [chronologie commune](docs/architecture.md#from-keyframes-to-streaming-observations) montrerait les propositions du modèle, les actions reçues par le navigateur et les changements à l’écran. Un **modèle qui analyse les interfaces graphiques en continu** pourrait apprendre, à partir de ces séquences, quand agir, quand attendre et comment vérifier le résultat d’une action.

L’option intégrée `--replay` enregistre une sélection de captures, les réponses, les vérifications et les durées pour faciliter le débogage. L’enregistrement de la séquence complète et l’export des données d’entraînement nécessitent un développement spécifique.

## Configuration avancée

| Fournisseur | Modèle par défaut                                                              | Variable d’environnement | Paramètre de raisonnement                                                                                                                                  |
| ----------- | ------------------------------------------------------------------------------ | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DeepSeek    | `deepseek-flash`                                                               | `DEEPSEEK_API_KEY`       | [`thinking.type = "disabled"`](https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/)                                                                  |
| OpenAI      | [`gpt-6.1-terra`](https://developers.openai.com/api/docs/models/gpt-6.1-terra) | `OPENAI_API_KEY`         | [`reasoning.effort = "none"` pour Responses et `reasoning_effort = "none"` pour Chat Completions](https://developers.openai.com/api/docs/guides/reasoning) |

- L’interface en ligne de commande (CLI) lit `config.local.json` dans le répertoire d’installation d’ESDA. Utilisez `--config PATH` pour choisir un autre fichier.
- La variable d’environnement du fournisseur choisi est prioritaire sur la clé locale. Si aucune des deux n’est renseignée, la CLI vous demande la clé et masque votre saisie.
- Pour changer de modèle, modifiez le champ `model` du fournisseur ou passez `--model ID` pour une seule exécution. Choisissez un modèle de vision compatible avec le réglage indiqué dans le tableau. Si le service refuse ce réglage, ESDA ne relance pas la requête en activant le raisonnement.
- Pour OpenAI, ESDA utilise Responses par défaut. Passez `--api chat` pour utiliser Chat Completions. Un serveur personnalisé indiqué avec `--provider openai --api chat --base-url https://your-host.example/v1` reçoit la clé API, la tâche et les captures. Utilisez uniquement des serveurs de confiance.

## Suspendre, reprendre et examiner une tâche

```sh
npm start -- --keep --replay --rounds 20 "Trouve le titre principal sur example.com."
npm start -- --resume SESSION_ID --keep --replay "J’ai terminé l’étape manuelle."
```

La deuxième commande est réservée aux tâches en pause. Remplacez `SESSION_ID` par l’identifiant de session et conservez le même fournisseur, le même point de terminaison et le même modèle. La reprise redonne le contrôle à l’agent. Si l’envoi d’une action a été interrompu, vérifiez la page avant de passer `--verified`.

| Option             | Effet                                                                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `--keep`           | Laisse l’onglet de résultat ouvert en cas de réussite                                                                                    |
| `--replay`         | Enregistre une chronologie HTML consultable hors ligne avec les images envoyées au modèle, ses propositions, les contrôles et les durées |
| `--single`         | Limite le modèle à une action par tour                                                                                                   |
| `--rounds N`       | Réduit le nombre de requêtes de cette exécution dans la limite du budget cumulé                                                          |
| `--inline-images`  | Intègre les images à la requête DeepSeek sans créer de fichiers temporaires sur le serveur                                               |
| `--directory PATH` | Change le répertoire de stockage des sessions, par défaut `~/.esda`                                                                      |
| `--help`           | Affiche toutes les options, dont celles de détection des mouvements et de surveillance pendant l’inférence                               |

Les limites se cumulent sur toutes les reprises d’une même tâche, avec un maximum de **500 requêtes au modèle, 1 250 entrées et 30 minutes d’exécution active**. Les nouvelles tentatives et les annulations comptent aussi. Une pause renvoie le code de sortie 2. La CLI affiche la durée et la consommation de jetons ainsi que, si les données sont disponibles, le taux de succès du cache et le coût estimé des requêtes DeepSeek Flash.

## SDK JavaScript

Le paquet exporte des modules ES et des déclarations de types TypeScript. Vous pouvez exécuter cet exemple depuis le dépôt. Créez un adaptateur de modèle par tâche. Le SDK lit directement les options fournies et ignore la configuration de la CLI.

```js
import { openai, runBrowser } from 'environment-state-driven-agent';

const result = await runBrowser({
  goal: 'Lis le titre de la page et renvoie-le.',
  url: 'https://example.com',
  model: openai({ apiKey: process.env.OPENAI_API_KEY }),
  rounds: 20,
});

console.log(result.status, result.message);
```

Vous pouvez remplacer le modèle par `deepseek({ apiKey: process.env.DEEPSEEK_API_KEY })` ou fournir un environnement personnalisé à [`runAgent`](docs/adapters.md). Le [point d’entrée du cœur](src/core/loop.js) fonctionne sans charger les bibliothèques de traitement d’images.

## Données et sécurité

Le fournisseur choisi reçoit les captures, les propositions acceptées, le texte de l’utilisateur et les retours d’exécution. OpenAI reçoit des images WebP intégrées à la requête. Par défaut, l’adaptateur DeepSeek envoie chaque image distincte une fois par exécution, demande une expiration au bout d’une heure et tente de la supprimer à la fin. La clé du modèle n’est jamais transmise au processus qui pilote le navigateur.

Les données locales de reprise sont en clair et sont supprimées en cas de réussite. Les enregistrements facultatifs restent disponibles après la fin de la tâche et peuvent contenir du texte sensible, des captures et des réponses rejetées. Gardez-les privés et consultez les [consignes de sécurité](SECURITY.md) avant d’utiliser de vrais comptes.

## Démonstration hors ligne et développement

La [démonstration hors ligne](examples/offline.js) se termine par `3 requests · 1 input`. La première requête est annulée, la deuxième dirige le camion vers le quai B et la troisième confirme le résultat.

```sh
npm run demo
```

```sh
npm run check
npm run test:ego
```

La première commande vérifie le formatage, l’analyse statique et les types publics, puis lance les tests hors ligne et la démonstration. La deuxième, facultative, pilote un navigateur local sur une page de test accessible via l’interface de bouclage. Elle utilise des règles visuelles déterministes et nécessite ego lite, sans clé API.

[Feuille de route](docs/roadmap.md) · [Plan d’évaluation](docs/benchmarks.md) · [Journal des modifications](CHANGELOG.md)

[Contribuer](CONTRIBUTING.md) · [Sécurité](SECURITY.md) · [Licence MIT](LICENSE)
