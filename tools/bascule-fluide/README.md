# Simulateur de liens pour la bascule fluide

Joue un vrai film dans un vrai navigateur, derrière un lien dont le débit change seconde par seconde, et compte ce qui se voit :
images figées, sauts d'horloge, délais des sauts, lignes `source` et `stop` du journal (DECISIONS.md §210).

```sh
# Une instance de test d'abord, jamais la production :
REGRESS_FLUID=tous bash tools/regress-lecteur/regress.sh build <sha>     # puis start <sha>, stop <sha>

# <navigateur> <id Jellyfin> <seconde:Mb/s,…> <port local> <durée en s> [gestes]
node fluide.mjs chromium <id> "0:60,15:5,75:0,85:5,115:60" 3111 170 "70:seek:-10,95:pause:5,20:sub:français"
```

Attendu : `/creds` (`user=`, `password=` d'un compte de test), `/pw` (Playwright), `/o/cle.pem` et `/o/cert.pem` (certificat
auto-signé pour 127.0.0.1), `/out` pour les images. L'instance écoute sur le port 3098.

- Le lien est une vraie adresse HTTP/2, bridée en mémoire : par le noyau, plusieurs mégaoctets restaient en file et une coupure de
  25 s en durait 40.
- WebKit sous Linux ne prouve rien ici (ni `changeType`, ni encodeur de son) : Safari se vérifie sur un appareil.
- Un film en HEVC part au lecteur serveur dans ces navigateurs : choisir du H.264.

## Sans navigateur : la règle seule

`simuler.sh` joue la vraie `FluidPolicy` sur des liens calculés (`simulation.ts`), en une seconde : secondes figées, passages, et le
pire cas en une minute. En argument, le `src` d'une autre version, pour comparer deux règles :

```sh
DETAIL=1 sh tools/bascule-fluide/simuler.sh                 # la règle de ce dépôt, chaque passage
sh tools/bascule-fluide/simuler.sh /tmp/avant/src           # git archive <commit> src/lib | tar -x -C /tmp/avant
ANCIEN=1 sh tools/bascule-fluide/simuler.sh /tmp/avant/src  # une règle d'avant le 28/12/2026 au soir : retour et montées jugés comme elle
SECONDES=1800 sh tools/bascule-fluide/simuler.sh            # une demi-heure : un va-et-vient s'y verrait
```

`NODE_MODULES` désigne les dépendances quand la copie n'en a pas. Le lien y est idéal (ni perte, ni retransmission), la file du serveur y est estimée, et les segments
suivent des poids mesurés : ces chiffres comparent deux règles, ils ne prédisent pas une séance.
