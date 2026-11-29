# OddsUp: submission text

Ready to paste into the DoraHacks form. Track: **02 · Crypto & DeFi** (Polymarket). Second track, optional: **01 · Messaging & News** (Telegram is part of the same flow). Also eligible for the **Best Telegram integration** prize.

## One line

Your Polymarket position, at a glance on Even G2: one tap to paper-bet, one tap to cash out, and your watch party on Telegram in the loop.

## The problem

You have a position on a game you are watching. Checking it means unlocking the phone, opening Polymarket and finding the market, eyes off the game for 20 seconds, while the price moves in one.

## Who it is for

Polymarket users who follow live sports and fast markets, and the friends they watch with.

## How it works

- **Read.** OddsUp opens straight on the market that matters to you (your wallet positions first, then your open paper bets, your recent taps, your topics). One screen, about eight words: the odds, the score, how your bet is doing.
- **Write.** Tap, tap: a paper bet. Or say *"bet ten on PSG"* and tap once. When the price has moved your way, the same tap cashes out. Paper bets settle from Polymarket's own resolution.
- **Telegram, both ways.** Swipe to share a bet with your watch-party group. Friends back a side with one button under the card, glasses or not, and you read *"@gooner: $10 on Arsenal"* on the glasses. When the glasses are off, the goal and your result reach you on Telegram, because G2 shows nothing in the background.

## What the demo shows

The 2026 Champions League final replayed from Polymarket's real minute-by-minute odds. Five minutes in, a $10 paper bet on PSG by voice, at 39.5¢, shared to the watch party on Telegram. Arsenal score; a friend backs Arsenal from the chat and it shows on the glasses. At 62', PSG at 13%: $10 more, at 12.5¢. The doorbell rings, the glasses stay on, and the equaliser shows on the display at the door, far from the screen. Back at the desk, one cash-out closes both bets: +$7.91. The final ended in a draw after ninety minutes: holding would have lost it all.

## Demo video

Watch (2:51, 1080p, plays in the browser): https://res.cloudinary.com/dwpfqqciu/video/upload/v1795975476/oddsup-even-g2-demo.mp4

The same file in the repository (GitHub offers it as a download): https://github.com/bdubois-builds/Even-Realities-Hackathon-by-TVM-Ventures-Daos-Hub/blob/main/demo-video/oddsup-demo.mp4

The glasses display is a capture of `evenhub-simulator`; the first-person scene around it is computer-generated and the voice is synthetic. `demo-video/README.md` says how every part was made.

## Why it is safe

Paper trading only: no order endpoints, no keys, no funds. Every bet and every cash-out needs an explicit tap on a screen that has actually been drawn. Daily cap, cool-down, single-use quotes. No audio on disk, no transcripts in logs, no secrets in the client. 151 tests, 22 automated rule checks and 20 simulator flows enforce this.

## Built during the hackathon

Everything in the repository (Nov 23–29, 2026). Dependencies and what existed before are listed in the README.

## Checklist before submitting

- [x] `main` has the code (pull request merged)
- [x] Check the repository is public
- [x] Add the demo video link (≤ 3 min) here and at the top of the README
- [ ] Name the community that sent you in "How did you hear about this hackathon?"
- [ ] Optional: attach the `.ehpk` (`VITE_API_BASE=https://your-backend npm run pack`, with the same URL in `app.json` → `permissions.network.whitelist`)
