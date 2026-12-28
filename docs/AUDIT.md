# Game audit

What was broken, what changed, and what still needs a decision. Every fixed engine bug has a regression
test in `apps/node/src/mechanics.test.ts` (`pnpm test:mechanics`). Balance numbers come from
`pnpm sim:balance`: four scripted bots per season, so treat them as a guide, not as player data.

## Needs a decision

1. **The deployed contracts still hold the old ZK keys, which can be forged.** The repo has new ones (see below).
   Run `pnpm vkeys --send`, and again with `--network futurenet`, when you deploy this version. Until then the game
   works, but the contracts refuse its proofs.
2. **The contracts have their own combat and economy numbers.** They were not changed or redeployed.

## ZK keys

- The first keys could be forged. Phase 2 of the Groth16 setup used only a public constant beacon, so its trapdoor was
  public, and a forged proof with made-up public inputs was accepted for all three circuits.
- The new keys add secret randomness that was never stored. The same forgery is refused, and `pnpm test:circuits`
  (part of `pnpm check`) fails if keys like the old ones, or keys that do not match each other, are committed.
- The three proving keys (0.5 MB each) are now in git, so a fresh clone can prove. Before, it could not.
- One machine ran the whole setup, so players have to trust it. That is fine for a testnet. Before real money is
  involved, several independent people should each add a contribution.

## Fixed: exploits

| Bug | Before |
| :-- | :-- |
| Harvest spam minted Gold (1g and 1s minimum per call) | 960g in a minute instead of 86g |
| One harvest after a day away won the Crown | 24,480 Essence |
| Submitting a reveal several times cloned troops | 35 units instead of 15 |
| Two lords could claim one hex at once | both paid and "won" |
| Submitting a scout answer several times paid each time | 3x the fee |
| Unanswered scouts drained offline lords | 250g from 25 scouts |
| An unsealed defender could pick the perfect counter and trap after seeing the attackers | always |
| A besieged hex could be re-sealed with a counter | always |
| Delve results were readable from public drand data before choosing | 60 of 60 predicted |
| Trading a hex between two accounts minted Essence | 15 per trade |
| `/api/realm`, `/api/events`, deed lookups and WebSockets showed the whole map, or any lord's view, to anyone | 256 of 256 hexes |
| Action replies held the whole map unless the client asked for fog, and `fogView: false` skipped the fog rules | always |
| Shared map charts were signed with a key found in this repo, so a chart of the whole map could be forged | always |
| Lord search and the ladder showed every rival's Gold, and march proofs showed where the march left from | always |

## Fixed: broken behaviour

- Conquering a hex handed over the loser's recruits in training.
- Losing a Stronghold left 30g of its bond stuck forever.
- Abandoned marches never came home. They now return 60 seconds after their ETA.
- A squad that beat a Rift on a rival's hex vanished.
- Traps showed a price that was never charged, and Eclipse Veil did nothing.
- Leaving a Warband as leader left it without one, and empty bands stayed listed.
- The web client showed wrong delve rewards and used its own outdated copy of the combat formula.
- Human players had 14 seconds to answer a siege by hand while agents did it automatically. **Auto-Battle**
  now defends sealed hexes and answers scouts while the tab is open.
- Unit tests failed on Node 20. The repo now declares Node 22.15 or newer.

## Changed: balance

| Four scripted lords | Before, Blitz | After, Blitz | Two-week season |
| :-- | --: | --: | --: |
| Median length | 3.5 min | 9.6 min | 10 d 23 h |
| Warlord wins | 68% | 43% | 37% |
| Balanced wins | 16% | 31% | 32% |
| Rifter wins | 16% | 13% | 25% |
| Turtle wins | 0% | 13% | 6% |

Before: 100 seasons. After: 400 each. In the two-week runs every lord sleeps 8 hours a day and checks in every
2 to 4 hours.

- One counter cycle at +30%, the same order as `contracts/realm-core`. Units have separate attack and defense.
- Every recruit costs 14g. Class is secret until battle, so per-class prices only rewarded buying the cheapest.
- Losses follow how close the fight was, so one-unit raids no longer grind down large garrisons.
- Missed reveals defend at 70% (was 35%) and unsealed hexes at 85%.
- Land pays less Essence; Rifts, Keeps and Vaults matter more. A level 3 Keep or Vault pays 10 a minute, so
  building up is a real plan. The two-week Crown takes 5,500 Essence, or 18 Deeds and 5,000.

