# Glossary for translators

The same thing has the same word on every screen. Before translating a text, look its terms up here;
when a term is missing, add it in the same pull request. Languages marked beta in
`languages.ts` were translated by a machine with this list: a speaker's correction of the list is
worth more than a correction of one sentence.

The four languages of the first set (Polish, German, French, Ukrainian) are columns of the tables
below. A language added later has a file of its own in [`glossary/`](glossary/): the same terms in
the same order, and how that language is written (Czech, Danish, Spanish, Hindi, Hungarian, Japanese,
Korean, Norwegian Bokmål, Romanian, Swedish, Turkish and Simplified Chinese since 2026-12-18).

How to write: say "you" the informal way where the language has two (German *du*, Polish and
Ukrainian second person singular, French *vous* as the exception, because *tu* reads as careless in
French software). Sentence case, as in English. No full stop after a label or a button. Keep
`{values}` and `<tags>` exactly as they are; they may move inside the sentence.

How the language files work (`locales/<code>.json`, the keys are those of `messages.json`):
- **A key with `||`** is a word with more than one sense: the part after `||` says which one
  (`Account||the person's own account, to sign in with`). Translate the sense, never the note, and
  keep the key whole.
- **A count** has one entry per plural form of the language (Polish and Ukrainian `one`, `few`,
  `many`, `other`; French `one`, `many`, `other`; German `one`, `other`). `make check-i18n` fails
  when a form is missing. Every form keeps `{n}` unless the language drops the number for one.
- **A menu path** inside a sentence (`Settings → Activity`, `Groups → New group`) uses the words the
  menu itself shows, so translate the menu's own texts first and copy them.
- **The assistant's prompts** keep their `[square brackets]`: what is inside is a sample the person
  replaces, so translate it too (`[24.50]` becomes `[24,50]` where the comma is the decimal mark).
- **Data stays as it is:** the product's name (Finuance), currency codes, the filter language's
  operators (`=`, `!`, `<`, `>`) and the names of fields a person types in a filter, model and
  provider names (Claude, Gemini, Ollama), file names and addresses.
- **Write without gender:** the app doesn't know a person's gender, and Polish and Ukrainian past
  tenses show it. Use an impersonal past ("Utworzono…", "Пароль змінено"), the present in
  notifications ("{name} dodaje wydatek"), and neutral forms for who owes whom (below).
- **A count filled into a sentence** (`{count}`, `{list}`) arrives as a whole phrase in the
  nominative ("5 transactions"). Where a language needs another case there, say so in the pull
  request: the English is then split into a count sentence of its own (as the rule hint was).
- **Punctuation of the language:** quotation marks „…” (Polish), „…“ (German), « … » (French, with
  no-break spaces), «…» (Ukrainian); French puts a no-break space before `:`, `;`, `!` and `?`.
  Numbers, dates and amounts are written by the app, never by the text.

