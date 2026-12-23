# NOXA Private Messaging App

A private messenger with no phone number and no email. Messages, photos, videos and calls are end-to-end encrypted.
It has not had an independent security audit.

## Put it online with GitHub Pages
1. Upload these files to a **public** repository, with `index.html` at the top level.
2. Open Settings > Pages. Choose "Deploy from a branch", then `main` and `/ (root)`, then Save.
3. After a few minutes the site is at `https://USERNAME.github.io/REPOSITORY/`.

| Page | Address ends with |
|---|---|
| Website | `/` |
| App | `/app.html` |
| Owner dashboard | `/admin.html` |

## Install it
- **Android (Chrome):** open `/app.html`, tap the menu, then "Install app" or "Add to Home screen".
- **iPhone (Safari):** open `/app.html`, tap Share, then "Add to Home Screen".
- **Computer (Chrome or Edge):** open `/app.html` and use the install button in the address bar.

It is installed from the web address, not from the Play Store or App Store. It needs internet to send and receive.

## Use it
- **Create an account:** a name, a username and a password of at least 12 characters. A lost password cannot be recovered.
- **Start a chat:** tap the pencil and type your friend's username.
- **Invite someone:** Settings, then copy your link or save your QR code.
- **Photos and videos:** tap + in a chat (up to 20 MB).
- **Calls:** tap the phone or camera button.
- **Groups (up to 4 people):** chat with two friends first, then pencil > Make a group.
- **Notifications:** Settings > Notifications > Turn on. On iPhone, install the app first.
- **Disappearing messages:** tap the timer line at the top of a chat.
- **Check who you are talking to:** tap Safety and compare the numbers in person.
- **Block, sign out, delete account:** Block is in the chat; the others are in Settings.

## Owner dashboard
1. Open `/admin.html`. Bookmark it.
2. Sign in with the owner account's username and password.

It shows total users, new sign-ups, groups and stored messages. It never shows message text.
The one-time owner code is only for setting up a new project. On the live project an owner is already set, so no code is needed.
Never write passwords or codes in this file: a public repository can be read by anyone.

## Supabase (already set up)
Project `NOXA` (free plan, London). Database, file storage and both functions are done.
Free projects pause after about a week without use: open supabase.com, choose NOXA, tap Restore.
Free storage is about 1 GB, so large videos fill it quickly.

To rebuild on a new project:
1. In the SQL Editor run `supabase/schema.sql`, then `upgrade_2.sql` and `upgrade_3.sql`.
2. Deploy `supabase/functions/signup` and `supabase/functions/push` with "Verify JWT" turned off.
3. Put the new URL and publishable key in `js/config.js`, and the new URL in the security line at the top of `app.html`.

Never put a secret or `service_role` key in this folder.

## Call relay
Calls use Cloudflare's TURN relay, already set up for the live project. On a new project, create a TURN key at
dash.cloudflare.com (Realtime > TURN Server) and add the Supabase Edge Function secrets `TURN_KEY_ID` and
`TURN_KEY_TOKEN`. Never put them in these files.

## Limits
- Not independently audited. Do not rely on it where a leak could endanger someone.
- A lost password cannot be recovered. A weak password weakens the encryption.
- The server sees usernames, names, group names, who talks to whom, file sizes, and when.
- People in a call can see each other's internet (IP) address. So can Cloudflare or Google's connection servers.
- Videos are sent as they are and may carry hidden details such as location. Photos are cleaned.
- No forward secrecy: a stolen password exposes stored messages.
- Whoever controls the web hosting could change the app's code. Protect that account.

## Credits
NOXA's code was written with Claude, an AI model. It has not had an independent security audit.
QR codes: QRCode for JavaScript by Kazuhiko Arase (MIT).
