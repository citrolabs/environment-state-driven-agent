<h1 align="center">Agent piloté par l’état de son environnement</h1>

<p align="center">
  <strong>Laissez l’environnement guider l’agent.</strong>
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

Dans une boucle classique fondée sur les appels d’outils, une instruction de l’utilisateur, le résultat d’un outil ou un événement prédéfini déclenche généralement un appel au modèle. C’est souvent l’agent qui prend l’initiative d’observer son environnement. Par exemple, un agent de navigation appelle un outil pour capturer l’écran. La mention « Enregistré » peut apparaître puis disparaître entre deux captures.

L’[adaptateur d’environnement](docs/adapters.md#add-an-environment) d’ESDA suit cette évolution et transmet les mises à jour pertinentes à l’agent sans attendre qu’il les demande. Un changement peut à lui seul déclencher la décision suivante.

**Toute entrée peut se comprendre comme un changement d’état de l’environnement.** Nous souhaitons passer d’événements ponctuels à une suite continue d’instantanés que l’environnement transmet à l’agent. Chaque instantané regroupe tout ce qui est observable dans l’environnement à un moment donné, même si aucun événement ne se produit.

> **L’environnement évolue. L’agent s’adapte en continu.**

```text
     [1] [2] [3] …
 L’adaptateur surveille ────── Nouvel état ───────▶ L’agent reçoit l’état
           ▲                                                  │
           │                                                  ▼
     Environnement      ◀── Les outils agissent ───    L’agent décide
```

ESDA est un framework généraliste pour créer des agents. L’automatisation du navigateur en est la première application. [Essayer la boucle principale hors ligne](examples/offline.js).

## Du flux quasi continu au traitement natif du flux complet

Un modèle entraîné à traiter le flux de façon native pourrait recevoir [toutes les images dans l’ordre](#entre-deux-captures-décran), y compris pendant les périodes sans changement. Il apprendrait lui-même à quoi prêter attention, quand agir et quelle action choisir.

La plupart des modèles de langage actuels apprennent à interagir par tours, avec une entrée fixe pour chaque réponse. ESDA utilise un flux quasi continu pour adapter la séquence d’images à ce mode d’interaction.

**Le suivi de l’environnement et l’inférence du modèle se déroulent en parallèle.** Avec `runBrowser`, pendant que le modèle prépare sa réponse, l’adaptateur continue à capturer l’écran à intervalles rapprochés et à comparer les images localement. Il ne transmet que les images clés, par exemple celle où l’affichage se stabilise après un changement important.

L’adaptateur décide aussi s’il faut interrompre l’inférence en cours. Si le navigateur change de page ou si la zone visible change de taille, la [boucle principale](src/core/loop.js) peut annuler la requête et en lancer une autre avec la dernière capture, l’objectif initial et l’historique de la conversation.

## L’agent de navigation

**L’agent de navigation d’ESDA fonctionne de bout en bout, de l’image affichée à l’écran aux actions à la souris et au clavier.** Le modèle reçoit le contenu de la page uniquement sous forme de captures d’écran. La capture suivante lui permet de vérifier le résultat de chaque série d’actions.

### Pourquoi s’appuyer uniquement sur la vision ?

Quand vous passez d’un tableur de bureau à sa version web, vous savez déjà sélectionner une plage de cellules. Vous faites glisser la souris et vérifiez la zone en surbrillance. Vous pouvez le faire sans savoir comment le logiciel représente une cellule en interne.

Un tableur peut associer un élément HTML du DOM à chaque cellule. Un autre peut dessiner toute la grille dans un seul canevas. Une application de bureau peut exposer une arborescence de contrôles natifs. Si l’agent dépend de ces représentations intermédiaires, chacune peut nécessiter une couche logicielle dédiée pour lire l’état et exécuter les actions, ainsi qu’un entraînement spécifique pour apprendre au modèle à s’en servir.

**L’écran est l’interface commune à ces trois applications.** En nous inspirant de [The Bitter Lesson](https://www.cs.utexas.edu/~eunsol/courses/data/bitter_lesson.pdf), de Rich Sutton, nous souhaitons entraîner un seul modèle sur des séquences de captures d’écran et d’actions issues de différentes applications. Pour tester cette idée, on peut vérifier si le modèle qui a appris à sélectionner des cellules dans un tableur sait le faire dans un autre qu’il découvre.

### Comment un changement de page déclenche la décision suivante

Vous demandez à l’agent de télécharger un rapport. La page indique « Génération en cours ». Pendant que le modèle décide de la suite, le site redirige automatiquement le navigateur vers la page de téléchargement. **Cette redirection suffit à [déclencher le prochain appel au modèle](docs/architecture.md#watching-during-inference).** L’agent n’a encore envoyé aucune commande au navigateur. Le modèle reçoit la nouvelle capture et peut cliquer sur « Télécharger ».

```text
                     Environment
                          │
     Suivre l’écran et détecter les changements
        Vérifier la validité et la stabilité
                          │
                          ▼
             Transmettre le nouvel état
                          │
                          ▼
                        Agent
                          │
            ┌─────────────┼─────────────┐
            ▼             ▼             ▼
         Action         Idle          Done
            │             │
            ▼             │
        Exécuter          │
            │             │
            └──────┬──────┘
                   ▼
              Environment
```

Si la génération du rapport se poursuit au moment de répondre, le modèle peut renvoyer `idle` seul. Le navigateur ne reçoit aucune commande. L’adaptateur continue les captures et envoie la dernière image dès que l’écran se stabilise après un changement ou que le délai est écoulé.

Une bannière animée sur la même page laisse généralement l’inférence se poursuivre. L’adaptateur vérifie la cible du clic juste avant de l’envoyer. Après chaque série d’actions, la requête suivante inclut une nouvelle capture et un compte rendu des étapes exécutées ou ignorées.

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

> [!TIP]
> Pour les tâches interactives dans le navigateur, nous recommandons en priorité **DeepSeek Flash**, puis **GPT-6.1 Terra**. Lors de nos essais avec ESDA, c’est avec Flash que le délai entre l’envoi d’une capture et la réception de l’action suivante a été le plus court. La page a donc moins de temps pour changer.

Pour essayer l’exemple dans le navigateur, installez [ego lite](https://github.com/citrolabs/ego-lite), terminez la configuration du navigateur et vérifiez que `ego-browser skill` affiche le guide.

Consultez les [prérequis par plateforme et la configuration sous Windows](docs/platforms.md) pour le cœur du projet et l’adaptateur du navigateur.

Si vous utilisez votre compte ChatGPT dans Codex, vous pouvez ignorer la configuration des clés. Pour utiliser Terra, ajoutez `--provider codex --model gpt-6.1-terra` à la commande `doctor` et à celle qui lance la tâche à l’étape 3. Le modèle par défaut de [Codex](docs/platforms.md#codex-with-chatgpt-sign-in) est GPT-6.3 Astra.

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
    "effort": "none",
    "timeoutMs": 60000,
    "apiKey": ""
  },
  "openai": {
    "model": "gpt-6.3-astra",
    "effort": "auto",
    "timeoutMs": 60000,
    "apiKey": ""
  },
  "codex": {
    "model": "gpt-6.3-astra",
    "effort": "auto",
    "timeoutMs": 60000
  }
}
```

- Pour **DeepSeek**, conservez la valeur `"deepseek"` de `defaultProvider` et renseignez `deepseek.apiKey`. Le modèle par défaut est `deepseek-flash`.
- Pour **OpenAI**, attribuez la valeur `"openai"` à `defaultProvider` et renseignez `openai.apiKey`. Pour utiliser Terra, réglez `openai.model` sur `"gpt-6.1-terra"` et laissez `effort` sur `"auto"`.

Enregistrez le fichier. Git ignore le fichier local, qui contient les clés en clair. Ne placez aucun identifiant dans le fichier d’exemple.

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

**DeepSeek Flash**

```sh
npm start -- --provider deepseek --model deepseek-flash --rounds 20 --url https://example.com "Renvoie uniquement le titre principal de la page, sans le traduire."
```

**GPT-6.1 Terra (OpenAI API)**

```sh
npm start -- --provider openai --model gpt-6.1-terra --rounds 20 --url https://example.com "Renvoie uniquement le titre principal de la page, sans le traduire."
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

Le modèle peut réévaluer la situation sans répéter le clic. Il renvoie `done` avec sa réponse pour terminer ou `ask` pour passer la main à une personne. Après deux frappes consécutives sur les [touches de navigation](docs/actions.md#navigation-keys), ESDA transmet une nouvelle capture au modèle pour qu’il décide si une troisième frappe est nécessaire.

- **Identité de la page.** Un changement de page, d’onglet ou de zone visible peut invalider une décision en cours. Les tours annulés ne figurent pas dans la conversation.
- **Mouvement.** La comparaison locale des images permet de repérer les mouvements récurrents, par exemple une vidéo. Avant d’envoyer une action, le pilote vérifie la page active et les pixels autour de la cible du clic.
- **Coordonnées.** Un curseur rose et quatre croix cyan servent de repères sur chaque image envoyée au modèle. Chaque croix indique les coordonnées de son centre. ESDA redimensionne une copie de la capture, puis convertit les coordonnées choisies par le modèle à l’échelle de la zone visible d’origine.
- **Historique.** Le texte des tours acceptés reste dans la conversation. Au bout de 25 tours acceptés, ESDA retire les images des 15 plus anciens. La requête suivante contient les 10 derniers groupes d’images et l’observation actuelle.

Le [guide des actions](docs/actions.md) détaille le défilement, le glisser-déposer, la saisie de texte et les vérifications effectuées avant chaque action. Un emplacement est prévu pour un futur pilote [Chrome](src/environments/chrome/README.md).

## Entre deux captures d’écran

Imaginez que le modèle reçoive deux captures où le bouton indique « Enregistrer ». Entre les deux, le libellé évolue ainsi **Enregistrer → Enregistrement… → Enregistré → Enregistrer**. Le compte rendu confirme que le clic a été envoyé. Seules les images intermédiaires montrent que l’enregistrement a réussi.

Si vous déployez ESDA sur votre propre infrastructure, vous pouvez développer un enregistreur local qui conserve chaque image avant la sélection des images clés. Placez les images, les décisions du modèle, les entrées clavier et souris réellement envoyées et les résultats d’exécution sur une [chronologie commune](docs/architecture.md#from-keyframes-to-streaming-observations).

Ces séquences pourraient servir à entraîner un **modèle qui traite nativement le flux d’une interface graphique**. Dans cet exemple, il apprendrait à patienter pendant l’enregistrement, à repérer la brève confirmation et à éviter un nouvel envoi lorsque le bouton reprend son aspect initial.

L’option intégrée `--replay` enregistre une sélection de captures, les réponses, les vérifications et les durées pour faciliter le débogage. L’enregistrement de la séquence complète et l’export des données d’entraînement nécessitent un développement spécifique.

## Configuration avancée

| Fournisseur                                           | Modèle par défaut                                                              | Authentification   | Paramètre de raisonnement                                                                                                                                |
| ----------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DeepSeek                                              | `deepseek-flash`                                                               | `DEEPSEEK_API_KEY` | [`thinking.type = "disabled"`](https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/)                                                                |
| OpenAI                                                | [`gpt-6.3-astra`](https://developers.openai.com/api/docs/models/gpt-6.3-astra) | `OPENAI_API_KEY`   | [`reasoning.effort = "low"` pour Responses et `reasoning_effort = "low"` pour Chat Completions](https://developers.openai.com/api/docs/guides/reasoning) |
| [Codex](docs/platforms.md#codex-with-chatgpt-sign-in) | `gpt-6.3-astra`                                                                | Compte ChatGPT     | `low`                                                                                                                                                    |

- L’interface en ligne de commande (CLI) lit `config.local.json` dans le répertoire d’installation d’ESDA. Utilisez `--config PATH` pour choisir un autre fichier.
- La variable d’environnement du fournisseur choisi est prioritaire sur la clé locale. Si aucune des deux n’est renseignée, la CLI vous demande la clé et masque votre saisie.
- Réglez `model`, `effort` et `timeoutMs` par fournisseur ou utilisez `--model`, `--effort` et `--timeout-ms`. Avec `auto`, Astra utilise `low` et Terra utilise `none`. Chaque tentative est limitée à 60 secondes par défaut. ESDA peut réessayer deux fois avec une nouvelle capture.
- Pour OpenAI, ESDA utilise Responses par défaut. Passez `--api chat` pour utiliser Chat Completions. Un serveur personnalisé indiqué avec `--provider openai --api chat --base-url https://your-host.example/v1` reçoit la clé API, la tâche et les captures. Utilisez uniquement des serveurs de confiance.

## Modifier une tâche en cours

Dans un autre terminal sous macOS ou Linux, remplacez `SESSION_ID` par l’identifiant de session. La première commande précise la tâche. La seconde remplace l’objectif et efface l’historique du modèle.

```sh
npm start -- --steer SESSION_ID "Réduis la taille des pas."
npm start -- --steer SESSION_ID --replace "Arrête le mouvement et décris la vue actuelle."
```

Les actions déjà envoyées restent effectives et les compteurs restent cumulés. Un [client vocal](docs/adapters.md#send-live-instructions) peut transmettre le texte final via `onReady` ou `sendMessage`.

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
| `--no-watch`       | Désactive les captures pendant l’inférence. Les vérifications avant chaque action restent actives                                        |
| `--rounds N`       | Réduit le nombre de requêtes de cette exécution dans la limite du budget cumulé                                                          |
| `--inline-images`  | Intègre les images à la requête DeepSeek sans créer de fichiers temporaires sur le serveur                                               |
| `--directory PATH` | Change le répertoire de stockage des sessions, par défaut `~/.esda`                                                                      |
| `--help`           | Affiche toutes les options de la CLI                                                                                                     |

Les limites se cumulent sur toutes les reprises d’une même tâche, avec un maximum de **500 requêtes au modèle, 1 250 entrées et 30 minutes d’exécution active**. Les nouvelles tentatives et les annulations comptent aussi. Une pause renvoie le code de sortie 2. Même après une reprise en main, une annulation ou une erreur, la CLI affiche le temps d’activité cumulé, les entrées confirmées, la consommation de jetons, le taux de succès du cache et le coût estimé de DeepSeek Flash. Le bilan indique le nombre de requêtes pour lesquelles les données de consommation et de tarification sont disponibles.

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
