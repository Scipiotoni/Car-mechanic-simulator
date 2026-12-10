# Online server

The game itself is `index.html`, served by GitHub Pages. This folder is the small server that the **Online** window
connects to. It handles who is online, the lobby chat, race rooms, where each car is during a race, and who finished first.
It stores nothing about anyone's garage: saves stay in each player's browser.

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
