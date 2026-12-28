import { Networks, StellarWalletsKit, SwkAppDarkTheme } from '@creit.tech/stellar-wallets-kit';
import { HanaModule } from '@creit.tech/stellar-wallets-kit/modules/hana';
import { LobstrModule } from '@creit.tech/stellar-wallets-kit/modules/lobstr';
import { VarialModule } from '@creit.tech/stellar-wallets-kit/modules/varial';
import { xBullModule } from '@creit.tech/stellar-wallets-kit/modules/xbull';

// Only wallets that can sign a message, because that is how a lord signs in. Albedo, Ledger and Trezor cannot
// do it through the kit. Load this file on demand: most players use Quick Play and never need it.
StellarWalletsKit.init({
  modules: [new VarialModule(), new xBullModule(), new LobstrModule(), new HanaModule()],
  network: Networks.TESTNET,
  theme: SwkAppDarkTheme,
  authModal: { showInstallLabel: true, hideUnsupportedWallets: false },
});

export { StellarWalletsKit };
