## Clonez des données avec Forge

Copiez un enregistrement réel, et ce qui s'y rattache, d'une autre org vers celle que vous remplissez :

1. Connectez les deux orgs : celle d'où vous copiez (une sandbox UAT, par exemple) et celle que vous remplissez. L'org sélectionnée dans le panneau latéral est l'**Org source**.
2. Choisissez l'**Org cible**, celle que vous remplissez : **Découvrir le graphe** reste désactivé tant qu'elle n'est pas choisie.
3. Collez l'ID ou l'URL d'un enregistrement dans **ID d'enregistrement ou URL Salesforce** — un compte fait très bien l'affaire. **Profondeur** (jusqu'à **Profond (5 niveaux)**), **Enregistrements / objet** et **Anonymiser les données personnelles** sont au-dessus du bouton : réglez-les maintenant, car ils décident de ce que la découverte lit.
4. Cliquez sur **Découvrir le graphe**, puis sur **Passer à la revue**.
5. Dans la revue, **Simuler** vérifie chaque enregistrement et n'envoie rien ; **Répéter dans la cible** y fait essayer un échantillon, annulé ensuite, et coûte des appels API ; **Exécuter le Forge** écrit. **Supprimer les enregistrements créés par cette exécution**, dans les résultats ou dans **Historique**, les supprime : ils vont dans la corbeille.

Pressé ? **Cloner directement**, dans **Autres façons de lancer** sous **Découvrir le graphe**, lance le clonage dès que la découverte répond, sans s'arrêter sur le graphe ni sur la revue : la comparaison des métadonnées entre les deux orgs n'est alors pas lancée. Un graphe de plus de 25 objets est listé dans un tableau plutôt que dessiné ; le sélecteur **Vue graphe** / **Vue tableau** et le paramètre `sandforge.forge.graphView` en décident.

[Ouvrir Forge](command:sandforge.openForge)