| English | Polski | Deutsch | Français | Українська | Note |
|---|---|---|---|---|---|
| account | konto | Konto | compte | рахунок | A bank account or a cash account, never the sign-in account |
| cash account | konto gotówkowe | Bargeldkonto | compte en espèces | готівковий рахунок | |
| transaction | transakcja | Buchung | opération | операція | One line of a statement |
| statement | wyciąg | Kontoauszug | relevé | виписка | The file a bank exports |
| import (noun, verb) | import, importować | Import, importieren | import, importer | імпорт, імпортувати | |
| payee | kontrahent | Empfänger | bénéficiaire | отримувач | The other side of a transaction |
| category | kategoria | Kategorie | catégorie | категорія | |
| rule | reguła | Regel | règle | правило | Sets a category by itself |
| group | grupa | Gruppe | groupe | група | A person's own set of transactions (a trip) |
| shared group | grupa wspólna | gemeinsame Gruppe | groupe partagé | спільна група | A group with other people |
| friend | znajomy | Freund | ami | друг | |
| budget | budżet | Budget | budget | бюджет | |
| goal | cel | Ziel | objectif | ціль | |
| overview | przegląd | Übersicht | vue d’ensemble | огляд | The page of cards and charts |
| duplicate | duplikat | Duplikat | doublon | дублікат | |
| transfer | przelew własny | Umbuchung | virement interne | переказ між рахунками | Between a person's own accounts |
| assistant | asystent | Assistent | assistant | асистент | |
| settings | ustawienia | Einstellungen | paramètres | налаштування | |
| administration | administracja | Verwaltung | administration | адміністрування | |
| administrator | administrator | Administrator | administrateur | адміністратор | |
| instance | instancja | Instanz | instance | екземпляр | One installed Finuance |
| sign in / sign out | zaloguj się / wyloguj się | anmelden / abmelden | se connecter / se déconnecter | увійти / вийти | |
| sign up | zarejestruj się | registrieren | créer un compte | зареєструватися | |
| password | hasło | Passwort | mot de passe | пароль | |
| two-step sign-in | logowanie dwuetapowe | Anmeldung in zwei Schritten | connexion en deux étapes | двоетапний вхід | |
| currency | waluta | Währung | devise | валюта | |
| main currency | waluta główna | Hauptwährung | devise principale | основна валюта | |
| language | język | Sprache | langue | мова | |
| theme | motyw | Design | thème | тема | Colours of the interface |
| save / cancel | zapisz / anuluj | speichern / abbrechen | enregistrer / annuler | зберегти / скасувати | |
| delete / remove | usuń | löschen / entfernen | supprimer / retirer | видалити / прибрати | "Delete" destroys, "remove" takes out of a list |
| automatic | automatycznie | automatisch | automatique | автоматично | |
| sign-in account | konto | Benutzerkonto | compte | обліковий запис | `Account\|\|the person's own account, to sign in with`; Administration counts people, not accounts |
| person, people | osoba, osoby | Person, Personen | personne, personnes | людина, люди | Someone with a sign-in account |
| undo | cofnij | rückgängig machen | défaire | скасувати | "Cancel" closes a window; "undo" reverses a change already made |
| apply | zastosuj | anwenden | appliquer | застосувати | |
| archive | archiwizuj | archivieren | archiver | архівувати | |
| export | eksport, eksportuj | Export, exportieren | export, exporter | експорт, експортувати | |

The table and its views

| English | Polski | Deutsch | Français | Українська | Note |
|---|---|---|---|---|---|
| view | widok | Ansicht | vue | подання | What the table shows: an account or "All accounts" |
| All accounts | Wszystkie konta | Alle Konten | Tous les comptes | Усі рахунки | One per currency |
| period | okres | Zeitraum | période | період | |
| filter | filtr | Filter | filtre | фільтр | |
| column | kolumna | Spalte | colonne | стовпець | |
| row | wiersz | Zeile | ligne | рядок | A row of the table or of a file |
| selection | zaznaczenie | Auswahl | sélection | виділення | |
| uncategorised | bez kategorii | ohne Kategorie | sans catégorie | без категорії | |
| money out / money in | wydatki / wpływy | Ausgaben / Eingänge | sorties / entrées | витрати / надходження | |
| spent | wydano | ausgegeben | dépensé | витрачено | |
| income | przychód | Einnahmen | revenus | дохід | |
| balance | saldo | Saldo | solde | баланс | Of an account, and who owes what in a shared group |
| payment | płatność | Zahlung | paiement | платіж | Money paid; "transaction" is any line |

Import

| English | Polski | Deutsch | Français | Українська | Note |
|---|---|---|---|---|---|
| preview | podgląd | Vorschau | aperçu | попередній перегляд | |
| column mapping | przypisanie kolumn | Spaltenzuordnung | correspondance des colonnes | зіставлення стовпців | Which column holds the date, the amount… |
| import profile | profil importu | Importprofil | profil d'import | профіль імпорту | Saved settings for one bank's files |
| sample statement | przykładowy wyciąg | Beispiel-Kontoauszug | relevé d'exemple | зразок виписки | |
| decimal mark | separator dziesiętny | Dezimaltrennzeichen | séparateur décimal | десятковий роздільник | |

Overview, charts and groups

| English | Polski | Deutsch | Français | Українська | Note |
|---|---|---|---|---|---|
| card | karta | Karte | carte | картка | A box on the overview or among the charts |
| chart | wykres | Diagramm | graphique | діаграма | |
| insights | analizy | Einblicke | analyses | аналітика | The pane of charts above the table |
| highlights | wyróżnienia | Highlights | faits marquants | основне | |
| colour | kolor | Farbe | couleur | колір | |
| Groups → New group | Grupy → Nowa grupa | Gruppen → Neue Gruppe | Groupes → Nouveau groupe | Групи → Нова група | The menu's own words |

Shared groups and friends