## Added: two-week seasons

- `PACE_RULES` in `packages/game-core` holds everything that differs between the paces. One game second is
  8 minutes in a campaign. Siege and scout windows, storage, shields and recalls have their own real-time
  values, because people sleep.
- A season ends after 14 days on Essence if nobody takes the Crown. Past champions are kept.
- Season clocks, cooldowns and each lord's recent events survive a restart.
- Rift Essence follows the clock instead of counting ticks.

## Wallets

- The game uses [Stellar Wallets Kit](https://github.com/Creit-Tech/Stellar-Wallets-Kit) for Varial (formerly Freighter),
  xBull, LOBSTR and Hana. Connecting a wallet never worked before: the button looked for a page global the extension
  does not add, and the browser's session key was registered without the signature the server asks for.
- The wallet signs a plain-text approval ([SEP-53](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0053.md))
  that lets a key made in this browser play for 24 hours. The game never asks for it in the background.
- Connecting, importing or starting a new lord keeps the earlier ones under the lord menu. Their keys used to be overwritten.

## Changed: interface

- Returning players land in the shard they live in. They used to be sent to the "recommended" one.
- A **Today** panel shows the season, what needs attention next, and what happened while you were away.
- The header shows the season day instead of a randomness round number.
- Phones get a two-row header, bottom navigation and one sheet at a time. Panels used to cover each other.
- Panel text is at least 11.5px (much of it was 8 to 10px). Labels drawn on the map scale with the zoom.
  Controls are at least 24px, or 44px for most on touch.
- On a phone the map moves the tapped hex above the sheet, and picking a march target hides the sheet and shows
  the whole range. A picked target is marked on the map and opens with a suggested squad.
- The scan energy timer follows the season's pace. It ran 120 times too fast in two-week seasons, so the client
  kept trying scans the server refused.
- Optional browser alerts for sieges, arrivals and full storage while the game is open in a background tab.
- One header menu each for your realm, settings, shard and lord replaces five popovers and four toggle buttons.
- Four side tabs instead of five. Proofs, contracts, randomness and agents sit folded under **More**.
- Laptops show one side panel at a time, like phones. On a 1280x720 laptop with **Today** open, the map went from
  37% to 64% of the window, and 42 visible controls became 20. On a phone with a hex open it went from 19% to 26%.
- The guide says one thing per step, and the welcome card is one sentence and a button.
- The welcome card asks whether you want a quick match or the two-week season. Before, the only way in was the shard menu,
  which never said which shard was the long one. Newcomers are sent to a standard-stakes shard with people online.
- The shard menu shows the pace, who is online and which seasons are finished. The server never sent that last one.
- Rankings show every lord's real Deed count. They used to count only the hexes you could see, so rivals looked weaker.
- Event text and tooltips say Gold and Relic instead of naming token standards.
- Upgrade prices are always visible, timers read "5h 12m", and the harvest preview uses the server's formula.

## How the fog is enforced

The server decides what each lord sees. A signed `view-token` action returns a token for reading that lord's map, and
signed actions reply with the signer's own view. Everyone else gets one empty clearing. Tests and operators can read
the whole map only if the node was started with `HEX_OBSERVER_KEY`. `pnpm test:dark-forest` check 11 tries the bypasses.

## Known gaps

- Anyone can make many wallets. Each one shows a different unowned clearing of up to 19 hexes before settling, so a
  patient player can still learn some terrain, but never another lord's hexes.
- Turtle is still the weakest style in two-week seasons, and the Goofy Decoy Banner has no measurable value in the simulator,
  which does not model bluffing.
- Peepbow is rarely worth fielding in defense behind a level 2 or 3 Keep.
- A sealed garrison can only be revealed by its owner's browser or agent. A lord who stays away longer than
  10 hours in a two-week season defends at 70%.
- Only Varial's page protocol was tested, with a simulated extension. xBull, LOBSTR and Hana were not tried. A wallet that
  signs messages in another format is refused with a message saying so.
- Alerts only work while the game is open in a tab. There is no push or email for a closed browser, and Chrome
  on Android does not support this kind of alert.
- Two-week balance is simulated with four lords, not played by people.
