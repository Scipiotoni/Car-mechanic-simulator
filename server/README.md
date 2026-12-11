# Online server

The game itself is `index.html`, served by GitHub Pages. This folder is the small server that the **Online** window
connects to. It handles who is online, the lobby chat, race rooms, where each car is during a race, and who finished first.
It stores nothing about anyone's garage: saves stay in each player's browser (and in the online backup, below).

It is plain Node (18 or newer) with no packages to install.

```
node server.js        # listens on PORT, default 8080
node test.js          # starts its own copy on a spare port and runs the checks
```

## Settings

| Variable   | Default | What it does |
|------------|---------|--------------|
| `PORT`     | `8080`  | Port to listen on (hosts such as Render set it). |
| `GAME_URL` | the GitHub Pages address | Visiting the server in a browser redirects here. |
| `ORIGINS`  | `https://scipiotoni.github.io,http://localhost,http://127.0.0.1` | Pages that may connect, comma-separated. `*` allows any. |

`GET /health` answers `{"ok":true,"players":…,"rooms":…}`.

## Deploying

The server runs on Render as the web service `blueprint-garage-online` (Frankfurt, free plan), at
`wss://blueprint-garage-online.onrender.com`. That address is `MP_DEFAULT` near the top of the online code in
`index.html`. `render.yaml` in the repository root holds the same settings, for setting it up again. Players can also
type another server address under *Server address* in the Online window, and `?mp=wss://…` in the game's URL does the same.

Render deploys the server again whenever `main` changes, even when only the game changed. That restarts it: rooms and
races in progress end. Nothing else is lost: bets are settled the next time each player connects, and a player who
was in a race the server no longer knows about gets their stake back.

On the free plan the server goes to sleep when nobody has used it for a while. The first player to connect waits up to
a minute while it starts, and the game says so while it waits.

## Online backups

Players can turn on an online backup in How to play. Their garage is then copied to a Supabase database (project
`blueprint-garage-backup`, Frankfurt, free plan) under a backup code such as `GARAGE-7KQ2-M9XD-4HPA`, which loads it on any
device. There are no accounts: the code is the key. `backup.sql` holds the table and functions; the game calls the
functions directly with the project's publishable key (`CLOUD` in `index.html`), which can do nothing else.

A free Supabase project pauses after a week in which nobody used it. Backups then fail (the game keeps saving in the
browser and says the backup server can't be reached) until the project is restored from the Supabase dashboard;
nothing stored is lost. The free database holds 500 MB; the functions refuse new backups past 400 MB (about 7,000 garages).