| English | Polski | Deutsch | Français | Українська | Note |
|---|---|---|---|---|---|
| expense | wydatek | Ausgabe | dépense | витрата | One cost paid for the group |
| split | podział | Aufteilung | répartition | розподіл | How an expense is divided |
| settle up | rozlicz | ausgleichen | régler | розрахуватися | Pay what one owes |
| owes / gets back | ma do oddania / ma do odzyskania | schuldet / bekommt zurück | doit / récupère | має віддати / отримує назад | Neutral forms: the person's gender is unknown |
| settled | wszystko rozliczone | ausgeglichen | quitte | без боргів | |
| Settle up | Rozlicz | Ausgleichen | Régler | Розрахуватися | The button |
| Shared | Wspólne | Gemeinsam | Partage | Спільні | The page of shared groups and friends |
| member | członek | Mitglied | membre | учасник | |
| owner | właściciel | Eigentümer | propriétaire | власник | |
| invitation | zaproszenie | Einladung | invitation | запрошення | |
| friend code | kod znajomego | Freundescode | code ami | код друга | |
| trip, household, event | wyjazd, gospodarstwo domowe, wydarzenie | Reise, Haushalt, Veranstaltung | voyage, foyer, événement | поїздка, домогосподарство, подія | Kinds of shared group |

The assistant

| English | Polski | Deutsch | Français | Українська | Note |
|---|---|---|---|---|---|
| proposal | propozycja | Vorschlag | proposition | пропозиція | A change the assistant suggests and the person applies |
| lookup | wyszukanie | Abfrage | recherche | запит | What the assistant read to answer |
| digest | podsumowanie | Zusammenfassung | synthèse | зведення | The assistant's regular summary |
| Summary | Zestawienie | Kennzahlen | Résumé | Підсумок | The chart; never the digest's word |
| prompt gallery | Galeria pytań | Vorlagen für Fragen | Galerie de suggestions | Приклади питань | |
| token | token | Token | token | токен | A model's unit of text; an access token is the word below |
| memory | pamięć | Gedächtnis | mémoire | пам'ять | What the assistant keeps about the person |
| thinking | rozumowanie | Nachdenken | réflexion | міркування | |
| question / answer | pytanie / odpowiedź | Frage / Antwort | question / réponse | питання / відповідь | |
| chat | czat | Chat | discussion | чат | |
| connection | połączenie | Verbindung | connexion | з'єднання | To a model server |
| model | model | Modell | modèle | модель | |
| provider | dostawca | Anbieter | fournisseur | постачальник | |
| cloud service | usługa w chmurze | Cloud-Dienst | service cloud | хмарний сервіс | |

Settings and security

| English | Polski | Deutsch | Français | Українська | Note |
|---|---|---|---|---|---|
| General | Ogólne | Allgemein | Général | Загальні | A section of Settings |
| Defaults and features | Ustawienia domyślne i funkcje | Standards und Funktionen | Valeurs par défaut et fonctionnalités | Типові значення та функції | A section of Administration |
| profile | profil | Profil | profil | профіль | |
| activity | aktywność | Aktivität | activité | активність | The log of changes |
| session | sesja | Sitzung | session | сеанс | One signed-in browser |
| access token | token dostępu | Zugriffstoken | jeton d'accès | токен доступу | |
| one-time code | kod jednorazowy | Einmalcode | code à usage unique | одноразовий код | |
| recovery code | kod odzyskiwania | Wiederherstellungscode | code de récupération | код відновлення | |
| beta | beta | Beta | bêta | бета | |
| Users | Użytkownicy | Benutzer | Utilisateurs | Користувачі | A section of Administration |
| Usage | Użycie | Nutzung | Utilisation | Використання | A section of Administration |
| Developer | Dla programistów | Entwickler | Développeur | Для розробників | A section of Administration |
| colour theme | motyw kolorów | Farbdesign | thème de couleur | колірна тема | |
| merge / unmerge | scal / rozdziel | zusammenführen / trennen | fusionner / défusionner | об'єднати / роз'єднати | Duplicates; "Défaire" stays Undo |
| unarchive | przywróć | wiederherstellen | désarchiver | розархівувати | |
| reprocess | przetwórz ponownie | neu verarbeiten | retraiter | обробити знову | An import, with today's rules |
| default | domyślne | Standard | par défaut | типово | Ukrainian: never "типовий" for typical (звичайний) |
