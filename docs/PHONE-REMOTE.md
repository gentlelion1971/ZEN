# Phone remote control

Owner request 2026-12-17: a phone app to remote-control ZEN and get
feedback, plus text/email-style remote communication. Much of this
already existed; this document records the audit, the ranked channels,
and the slice added on top.

## What already existed (audit)

- `src/main/remote.ts`: authenticated HTTP API on port 47831, disabled
  by default (`remoteEnabled` setting, Settings -> Phone access).
  One-time QR pairing code (10-minute TTL), long-lived device token
  stored only as a SHA-256 hash, device revocation, Tailscale status
  and guided install. Endpoints: status, pair, chats, messages, send
  (202 + poll), tasks, notifications, memories.
- `companion-ios/`: native SwiftUI iPhone companion (QR pairing, chat,
  notifications, Tailscale-first endpoint selection). Never compiled
  on a Mac in this project yet; needs an Apple Developer team.
- `src/main/channels/`: messaging channel framework with a WeChat
  adapter (QR login, owner allowlist). Region-limited by Tencent
  rollout; not usable from the US yet.
- Email: IMAP/SMTP accounts already configured for mail tools.

## Ranked channels

1. **Mobile web remote over LAN/Tailscale (shipped in this slice).**
   No install, works on iOS and Android: open
   `http://<pc-lan-or-tailscale-ip>:47831/` in the phone browser,
   enter the pairing code shown on the PC, then submit tasks, watch
   messages/notifications, and answer approvals. Add to home screen
   for an app-like icon. Away from home it rides the private Tailscale
   mesh; no public exposure, no port forwarding, no cloud relay.
2. **Messaging gateways (partially existing).** WeChat adapter exists
   behind an owner allowlist. Telegram is the natural next adapter
   (bot token, owner chat-id allowlist, long polling, no public
   endpoint); WhatsApp needs a business/API account and is heavier.
   Email command channel is possible over existing IMAP/SMTP but is
   slow and spoof-prone, so it should only ever accept commands from
   the owner's address with a per-message code, and never approvals.
3. **Native iOS companion (existing code).** Best feedback quality
   (push-style background refresh, camera/mic), but blocked on Mac
   build + Apple Developer signing. The mobile web remote covers the
   same API meanwhile, so the native app is an upgrade, not a gate.

## Added in this slice

- `src/main/phone-remote.ts`: pure, unit-tested pieces.
  - `PairingGuard`: per-source pairing rate limit (5 wrong codes ->
    5-minute lockout), constant-time code comparison.
  - `ApprovalRegistry`: desktop confirmations mirrored to paired
    phones; resolving on the phone calls the same finish callback as
    the desktop dialog, exactly once. Desktop stays authoritative.
  - `MOBILE_REMOTE_HTML`: install-free mobile page (pair, send task,
    approvals, notifications, latest messages, unpair). No external
    assets; token kept in the phone browser's local storage.
  - Security headers on every remote response; no CORS.
- `src/main/remote.ts`: serves the page at `GET /`, enforces the
  pairing guard, adds `GET /api/approvals` and
  `POST /api/approvals/:id` (Bearer device token required, like every
  endpoint except status/pair/page).
- `src/main/main.ts`: confirmation requests register into the
  approval registry and are removed when resolved anywhere.

## Security rules

- Remote access stays **disabled by default**; the owner turns it on
  in Settings -> Phone access.
- Pairing happens at home with a one-time code; tokens are hashed at
  rest and revocable per device.
- **Never port-forward 47831 to the public internet.** LAN at home,
  Tailscale away. The page and API have no cloud relay.
- Approvals from a phone require a paired device token; a stolen
  phone is handled by revoking the device on the PC.
- Messaging gateways must keep an owner allowlist; unknown senders
  get no agent access.

## Next steps

1. Owner: enable Phone access, pair the phone browser at home,
   install Tailscale on PC + phone, verify away-from-home task +
   approval + notification round trip.
2. Telegram adapter on the existing channel framework (owner
   allowlist) for text-style control without Tailscale.
3. Native iOS companion build/signing when a Mac + developer team
   are available; reuse the same API including approvals.
