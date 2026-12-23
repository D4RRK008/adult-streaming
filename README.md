# Afterglow

Live cam platform: WebRTC video, chat, token tips, tip menus and goals, follows,
broadcaster approval, reports and moderation. "Afterglow" is a placeholder name.

## Run it

Needs Node 22.13+.

    npm install
    npm run dev          # http://localhost:3000, with free demo tokens
    npm test

1. Join as a user, then run `npm run make-admin -- <username>` and reload.
2. In a second browser profile, join and use **Broadcast** to apply.
3. As admin, open **Moderation** and approve with an ID-check reference (any text locally).
4. The broadcaster turns on their camera and goes live.

Cameras only work on `localhost` or over HTTPS.

## Media server

By default video goes peer to peer, which is fine for local tests. With LiveKit, broadcasters
upload once, LiveKit sends each viewer a quality that suits their connection, and broadcasters
and viewers never see each other's IP addresses.

    cp .env.example .env       # then fill in LIVEKIT_API_SECRET
    docker compose up -d
    npm run dev                # prints "video: LiveKit"

In production, put LiveKit behind TLS on its own domain, use a `wss://` `LIVEKIT_URL`, set
`LIVEKIT_NODE_IP` to the server's public IP, and open ports 7881/tcp and 7882/udp. Enable
LiveKit's built-in TURN/TLS for viewers on strict networks. Keep `auto_create: false`.
If you use a hosted provider instead, check first that its terms allow adult content.

## Settings (environment variables)

| Name | Purpose |
|---|---|
| `NODE_ENV=production` | Secure cookies (HTTPS required); demo tokens forced off |
| `CLIENT_IP_HEADER` | Header holding the visitor's IP, if your host sets one (`cf-connecting-ip` on Render) |
| `TRUST_PROXY=1` | Set when behind one reverse proxy, so rate limits see real IPs |
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | Media server. Unset means peer to peer |
| `LIVEKIT_API_URL` | Optional private address the app uses to reach LiveKit |
| `TURN_URL`, `TURN_SECRET` | coturn server for peer-to-peer mode only. When set, all video is relayed |
| `STUN_URL`, `PORT`, `DB_PATH`, `MAX_VIEWERS` | Optional; viewers per room default to 1000 with LiveKit, 25 without |

## Deploy on Render

`render.yaml` defines the web app and its database disk. In Render: **New > Blueprint**, pick this
repo and branch, and enter the LiveKit values. Then open the service's **Shell** and run
`npm run make-admin -- <username>`. LiveKit itself must run elsewhere because it needs UDP.
Check that each host's terms allow adult content.

## Before a public launch

- **ID and age checks for performers.** Approval currently relies on a moderator typing in the
  reference from an outside ID check. Connect an ID vendor, and keep the records your law
  requires (in the US, 18 U.S.C. 2257). Co-performers need checks too.
- **Viewer age checks.** The gate is self-declared. Many US states, the UK and others require real
  verification. Replace `ageOk` in `server.js` with the vendor's signed result.
- **Privacy.** Use LiveKit for any real use. Peer-to-peer mode without TURN exposes IP addresses.
- **Scale.** Load-test before relying on the 1000-viewer default; it is a cap, not a measured
  capacity. Room and chat state is in memory, so run one app process.
- **Payments and payouts.** Neither is connected. Use a processor that accepts adult businesses
  (mainstream ones generally do not), and credit tokens only from its signed webhook.
- **Moderation.** Staff it whenever streams are live. Have a process for reporting child sexual
  abuse material (NCMEC in the US), and for takedown requests.
- **Legal.** Terms, privacy policy, performer agreement, and advice from an adult-industry lawyer.
