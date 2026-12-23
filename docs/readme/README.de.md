<div align="center">

# Finuance

**Alle deine Kontoauszüge an einem Ort durchsuchbar, auf deinem eigenen Server.**

[English](../../README.md) · **Deutsch** · [Français](README.fr.md) · [Polski](README.pl.md) · [Українська](README.uk.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="hero-dark.svg">
  <img alt="Drei CSV-Dateien von zwei Banken fließen in Finuance und kommen als eine übersichtliche Tabelle heraus. Eine Buchung, die in zwei Dateien stand, erscheint nur einmal." src="hero-light.svg" width="880">
</picture>

**[Im Browser ausprobieren](https://codespaces.new/x2db736ac85h/Finuance?quickstart=1)** · **[Mit Docker installieren](#auf-deinem-eigenen-server-mit-docker)** · **[Alle Funktionen (Englisch)](../features.md)**

</div>

Lade die CSV-Dateien herunter, die deine Bank ohnehin anbietet, zieh sie in Finuance und sieh, wohin dein Geld geht. Finuance fragt nie nach deinem Bank-Login: Es liest nur die Dateien, die du ihm gibst.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../screenshots/overview-dark.png">
  <img alt="Die Monatsübersicht: Einnahmen, Ausgaben, Budgets und wiederkehrende Zahlungen" src="../screenshots/overview-light.png">
</picture>

## Was Finuance kann

- **Liest die Datei deiner Bank.** Spalten, Datum, Währung und Dezimalzeichen werden erkannt, und du siehst eine Vorschau, bevor etwas gespeichert wird.
- **Behält alles genau einmal.** Importiere Januar bis März und dann Februar bis April: Die Überschneidung bleibt einmal erhalten, mit deinen Kategorien und Notizen.
- **Findet jede Buchung.** Filtere eine Spalte mit `>100`, `2025-03` oder `!kino`.
- **Beantwortet Fragen.** „Wie viel habe ich im März für Restaurants ausgegeben?“ Der optionale Assistent schlägt es nach und zeigt dir, woher die Zahl kommt.
- **Bleibt privat.** Die Datenbank selbst trennt die Personen voneinander. Administratoren sehen Anzahlen, nie das Geld anderer.

## Auf deinem eigenen Server, mit Docker

Du brauchst 64-Bit-Linux oder einen Mac mit Docker Compose 2.23.1 oder neuer.

```bash
# Das Installationsskript herunterladen und vor dem Ausführen lesen
curl -fLO https://github.com/x2db736ac85h/Finuance/releases/latest/download/setup.sh
less setup.sh

# Eine .env mit zufälligen Passwörtern schreiben, alles starten, den ersten Administrator anlegen
sh setup.sh docker --host localhost --admin you@example.com
```

Setze deine eigene E-Mail-Adresse ein. Öffne dann https://localhost und melde dich mit dem Passwort an, das das Skript ausgibt. Der Browser warnt vor dem Zertifikat, bis du ihm [sagst, dass er ihm vertrauen soll](../../deploy/docker/README.md#stop-the-certificate-warning).

## Technik

Finuance besteht aus einer Go-API mit Worker, PostgreSQL und einer React-App. Es läuft mit Docker Compose oder auf Kubernetes, wo Argo CD es aus dem Repository ausrollt. Images sind signiert, Verfügbarkeit und Antwortzeit haben messbare Ziele (SLOs), und die Wiederherstellung aus einem Backup ist geprobt: 71 Sekunden. Details stehen auf Englisch unter [Architecture](../../README.md#architecture) und [Operations](../../README.md#operations).

## Mehr erfahren

Alles Weitere gibt es auf Englisch: die [vollständige README](../../README.md), die [Installation Schritt für Schritt](../../deploy/docker/README.md) und [alle Anleitungen](../README.md). Die Oberfläche von Finuance gibt es auch auf Deutsch.

Finuance ist kostenlos unter der [MIT-Lizenz](../../LICENSE).

> [!NOTE]
> Diese Übersetzung stammt von einer Maschine und wurde noch nicht von einem Menschen geprüft. Du hast einen Fehler gefunden? [Sag Bescheid](https://github.com/x2db736ac85h/Finuance/issues).
