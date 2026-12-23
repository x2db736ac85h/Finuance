<div align="center">

# Finuance

**Tous vos relevés bancaires réunis au même endroit, sur votre propre serveur.**

[English](../../README.md) · [Deutsch](README.de.md) · **Français** · [Polski](README.pl.md) · [Українська](README.uk.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="hero-dark.svg">
  <img alt="Trois fichiers CSV de deux banques entrent dans Finuance et ressortent en un seul tableau clair. Une opération présente dans deux fichiers n’apparaît qu’une fois." src="hero-light.svg" width="880">
</picture>

**[Essayer dans le navigateur](https://codespaces.new/x2db736ac85h/Finuance?quickstart=1)** · **[Installer avec Docker](#sur-votre-propre-serveur-avec-docker)** · **[Toutes les fonctions (en anglais)](../features.md)**

</div>

Téléchargez les fichiers CSV que votre banque propose déjà, déposez-les dans Finuance et voyez où va votre argent. Finuance ne demande jamais vos identifiants bancaires : il lit seulement les fichiers que vous lui donnez.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../screenshots/overview-dark.png">
  <img alt="La vue d’ensemble du mois : revenus, dépenses, budgets et paiements récurrents" src="../screenshots/overview-light.png">
</picture>

## Ce que fait Finuance

- 📥 **Lit le fichier de votre banque.** Colonnes, dates, devise et séparateur décimal sont reconnus, et un aperçu s’affiche avant tout enregistrement.
- 🧹 **Garde chaque opération une seule fois.** Importez janvier à mars, puis février à avril : la partie commune est gardée une fois, avec vos catégories et vos notes.
- 🔎 **Retrouve n’importe quelle opération.** Filtrez une colonne avec `>100`, `2025-03` ou `!cinéma`.
- ✨ **Répond à vos questions.** « Combien ai-je dépensé au restaurant en mars ? » L’assistant, facultatif, cherche la réponse et montre d’où vient le chiffre.
- 🔒 **Reste privé.** La base de données elle-même sépare les personnes. Les administrateurs voient des nombres d’éléments, jamais l’argent des autres.

## Sur votre propre serveur, avec Docker

Il vous faut Linux 64 bits ou un Mac, avec Docker Compose 2.23.1 ou plus récent.

```bash
mkdir finuance && cd finuance
curl -fLO https://github.com/x2db736ac85h/Finuance/releases/latest/download/compose.prod.yaml
curl -fL -o .env https://github.com/x2db736ac85h/Finuance/releases/latest/download/finuance.env.example
sed -n 's/^#> //p' .env | sh     # crée des mots de passe aléatoires
docker compose up -d --wait
openssl rand -base64 18 | tee /dev/stderr | docker compose exec -T api /finuance admin create-user -email=you@example.com -admin -password-stdin
```

Mettez votre propre adresse e-mail dans la dernière commande ; elle affiche votre mot de passe. Ouvrez ensuite https://localhost et connectez-vous. Le navigateur affiche un avertissement sur le certificat jusqu’à ce que vous lui [indiquiez de lui faire confiance](../../deploy/docker/README.md#stop-the-certificate-warning).

## En savoir plus

Le reste est en anglais : le [README complet](../../README.md), l’[installation pas à pas](../../deploy/docker/README.md) et [tous les guides](../README.md). L’interface de Finuance existe aussi en français.

Finuance est gratuit, sous [licence MIT](../../LICENSE).

> [!NOTE]
> Cette traduction a été faite par une machine et n’a pas encore été relue. Vous avez trouvé une erreur ? [Dites-le-nous](https://github.com/x2db736ac85h/Finuance/issues).
