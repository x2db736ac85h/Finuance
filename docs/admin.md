# Administration

An instance can have administrators: people who manage accounts, limits, where a new user's view
starts, which parts of the app exist, and colour themes. Administrators see accounts and counts,
never anyone's transactions, imports or chats (ADR 0025).

## The first administrator

Create it with the CLI on the server, the way the first account was always made. The password is
read from stdin, so it never appears in the shell history:

```bash
printf '%s\n' 'a long password' | finuance admin create-user -email=you@example.com -admin -password-stdin
```

Without a terminal on the server (a platform such as Cloud Run), name it in the api's environment
instead: `FINUANCE_ADMIN_EMAIL`, with the password in `FINUANCE_ADMIN_PASSWORD_FILE` (a file
mounted from the platform's secrets, preferred: a variable can show in `docker inspect` and the
platform's console) or in `FINUANCE_ADMIN_PASSWORD`. A file holds the password on one line; a line
ending at its end is dropped. At start the api creates that administrator **only while the instance
has none at all** (disabled ones count), as the CLI would, with the password as given. Once one
exists the variables do nothing: they can stay set, changing them adds nobody and resets no
password, and the file is not read. If an account that is not an administrator already holds the
address, the api stops at start and says so; it never promotes it, since with sign-up open anyone
could have taken the address first. Change the password after the first sign-in and take the
secret away.

The Docker install's `docker compose run --rm setup` runs the same step from the two variables in
`.env`, outside the api ([deploying.md](deploying.md#install)).

Or make an existing account an administrator, and take the role away again:

```bash
finuance admin grant-admin -email=you@example.com
```

```bash
finuance admin revoke-admin -email=you@example.com
```

An administrator who is locked out of two-step sign-in (no phone, no recovery codes, nobody else to
ask) gets back in with:

```bash
finuance admin remove-second-factor -email=you@example.com
```

On a lab for the traffic simulator (an instance started with `FINUANCE_SIMULATION=true`, ADR 0043),
one more command makes the simulator's users, the animals, with passwords derived from the seed the
simulator is given too. It refuses on any other instance and is safe to run again:

```bash
printf '%s\n' "$FINUANCE_SIM_SEED" | finuance admin synthetic-users -count=10 -seed-stdin
```

On Kubernetes run them in the api pod (`kubectl -n finuance exec -i deploy/finuance-api -- /finuance admin …`),
with Compose `docker compose exec -T api /finuance admin …`. The last active administrator can't be
demoted, disabled or deleted.

## The panel

Administrators find **Administration** at the end of the Settings list (⚙ → *All settings*); the
account menu (the initial in the top-right corner) has only Profile and Sign out. Everyone else gets
`404` from its routes.

### Users

- **Create account**: e-mail, display name and either a password you set or none, in which case a
  **one-time password** is generated and shown once. At the first sign-in with it the person must
  choose their own password before anything else works.
- **Make administrator / Remove administrator**: asks for your own password first (so does making an
  access token in Settings); `FINUANCE_CONFIRM_PASSWORD=false` switches both questions off. An
  administrator who is demoted by someone else is signed out everywhere.
- **Disable account**: signs it out everywhere; signing in shows "This account is disabled".
  **Enable account** undoes it.
- **Reset password**: a new one-time password, and the account is signed out everywhere.
- **Sign out everywhere**.
- **Remove two-step sign-in** (shown for an account that uses it): for someone who lost their phone
  and their recovery codes. They sign in with the password alone until they set it up again. Not
  for your own account: switch yours off in Settings → Security, with your password and a code.
- **Limits**: per account; an empty field uses the instance default.
- **Delete account**: everything the person has goes with it; type the e-mail address to confirm.

Each account shows counts only: accounts, transactions, imports, stored file size, chats and the
last recorded activity.

The list shows ten accounts at a time, the newest first, with page numbers under it. A column
heading sorts the whole list by that column, not only the page in view; a second click turns the
order round. Sorting by *Transactions* or *Files* counts every account the search finds first
(those numbers live in each person's own data), which takes a moment on an instance with
thousands of accounts. An account's e-mail opens its dialog: what it holds in counts, the limits in
effect for it, the actions above and its own limits.

Every action appears in your Settings → Activity (with the account's e-mail) and in the
person's own Activity as "An administrator …", without your name.

### Defaults and features

One document for the whole instance; saving it while another administrator changed it asks you to
reload (`409`).

- **Where a new user's view starts**: colour theme, mode, the charts above the table and which of
  them are shown. These lie under each person's own preferences, so they apply to
  everything a person hasn't changed yet; their own choices always win.
  **Language** (Phase 30, ADR 0053) is the instance's language: the sign-in pages use it, and so does
  everyone who left *Language* in their own Settings → General on *Automatic*. Unlike the other
  defaults it is read each time, so changing it later still reaches those people. English when unset.
  **Currency** (ADR 0054) is the currency of a new account of someone who has no account yet and
  chose no main currency; the euro when unset. People with accounts follow the currency most of their
  accounts use. An instance that relied on PLN as the silent default sets it here once.
- **Links**: *Help translate* is where the link under Settings → General → Language leads: the
  project's guide for translators ([translating.md](translating.md)) until you set your own page (an
  `http` or `https` address), or nowhere when the field is empty. *Use the project's guide* puts the
  guide back; it is stored as no address, so a later move of the guide still reaches the instance.
- **Regular income** (task 30.43): the overview lists who pays a person regularly, and leaves out
  anyone that person also paid in the last 12 months, because money going back and forth is an
  exchange, not income. *Smallest payment that counts as an exchange* is the amount from which a
  payment, in either direction, counts for that: 0.10 unless you change it, the same number in every
  currency (stored in hundredths of the main unit; in a currency without smaller units, such as the
  yen, the amount is rounded up to whole units, so anything up to 1 means 1). Raise it when shops or
  services send people very small amounts (a refund of a few cents, a test payment) and a regular
  payer is wrongly left out; from 0.01 to 1,000,000. The card says how many payers it left out. The
  built-in amount is stored as none, so a later change of it in the app reaches the instance.
- **Features**: switching Overview or the Assistant off hides it for everyone and its API answers
  `404`. Switching **Assistant digests** off (or the Assistant) stops every digest and hides the
  setting (ADR 0033). Switching **Friends** off hides Friends on the Shared page and its routes (ADR 0027); switching
  **Shared groups** off hides the Shared tab, *Share…* and their routes ([sharing.md](sharing.md)).
  **Colour themes**: *Centrally managed themes* (the default) or *Allow to create/edit themes*; see Colour themes below.
  **Show error details** (Phase 30, off unless you switch it on): an error message, at the bottom
  of the window or inside one, gets an (i) with the error's code, status, request id, time, the
  request's path and the server's own words. Resting the pointer on it shows them, a click copies
  them, so that someone can pass them on to you; the request id finds the request's lines in the
  api's log (`request_id`). A sentence the app writes itself (a field left empty) has no (i). When a
  question to the assistant fails, an administrator's (i) also has what the model server said
  (*Model server said*), which can name an address, a project or part of a key: only to an
  administrator who may use Administration, only at that moment, never stored or logged
  ([assistant.md](assistant.md#what-the-model-server-said-when-a-question-fails)).
- **Signing in**: *Administrators must use two-step sign-in* (ADR 0040). An administrator who
  hasn't set it up can still sign in and use their own data, but Administration stays closed and the
  app sends them to Settings → Security. You can switch this on once you use two-step sign-in
  yourself.
- **Default limits** for every account without its own.

### Limits

| Limit | Meaning | The server's own value |
|---|---|---|
| Accounts | at most this many accounts | — |
| Groups | at most this many groups | — |
| Shared groups | at most this many shared groups owned (archived ones don't count) | — |
| Imports | uploads in the last 24 hours | — |
| Largest file | the biggest CSV upload | `FINUANCE_MAX_UPLOAD_BYTES`, a ceiling |
| Assistant questions | per hour | `FINUANCE_AI_RATE_PER_HOUR`, a ceiling |
| Assistant tokens | per UTC day, questions and digests together | `FINUANCE_AI_TOKENS_PER_DAY` (200,000), a default |

An account's own limit wins over the instance default. For the largest file and the assistant's
questions an hour the server's value is a ceiling: an administrator can only lower them, and a
higher number is cut back. For the assistant's tokens a day the server's value is only the default
while nobody set a number: **the administrator's number is what applies**, above it or below it
(since 0.9.0; before that a number above the server's value was cut back without a word). The
page shows the server's values in the empty fields, and an account's dialog under *Users* shows
the limits in effect for it and the tokens it used today.

The assistant has **two daily token limits**, and they are changed in different places:

- **each person's own** (this table; `assistantTokensPerDay`), on every connection together;
- **a connection's budget** for everyone together (Assistant → the connection's *Models*;
  `connectionTokensPerDay`), which is what bounds a cloud provider's bill.

Raising one does nothing for a person stopped by the other; the refusal says which one it was and
where it is changed.

A request over a limit gets `422 limit_reached`, which the app shows as "Your account allows … Ask an administrator if you need more."

### Colour themes

Users choose from four built-in themes (Indigo, Fjord, Grove, Ember), each in a dark and a light
variant, plus any theme an administrator approved. To make one:

1. **New theme**: start from a built-in theme and give it a name; it is a draft.
2. **Edit**: change any of the 16 colours of both variants, with a live preview of each. The
   readability report lists every text colour below 4.5:1 on its surface.
3. **Approve** once the report is empty (the server checks again). Everyone can pick it from then on.
4. **Retire** an approved theme; its users go back to the instance default. Drafts can be deleted.

Themes are colours only (`#rrggbb` or `#rrggbbaa`), never CSS (ADR 0026). The chart colours stay
the same in every theme.

**People's own themes** (Phase 28): with *Colour themes: Allow to create/edit themes* under Defaults and
features, everyone gets *Create new* in Settings → General: the same editor, started from a theme
they pick, with *Add*, *Export* and *Cancel*, and *Change* on the themes they made. Such a theme is
kept with that person's preferences (at most eight, imported ones included) and seen by nobody else;
it is never offered to others. Hard-to-read pairs are reported, not refused. Switched back to
*Centrally managed themes*, the button goes and the themes people made stay with them. Importing a theme
file works in both settings.

### Assistant

- **Connections**: the model servers people pick from (ADR 0035). The configuration file's are
  listed read only; *Add a connection* stores another one. It starts with the **provider**:
  Anthropic or OpenAI (their own address, so only a label and an API key are asked for), Google
  (Vertex AI: a project, a location you choose and the model ids to offer; no key, see
  `docs/assistant.md` "Using a cloud model"), a local server (Ollama, LM Studio: its address on
  your network), or *Other* for any OpenAI- or Anthropic-compatible address (name, label, API,
  address, cloud or not, default model, the models offered, a context size, an API key). After a
  save the new connection's **Models** open. For Anthropic, OpenAI and Google the form lists the
  provider's models by name, ticked, with a field for any other id and a default among them
  (with none chosen, Anthropic and OpenAI offer every chat model they list; Vertex AI has no list,
  so at least one is needed). One thing is open at a time: a connection's models
  under the list, or the dialog that adds or changes one. The key is stored sealed
  under `FINUANCE_INSTANCE_KEY` and never shown again ("stored", "none", or "unreadable" when it
  was sealed under another instance key); changing the address drops it, so enter it again. Other
  api replicas and the worker pick a change up within a minute.
- **Who picks the model**: **the administrator** (the default) or **each person**. When you pick,
  every question and digest runs on the **default connection** (the first one that is on, unless
  you choose one) and its default model; people see which one in the assistant's settings but
  can't change it, and their own earlier choices come back if you let them pick again.
- **People may change the thinking level** (in *Who picks the model*): on by default. Off, the
  button beside Send offers nothing and every question runs at the model's default, which is the
  level you set for that model under *Tune a model*, or the model's own.
- **What a cloud provider keeps**: one paragraph of yours, shown where a person agrees to a cloud
  connection (retention, logging, what you switched off). Finuance can't know it; you can.
  `docs/assistant.md` "Cloud providers: what leaves and what they keep" lists what to look at for
  Anthropic, OpenAI, a router such as OpenRouter, and Google Cloud.
- **Models** (a button on each connection, the configuration file's included): **On** (a
  connection switched off disappears for people within a minute, its chats and digests use the
  default connection, and its loaded models are unloaded); the **default model** (over the
  connection's own); a **model for photos** (questions with photos go to it when the model in use
  can't read images: the receipts model); and, for Ollama and LM Studio, **Unload a model after**
  10, 15, 30 or 45 minutes, 1, 2 or 4 hours idle (30 by default) or the server's own setting.
  **Test** checks the server (its kind, the models, the time it took); for Ollama the models it has
  loaded are listed with their memory and unload time, with **Load** and **Unload**. Saving,
  switching and loading are in your Activity (ADR 0035 addendum).
  A **daily token budget** per connection counts every user's tokens together, from what the
  server reports; once used up, questions on that connection are refused until the next UTC day
  (ADR 0045). Loading and unloading don't apply to a provider's endpoint.
- **How the assistant's changes are applied** (in *Who picks the model*): each person chooses AUTO
  or MANUAL (the default), or you set one of them for everyone. With a mode for everyone people see
  it under the question field and can't change it, and the server refuses an automatic change in
  MANUAL whatever a browser sends. Sharing with a shared group, a changed split and anything that
  takes a group or a category away wait for a click in both modes.
- **Tuning per model**: for one model, the temperature, thinking level and tool set used when a
  question doesn't set them, the context size, and a short note for that model.
- **Instructions for the assistant**: up to 2,000 characters added to the instructions of every
  question and digest on the instance, after the app's own rules (which they can't change). Every
  user's model reads them, so keep them to tone, language and pointers to articles.
- **Advice library**: short markdown articles the assistant searches for general money questions
  (ADR 0034). Each has a title, an address (slug, unique per language), a two-letter language,
  tags (searched like the title) and a status: only **published** articles are found and readable.
  *Add the starter articles* adds eight original English articles (emergency fund, splitting income,
  subscriptions, debt, saving for a goal, irregular expenses, spending by category, sharing costs)
  as drafts: read them, adjust them to your instance and publish the ones you want. Each ends with a
  "general information, not financial advice" note. Saving, publishing and deleting are in your
  Activity.

### Usage

Instance totals (accounts, active people, transactions, imports, stored files, the assistant's
tokens) and the last 30 days of imports, assistant questions and tokens. A user's detail shows
their assistant runs and tokens over the last 30 days, never what they asked.

On top is **a chart of one figure over time**, for 30 days, 90 days or a year; the tiles under it
choose the figure, and *The chart as a table* lists the same days. The worker writes the
instance's counts once an hour into one row per day (`instance_usage_days`: counts across all
accounts, nothing of any one person), so the newest point is at most an hour old. When that record
starts (the first hour after an upgrade to 0.9, or on a new instance) the year before is filled in
as **estimates**, drawn dashed: an account, a transaction and a file are counted from the day they
were created, the assistant's runs and tokens are its own history, and who was active comes from
the sign-ins in the activity log. What was deleted before the record began is in none of it, so the
dashed part can only be too low.

### Developer

Off unless the instance turns on **developer mode**. Then administrators get a *Developer* section
with:

- **Build**: version (linked to its release), commit (linked to it), build time, Go version,
  environment, the api replica that answered, and the database schema version (marked when it is
  behind what the build expects).
- **Source**: the repository.
- **Links** to the tools around the instance (dashboards, Argo CD, CI/CD), grouped, each opening in
  a new tab. The **ⓘ** next to a link shows how to get in on hover or keyboard focus (a tap keeps it
  open), with a **Copy** button for each command, such as the port-forward or the one that prints a
  password.

Turn it on:

| Where | How |
|---|---|
| Kubernetes (Helm chart) | `developer.enabled: true`, `developer.source`, `developer.links` (see the chart's `values.yaml`; the homelab's are in `deploy/environments/homelab/values.yaml`) |
| Compose, local process | `FINUANCE_DEVELOPER_MODE=true`, optionally `FINUANCE_DEVELOPER_LINKS_FILE` (example: `deploy/developer/links.example.json`; `make up` mounts the folder at `/etc/finuance/developer`) |
| `compose.prod.yaml` | `FINUANCE_DEVELOPER_MODE=true` in `.env` (the build only) |

The links file is JSON: `source` and up to 40 `links` with `group`, `name`, `url`, `note` and up
to 4 `commands`. The api refuses to start on a bad file and names every problem.

Who can see it, and what it may hold:

- Only administrators. `GET /api/v1/admin/developer` answers `404` to everyone else, and to
  administrators too while the mode is off, so nobody else can tell whether it is on. `/meta` and
  `/me` don't mention it, the web app holds none of the links (they come from that request only),
  and the response is never cached.
- **No secrets.** Notes say *how* to get a credential (a command that needs cluster access, a
  password manager), never the credential. Links must be `http`/`https` and may not carry a
  `user:password`; text is shown as plain text.
- Never on a public demo: `FINUANCE_DEVELOPER_MODE` together with `FINUANCE_DEMO_MODE` is a
  configuration error.

## API

Everything the panel does is in `api/openapi.yaml` under the `admin` tag (`/api/v1/admin/…`).
