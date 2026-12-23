<div align="center">

# Finuance

**Wszystkie Twoje wyciągi bankowe w jednym miejscu, na Twoim własnym serwerze.**

[English](../../README.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · **Polski** · [Українська](README.uk.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="hero-dark.svg">
  <img alt="Trzy pliki CSV z dwóch banków trafiają do Finuance i zmieniają się w jedną czytelną tabelę. Transakcja, która była w dwóch plikach, pojawia się tylko raz." src="hero-light.svg" width="880">
</picture>

**[Wypróbuj w przeglądarce](https://codespaces.new/x2db736ac85h/Finuance?quickstart=1)** · **[Zainstaluj z Dockerem](#na-własnym-serwerze-z-dockerem)** · **[Wszystkie funkcje (po angielsku)](../features.md)**

</div>

Pobierz pliki CSV, które Twój bank już udostępnia, upuść je w Finuance i zobacz, na co idą Twoje pieniądze. Finuance nigdy nie prosi o login do banku: czyta tylko te pliki, które mu dasz.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../screenshots/overview-dark.png">
  <img alt="Przegląd miesiąca: przychody, wydatki, budżety i płatności cykliczne" src="../screenshots/overview-light.png">
</picture>

## Co potrafi Finuance

- **Czyta plik z Twojego banku.** Rozpoznaje kolumny, daty, walutę i znak dziesiętny, a przed zapisaniem czegokolwiek pokazuje podgląd.
- **Każdą transakcję przechowuje raz.** Zaimportuj okres od stycznia do marca, a potem od lutego do kwietnia: część wspólna zostanie tylko raz, z Twoimi kategoriami i notatkami.
- **Znajduje każdą transakcję.** Filtruj kolumnę, wpisując `>100`, `2025-03` albo `!kino`.
- **Odpowiada na pytania.** „Ile w marcu poszło na restauracje?” Opcjonalny asystent to sprawdzi i pokaże, skąd wzięła się liczba.
- **Chroni prywatność.** Sama baza danych oddziela od siebie dane różnych osób. Administratorzy widzą liczbę wpisów, nigdy cudze pieniądze.

## Na własnym serwerze, z Dockerem

Potrzebujesz 64-bitowego Linuksa lub Maca z Docker Compose 2.23.1 albo nowszym.

```bash
# Pobierz skrypt instalacyjny i przeczytaj go przed uruchomieniem
curl -fLO https://github.com/x2db736ac85h/Finuance/releases/latest/download/setup.sh
less setup.sh

# Utwórz .env z losowymi hasłami, uruchom całość, dodaj pierwszego administratora
sh setup.sh docker --host localhost --admin you@example.com
```

Wpisz swój adres e-mail. Potem otwórz https://localhost i zaloguj się hasłem, które wypisze skrypt. Przeglądarka będzie ostrzegać o certyfikacie, dopóki [nie oznaczysz go jako zaufanego](../../deploy/docker/README.md#stop-the-certificate-warning).

## Technologia

Finuance to API i worker w Go, PostgreSQL oraz aplikacja w React. Działa w Docker Compose albo na Kubernetesie, gdzie Argo CD wdraża je z repozytorium. Obrazy są podpisane, dostępność i czas odpowiedzi mają mierzone cele (SLO), a odtwarzanie z kopii zapasowej jest przećwiczone: 71 sekund. Szczegóły są po angielsku: [Architecture](../../README.md#architecture) i [Operations](../../README.md#operations).

## Więcej

Reszta jest po angielsku: [pełne README](../../README.md), [instalacja krok po kroku](../../deploy/docker/README.md) i [wszystkie poradniki](../README.md). Interfejs Finuance jest dostępny także po polsku.

Finuance jest darmowe, na [licencji MIT](../../LICENSE).

> [!NOTE]
> To tłumaczenie maszynowe, którego nikt jeszcze nie sprawdził. Widzisz błąd? [Daj znać](https://github.com/x2db736ac85h/Finuance/issues).
