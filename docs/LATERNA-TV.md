# Laterna TV sur Samsung Q90R

Cette interface web en français vise la [gamme Samsung QRQ90 de 2019](https://developer.samsung.com/smarttv/develop/specifications/tv-model-groups.html) sous Tizen 5.0. Son [moteur web](https://developer.samsung.com/smarttv/develop/specifications/web-engine-specifications.html) correspond à Chromium M63. L'interface a été parcourue dans Chromium 63 lui-même (version 63.0.3239, sur un ordinateur, sans H.264 ni HEVC). L'app 2.0.0 est installée sur une vraie Q90R depuis le 27/12/2026 : ce qu'on y a constaté est plus bas, « Constaté sur la télé ».

## Accès

Le serveur doit contenir cette version de Laterna, déjà configurée, avec le lecteur intégré activé.

### L'app Samsung

`tizen/` contient une app installable (`.wgt`), à charger soi-même comme celle de Jellyfin. Au premier lancement, elle demande l'adresse de Laterna, vérifie que le serveur répond et la garde. Ensuite, elle s'ouvre directement. L'interface vient du serveur : une mise à jour de Laterna met la TV à jour sans réinstaller l'app.

1. Sur l'ordinateur, installer [Tizen Studio](https://developer.samsung.com/smarttv/develop/getting-started/setting-up-sdk/installing-tv-sdk.html) avec les extensions TV et Samsung Certificate, puis créer un profil de certificat dans Certificate Manager.
2. Sur la TV, ouvrir **Apps**, taper `12345`, activer **Developer mode** et entrer l'adresse IP de l'ordinateur. Redémarrer la TV.
3. Lancer `tizen/build.sh <profil> <adresse-ip-de-la-tv>`. Sans argument, le script prépare `tizen/build/Laterna.wgt` sans le signer : la TV refuse un paquet non signé.

« Changer d'adresse », sous la connexion, ou Retour à cet endroit ramène à l'adresse. Retour depuis le menu de l'accueil ferme l'app.

### Sans installation

Dans **Internet** sur la TV, ouvrir l'adresse habituelle de Laterna suivie de `/tv.html`, par exemple `https://cinema.example.org/tv.html`, et l'ajouter aux favoris.

L'interface utilise le cookie de session de Laterna. Elle se connecte au même serveur que le site web. Aucun jeton ni mot de passe à ajouter à l'adresse. L'app n'est pas dans le magasin Samsung.

## Télécommande

| Commande | Effet |
|---|---|
| Haut et bas | Passer du menu au bandeau (accueil), puis entre les rangées. |
| Gauche et droite | Parcourir les titres ou les actions. |
| OK | Ouvrir la sélection. En vidéo, mettre en pause ou reprendre. |
| Retour | Fermer le menu, quitter la lecture ou revenir à l'écran précédent. |
| Gauche et droite en vidéo | Reculer ou avancer de 10 s. Depuis le bouton lecture, la première pression sélectionne la barre. Maintenir pour passer à 30 s puis à 60 s par pas. |
| Haut en vidéo | Retour, Options et, pour une série, Épisode suivant. |
| Bas en vidéo | Audio, Sous-titres et apparence des sous-titres. |
| Lecture | Lancer le titre sélectionné sans ouvrir sa fiche. |

Le bandeau mêle films et séries et passe seul au titre suivant toutes les huit secondes, comme sur le site ; toute touche relance l’attente. Il montre l’image 16:9 entière, à droite ; elle se fond dans son propre prolongement, flou et à peine voilé, sous le texte. Sur « Reprendre », l’avancement fait le tour du triangle.

Dans une rangée, l’affiche sélectionnée s’élargit au format 16:9. Après une seconde, sa bande-annonce y joue une fois, avec le son, qui se coupe dans le profil (DECISIONS §217). Ses sous-titres, quand l’IA les prépare, s’écrivent au bas de l’image et se coupent au même endroit. OK ouvre la fiche ou reprend directement une vidéo en cours. Pour les titres associés à TMDB, le bandeau, la fiche et les options du lecteur (films) ajoutent ou retirent le titre de **Ma liste**.

Dans la fiche, une description trop longue finit par « … voir plus » : Haut depuis les boutons, puis OK, l’ouvre en entier. Retour ou OK referme.

Dans le lecteur, le rond blanc autour de lecture/pause dit que la sélection y est. Une autre langue audio se prépare pendant que le film continue, puis le remplace sur la dernière image gardée à l’écran.

**Langue.** Le profil propose l’anglais ou le français. C’est la langue du compte, partagée avec le site : titres, résumés, genres et visuels la suivent. Les mots de l’interface TV sont dans `public/tv/en.js`, dont la clé est le texte français ; `laterna-tv-langue.test.ts` refuse un mot oublié.

Du bouton Lecture à la première image, un rond tourne ; « Connexion lente… » s’écrit dessous quand le réseau traîne.

Après vingt secondes de pause, un voile gris léger couvre l'image et le logo du titre s'affiche en grand (le titre écrit quand Jellyfin n'a pas de logo). Les commandes disparaissent. Une flèche réveille l'image sans déplacer la position. Le premier OK lève le voile, le second reprend la lecture ; la touche Lecture reprend aussitôt. Le navigateur Samsung peut réserver certaines touches au système.

**Accueil** mêle films et séries : reprises, Top 10 des films, Top 10 des séries (tendances du jour, ou bibliothèque : DECISIONS §TV-214), ajouts récents, Ma liste et genres. Seul l’accueil a un bandeau. **Films** et **Séries** commencent par toute la bibliothèque. **Mon Laterna** réunit les reprises, Ma liste et Mes demandes. Le profil, à gauche, sert à se déconnecter. La recherche a son propre clavier à l'écran (un clavier branché à la TV fonctionne aussi) et couvre les films, les séries et les titres absents. Droite passe du clavier aux résultats, Haut rejoint le menu.

## Séries

**Demandes de séries (§215).** Seules les saisons que le serveur indique comme disponibles à la demande sont cochables. OK coche ou décoche une saison. Pour envoyer la sélection, passer à gauche sur « Demander ». En cas de succès partiel, les numéros des saisons non envoyées restent affichés et ces saisons peuvent être sélectionnées à nouveau.

Le premier bouton dit ce qu'il lance : « Lecture S1 E1 », « Reprendre S1 E4 ». **Épisodes** montre les saisons à gauche et les épisodes à droite. Pendant la lecture, l'intro et le récap se passent d'un appui, et l'épisode suivant part après dix secondes de générique. Après trois enchaînements sans un geste, la TV demande s'il y a encore quelqu'un (§65). La langue choisie à la main reste d'un épisode à l'autre.

## Demander un titre

Un résultat « Pas encore là » ouvre sa fiche, avec **Demander**. La demande se confirme et la sélection arrive sur **Annuler**, comme sur le site (DECISIONS §95). La fiche affiche ensuite l'état de la demande ou l'avancement du téléchargement. Jellyseerr doit être configuré sur le serveur. L'annulation d'une demande se fait depuis le site.

## Apparence des sous-titres

L'engrenage règle la taille, la couleur et le fond, avec un exemple affiché sur l'image. Les choix et la clé de stockage sont ceux du site (`subtitleStyle.ts`). Ils restent sur le navigateur de la TV. Gauche et droite changent la valeur, gardée aussitôt ; OK ou Retour ferme.

## Qualité de l'image

La TV reçoit d'abord **le fichier d'origine**, 4K et HDR compris : l'image est copiée, jamais réencodée. Sur Samsung Tizen, le son part en AAC 5.1 pour éviter le retard du Dolby. Sur les autres téléviseurs, le son Dolby Digital et Dolby Digital Plus est copié quand le navigateur de la TV annonce qu'il le lit ; sinon il arrive en AAC 5.1. Les pastilles (« 4K », « HDR ») suivent la règle du site (§8) et disent la qualité du fichier. Celles du lecteur sont lues sur l'image décodée : ce qui est vraiment à l'écran. Radarr seul connaît la qualité : une série n'a de pastille que pendant la lecture.

- Dolby Vision : la Q90R ne le lit pas. Elle joue sa couche HDR10 : la fiche dit « Dolby Vision », le lecteur « HDR ». Un fichier Dolby Vision sans cette couche (profil 5) est converti en 1080p.
- Connexion trop lente : les règles sont celles du site (§78). Quand l'image se bloque, une version plus légère se prépare puis prend la suite au même endroit. Sous 1,5 Mbit/s, trois paliers de secours : 480p à 1 Mbit/s, 360p à 600 kbit/s, 240p à 350 kbit/s, son stéréo compris. La TV remonte ensuite d'elle-même à l'original quand un vrai morceau de celui-ci arrive assez vite (§210). Chaque passage coupe l'image un instant.
- **Options › Qualité** : « Automatique » ou « Originale », le réglage du site, gardé par compte sur la TV.
- Si la TV refuse un fichier ou se fige plus de 8 s avec de la réserve, le lecteur rouvre le même flux, puis essaie sans Dolby (sur Samsung, avec), puis en H.264 1080p.

Les sous-titres en images ne sont pas pris en charge.

### Constaté sur la télé (27/12/2026)

| Format | Q90R |
|---|---|
| Dolby Digital, Dolby Digital Plus (son) | Lus par la télé, mais signalés en retard sur l'image. L'app demande donc de l'AAC 5.1 sur Samsung. Voir ci-dessous. |
| Dolby Vision (image) | Non. La couche HDR10 ou HDR10+ est jouée à la place. |
| DTS, DTS-HD (son) | Non. Le serveur convertit en AAC 5.1 à 640 kbit/s. |

- Un film 4K HDR10+ à 3840×1608, HEVC copié tel quel, son DTS-HD converti : aucune image perdue, environ 60 s d'avance.
- **Son Dolby Digital Plus refusé (Harry Potter S01E01, 27/12/2026).** Relancé deux secondes après en AAC 5.1. Rejoué dans Chrome avec les vrais morceaux et un refus simulé : même enchaînement, au premier morceau reçu. Le fichier et les morceaux sont valides. L'app demande à la TV si elle lit l'E-AC3 seul, puis le lui envoie dans un tampon commun avec l'image. La raison exacte du refus par la TV reste inconnue. L'app donne donc maintenant le Dolby dans sa propre piste (`apart`, link.js), son intact : lu sans erreur dans WebKit avec de vrais morceaux E-AC3, et dans Chrome avec de l'AAC. Confirmé sur la Q90R le 29/12/2026 : 1 min 43 en E-AC3 d'origine, sans repli. Si elle refuse encore, l'app retient le format refusé une fois l'AAC à l'écran (`tv:dolby-refuse`, par moteur) et envoie l'AAC d'emblée. Avec une barre de son ou un ampli, l'AAC peut arriver en stéréo.
- **Dolby en retard sur l'image (Harry Potter S01E01 en VO, 29/12/2026).** Signalé à l'oreille, haut-parleurs de la TV. Rien avant la TV ne l'explique : pistes alignées dans le fichier, morceaux et `apart` à 0 ms d'écart. Des propriétaires de Q90R décrivent le même retard en Dolby 5.1 hors de Laterna, absent en stéréo. Cause probable, non prouvée : le décodeur Dolby de la TV. Aucune interface web de Tizen 5.0 ne donne ce retard, donc aucune valeur n'est devinée : sur Tizen, l'app demande de l'AAC 5.1 à 640 kbit/s, calé à 0,00 ms sur le Dolby (mesuré sur deux morceaux). L'image reste copiée. L'Atmos est perdu, et une barre de son peut recevoir de la stéréo. Le Dolby reste en secours. À confirmer sur la Q90R.
- **Arrêt à 7,715 s le même soir**, soit la fin du premier morceau (7,716 s). Gel probable, non reproduit, cause inconnue. C'était en AAC, qui a pourtant tenu 3 min sur un autre film : d'où la réouverture automatique après un gel.
- **Journal** : l'app TV écrit ses refus (`error`) et ses gels de plus de 8 s (`stall`) dans `player.log`, avec `player: "tv"`, la cause donnée par le moteur et la réserve. Le reste se retrouve côté Jellyfin, où la télé s'appelle « Safari ».

## Performances

La page est autonome. Le lecteur HLS se charge à l'ouverture d'une fiche, pour que la première lecture parte vite. La page conserve la sélection et ses voisines dans le DOM. Un aperçu de la rangée suivante apparaît quand la navigation s’arrête. Lors d’une avance rapide, la barre suit les touches et le lecteur effectue un seul saut après la dernière pression. Les images des pages intermédiaires sont différées pendant un appui prolongé. Le serveur prépare une variante de catalogue pour la TV après application des mêmes filtres de visibilité que sur le web.

## Vérification sur le téléviseur

- Dans l'app : saisir l'adresse, quitter, relancer, changer d'adresse. Essayer Lecture et Pause de la télécommande.
- Regarder dix minutes sans toucher à rien : l'économiseur d'écran ne doit pas se lancer.
- Vérifier le cadrage, le contraste de la sélection, la saisie et la touche Retour.
- Faire défiler plusieurs pages en maintenant une flèche. Vérifier le retour à la bonne affiche après fermeture d'une fiche.
- Lancer un film 4K HDR : la TV doit annoncer le HDR, et le lecteur afficher « 4K HDR ». Essayer aussi un film Dolby Vision et un son Dolby.
- Essayer une lecture directe, un flux HLS et un changement de langue. Vérifier les sous-titres, la pause longue et la reprise depuis un autre appareil.
- Quitter la vidéo puis la session. Vérifier que la lecture s'arrête côté Jellyfin et que la bibliothèque est inaccessible après déconnexion.
