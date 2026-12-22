# Aula for a family chat

A second server in this repository, for a chat that several people use (built
for Open WebUI). Each person signs in to **their own** Aula, from a link in the
chat. The ordinary server (`pnpm mcp`) has one login and is unchanged.

Code: `packages/mcp-server/src/family/`. Image: `family/Dockerfile`.

## How it works

1. The chat sends each request with the signed-in person's own access token from
   the identity provider (Open WebUI: auth type **OAuth**, called `system_oauth`
   inside). The provider's userinfo endpoint says whose it is.
2. Somebody without an Aula login gets a personal link, valid for 20 minutes.
3. The link opens a sign-in page in Danish, with up to two ways in:
   - **QR code:** the page is opened on another screen (its first page shows a
     code for the camera) and scanned with the MitID app.
   - **Aula's own page** (`AULA_FAMILY_BROWSER_LOGIN=1`, off by default): the
     phone signs in at Aula itself, and the address it ends on is pasted here.
4. The login is renewed every few minutes. When Aula ends it, the person gets a
   new link the next time they ask, and optionally a Gotify message goes out.

MitID's QR code can't be skipped: it proves that the person who approves sits at
the screen where the login happens.

## Tools

`Read_Aula_messages`, `Read_school_timetable` and `Check_Aula_login`. They only
read. The answers are short, plain Danish text for a small local model. Messages
Aula marks as sensitive are counted, not shown.

The wording is tested with gemma 4 26B (88 questions, one empty answer). Two
things to keep: don't mention a link in the instructions, or the model makes one
up, and never return an empty list when Aula couldn't be read, or it says there
is nothing new.

## Settings

| Variable | |
|---|---|
| `AULA_FAMILY_URL` | Public address of this server, `https://…` |
| `AULA_FAMILY_USERINFO_URL` | The identity provider's userinfo endpoint |
| `AULA_MCP_KEY` | Encrypts the stored logins: `openssl rand -hex 32` |
| `AULA_FAMILY_CLIENT_ID` | Only accept tokens issued to this client (the chat). Recommended |
| `AULA_FAMILY_GROUP` | Only accept members of this group. Needs the `groups` scope |
| `AULA_FAMILY_BROWSER_LOGIN` | `1` offers signing in on Aula's own page |
| `AULA_FAMILY_GOTIFY_URL`, `_TOKEN` | Message when a login has ended |
| `AULA_FAMILY_DIR`, `_PORT`, `_HOST` | `/data`, `7879`, `0.0.0.0` |

## Security

- One folder, token file and session cache per person. A session id works only
  for the person who opened it.
- A sign-in link connects whoever signs in to the person who **asked** for it, so
  don't forward it. It works once, and allows five tries, because MitID locks an
  account after repeated failures.
- The log has no names, MitID ids, tokens, links or message text.
- Whoever runs the server can technically read the logins.
