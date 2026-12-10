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

`render.yaml` in the repository root sets the server up on Render (free plan). Once it runs, its address
(`wss://<name>.onrender.com`) must match `MP_DEFAULT` near the top of the online code in `index.html`. Players can also
type another server address under *Server address* in the Online window, and `?mp=wss://…` in the game's URL does the same.

On the free plan the server goes to sleep when nobody has used it for a while. The first player to connect waits up to a
minute while it starts; the game says so while it waits. A restart ends rooms and races in progress, and nothing
else is lost. Bets are settled the next time each player connects: a player who was in a race the server no longer
knows about gets their stake back.
