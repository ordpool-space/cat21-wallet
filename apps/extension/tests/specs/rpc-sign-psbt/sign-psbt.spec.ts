import { sha256 } from '@noble/hashes/sha256';
import { hexToBytes } from '@noble/hashes/utils';
import { BrowserContext, Page, type Request, type Route } from '@playwright/test';
import { HDKey } from '@scure/bip32';
import { mnemonicToSeedSync } from '@scure/bip39';
import * as btc from '@scure/btc-signer';
import { bytesToHex } from '@stacks/common';
// HACK -- Cat21: the testnet's bitcoin API runs on this machine.
import { clickThatClosesPopup } from '@tests/click-that-closes-popup';
import { answerTestnetFeeRates } from '@tests/fixtures/answer-in-page';
import {
  confirmSignature,
  confirmVeryHighFee,
  tickEveryAsset,
} from '@tests/fixtures/confirm-signature';
import { LOOPBACK_TESTNET, startLoopbackTestnet } from '@tests/fixtures/loopback-testnet';
import { requestReady } from '@tests/fixtures/request-ready';
import { TEST_ACCOUNT_SECRET_KEY } from '@tests/page-object-models/onboarding.page';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { esploraTransaction, sentTransaction } from '@tests/unit/esplora-tx-fetch';

import {
  type BtcSignerNetwork,
  compileWshDescriptor,
  ecdsaPublicKeyToSchnorr,
  makeNativeSegwitAddressIndexDerivationPath,
  makeTaprootAddressIndexDerivationPath,
} from '@leather.io/bitcoin';
import { RpcErrorCode, type RpcParams, type signPsbt } from '@leather.io/rpc';

import { test } from '../../fixtures/fixtures';
import { takeUxPicture } from '../../fixtures/ux-picture';

// HACK -- Cat21: a broadcast answer counts only when it is a txid (64 hex,
// ordpool-sdk's txidFromBroadcastResponse), so the mocked answer is one; the
// upstream string 'not-a-real-txid-response' is not.
const BROADCAST_TXID = 'f'.repeat(64);

// HACK -- Cat21: what electrs answers when the node refuses a transaction
// (`src/rest.rs`). Only a refusal says it was not sent; upstream answers 500.
const refusedByNode = {
  status: 400,
  contentType: 'text/plain',
  body: 'sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met"}',
};

// HACK -- Cat21: the transaction whose post fails below and the two its coins come from. The
// testnet server knew none of them (curl, 2026-12-26T21:22:24Z): `[[],[],[]]`.
const unknownTestnetTxids = [
  '385ba3b8ad1e640e6012722d568d81c1896ae23dc20d094568b842a5948b47ee',
  '5b9f84536e11c71aea75b34aed896baf4474b9f85a2e182061a27c330978458a',
  '8d968bcba8e4923675ad53b42f89223abd6dbea9f8a393f35eff0b725ffd50e8',
];

interface SpentCoin {
  txid: string;
  index: number;
  witnessUtxo: { amount: bigint; script: Uint8Array };
}

function createKeychainFromTestMnmeonic() {
  const seed = mnemonicToSeedSync(TEST_ACCOUNT_SECRET_KEY);
  const keychain = HDKey.fromMasterSeed(seed);
  return keychain.derive(
    makeNativeSegwitAddressIndexDerivationPath({
      // HACK -- Cat21: coin type 0 on every network (coinTypeMap in
      // packages/bitcoin/src/utils/bitcoin.utils.ts). Upstream: network: 'testnet',
      network: 'mainnet',
      accountIndex: 0,
      changeIndex: 0,
      addressIndex: 0,
    })
  );
}

function createTaprootKeychainFromTestMnemonic() {
  const seed = mnemonicToSeedSync(TEST_ACCOUNT_SECRET_KEY);
  const keychain = HDKey.fromMasterSeed(seed);
  return keychain.derive(
    makeTaprootAddressIndexDerivationPath({
      // HACK -- Cat21: coin type 0 on every network (coinTypeMap in
      // packages/bitcoin/src/utils/bitcoin.utils.ts). Upstream: network: 'testnet',
      network: 'mainnet',
      accountIndex: 0,
      changeIndex: 0,
      addressIndex: 0,
    })
  );
}

test.describe('Sign PSBT', () => {
  /* HACK -- Cat21: the wallet signs a coin its network has, so the testnet is
     one of this machine and knows the coins of each request. The wallet is the
     one of the public secret key the signatures are compared with. Upstream:
  test.beforeEach(async ({ extensionId, globalPage, onboardingPage, page }) => {
    await globalPage.setupAndUseApiCalls(extensionId);
    await onboardingPage.signInWithTestAccount(extensionId);
    await page.goto('localhost:3000');
  }); */
  test.setTimeout(60_000);
  let testnet: Awaited<ReturnType<typeof startLoopbackTestnet>> | undefined;

  test.beforeEach(async ({ extensionId, globalPage, onboardingPage, page }) => {
    await globalPage.setupAndUseApiCalls(extensionId);
    await onboardingPage.signInWithPublicTestWallet(extensionId);
    testnet = await startLoopbackTestnet(page, extensionId);
    await page.goto('localhost:3000');
  });

  test.afterEach(async () => {
    await testnet?.stop();
    testnet = undefined;
  });

  const addressKeychain = createKeychainFromTestMnmeonic();
  if (!addressKeychain.publicKey) throw new Error('No publicKey');

  const bitcoinTestnet: BtcSignerNetwork = {
    bech32: 'tb',
    pubKeyHash: 0x6f,
    scriptHash: 0xc4,
    wif: 0xef,
  };

  /** HACK -- Cat21: the wallet signs a coin whose transaction hashes to its txid, so
     each is paid by such a one, made from the txid upstream names. */
  function coinOf<T extends SpentCoin>(input: T): T {
    return { ...input, txid: sentTransaction(input.txid, outputsWith(input)) };
  }

  /** The outputs of a transaction up to the one `index` names, each the coin itself. */
  function outputsWith({ index, witnessUtxo }: Omit<SpentCoin, 'txid'>) {
    const coin = {
      scriptpubkey: bytesToHex(witnessUtxo.script),
      scriptpubkey_address: btc
        .Address(bitcoinTestnet)
        .encode(btc.OutScript.decode(witnessUtxo.script)),
      value: Number(witnessUtxo.amount),
    };
    return Array.from({ length: index + 1 }, () => coin);
  }

  function createTestPsbt() {
    const psbt = new btc.Transaction();
    psbt.addInput(
      coinOf({
        txid: '2965dc62a012028b529c902da59606d65d35353c966aeaf9287f534547609f5f',
        index: 1,
        witnessUtxo: {
          amount: 4805n,
          script: btc.p2wpkh(addressKeychain.publicKey!, bitcoinTestnet).script,
        },
      })
    );

    psbt.addInput(
      coinOf({
        txid: '2f8d36ef381ae03a7613ff9f91088a2072363a0ef4c83a51c1fed0a3230869fe',
        index: 1,
        witnessUtxo: {
          amount: 15855487n,
          script: btc.p2wpkh(addressKeychain.publicKey!, bitcoinTestnet).script,
        },
      })
    );

    psbt.addOutputAddress('tb1q4qgnjewwun2llgken94zqjrx5kpqqycaz5522d', 1000n, bitcoinTestnet);
    return psbt;
  }

  function clickActionButton(context: BrowserContext) {
    /* HACK -- Cat21: `ratesRead` waits until the window has read the fee rates. Upstream:
    return async (buttonToPress: 'Cancel' | 'Confirm') => {
    */
    return async (
      buttonToPress: 'Cancel' | 'Confirm' | 'Confirm very high fee',
      ratesRead?: () => Promise<void>
    ) => {
      const popup = await context.waitForEvent('page');
      await ratesRead?.();
      await popup.waitForTimeout(1000);
      // HACK -- Cat21: no index can say what a testnet coin carries, and each request here pays
      // somebody else, so its boxes are ticked. Confirm is free once the end was in view.
      if (buttonToPress === 'Confirm') {
        await tickEveryAsset(popup);
        return confirmSignature(popup);
      }
      // HACK -- Cat21: the two inputs of `createTestPsbt` pay almost all they hold as the fee.
      if (buttonToPress === 'Confirm very high fee') {
        await test
          .expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtHighFee))
          .toHaveText(
            /^The fee is very high: 0\.15859292\sBTC.*, about 29,748 times what a fast confirmation costs right now\.$/u,
            requestReady
          );
        await tickEveryAsset(popup);
        return confirmVeryHighFee(popup);
      }
      const btn = popup.locator(`text="${buttonToPress}"`);
      // HACK -- Cat21: "Cancel" closes the window. Upstream: await btn.click();
      await clickThatClosesPopup(popup, btn);
    };
  }

  /* HACK -- Cat21: the dialog says why it does not sign before anything is
     confirmed. Upstream signs after "Confirm" and shows "Failed to sign". */
  async function readRefusalAndCancel(context: BrowserContext, reason: string) {
    const popup = await context.waitForEvent('page');
    const refusal = popup.getByTestId(SendCryptoAssetSelectors.PsbtRefusal);
    await test.expect(refusal).toContainText(reason, { timeout: 15_000 });
    await test.expect(popup.getByRole('button', { name: 'Confirm' })).toBeDisabled();
    await clickThatClosesPopup(popup, popup.locator('text="Cancel"'));
  }

  async function interceptBroadcastRequest(
    context: BrowserContext,
    callback: (route: Route) => Promise<void>
  ) {
    // HACK -- Cat21: the extension's service worker sends it, not the page. Upstream:
    // const popup = await context.waitForEvent('page');
    // const requestPromise = popup.waitForRequest('**/api/tx');
    // await popup.route('**/api/tx', async route => await callback(route));
    const requestPromise = context.waitForEvent('request', request =>
      new URL(request.url()).pathname.endsWith('/api/tx')
    );
    await context.route('**/api/tx', async route => await callback(route));
    return requestPromise;
  }

  /**
   * HACK -- Cat21: the wallet names the transaction it posted, not what a server calls it.
   * It is the one that was asked for: a signature of a segwit input does not change the txid.
   */
  function txidOf(request: Request, requested: btc.Transaction) {
    const hex = request.postData() ?? '';
    const { id } = btc.Transaction.fromRaw(hexToBytes(hex), { allowUnknownInputs: true });
    test.expect(id).toEqual(bytesToHex(sha256(sha256(requested.unsignedTx)).reverse()));
    return id;
  }

  /** HACK -- Cat21: the network has the coins the PSBT spends, as the PSBT describes them. */
  function publishCoins(hex: string) {
    if (!testnet) throw new Error('The testnet is not running');
    const psbt = btc.Transaction.fromPSBT(hexToBytes(hex));
    for (let i = 0; i < psbt.inputsLength; i += 1) {
      const { txid, index, witnessUtxo } = psbt.getInput(i);
      if (!txid || index === undefined || !witnessUtxo) throw new Error(`Input ${i} is no coin`);
      const id = bytesToHex(txid);
      testnet.transactions.set(id, esploraTransaction(id, outputsWith({ index, witnessUtxo })));
    }
  }

  function initiatePsbtSigning(page: Page) {
    return async (params: RpcParams<typeof signPsbt> & { broadcast?: boolean }) => {
      publishCoins(params.hex);
      return page.evaluate(
        params =>
          (window as any).LeatherProvider.request('signPsbt', {
            ...params,
          }).catch((e: unknown) => e),
        { ...params }
      );
    };
  }

  function createExpectedResult(hex: string, txid?: string) {
    return {
      jsonrpc: '2.0',
      result: txid ? { hex, txid } : { hex },
    };
  }

  function createExpectedError(code: number, message: string, data?: unknown) {
    return {
      jsonrpc: '2.0',
      error: data ? { code, message, data } : { code, message },
    };
  }

  // Hard coded result of tx above
  // HACK -- Cat21: with the coins of the public test wallet, here and in the signed one below.
  const unsignedPsbtHexWithTwoInputs =
    '70736274ff01007b02000000028a457809337ca26120182e5af8b97444af6b89ed4ab375ea1ac7116e53849f5b0100000000ffffffffe850fd5f720bff5ef393a3f8a9be6dbd3a22892fb453ad753692e4a8cb8b968d0100000000ffffffff01e803000000000000160014a8113965cee4d5ffa2d9996a204866a58200131d000000000001011fc512000000000000160014c0cebcd6c3d3ca8c75dc5ec62ebe55330ef910e20001011f7feff10000000000160014c0cebcd6c3d3ca8c75dc5ec62ebe55330ef910e20000';

  test.expect(bytesToHex(createTestPsbt().toPSBT())).toEqual(unsignedPsbtHexWithTwoInputs);

  test('that all inputs are signed even if the number of inputs is greater than vout index', async ({
    page,
    context,
  }) => {
    // HACK -- Cat21: a fee as high as this one is compared with the present rates.
    const ratesRead = await answerTestnetFeeRates(context);
    const psbt = createTestPsbt();
    const reqPromise = interceptBroadcastRequest(context, route =>
      route.fulfill({
        body: BROADCAST_TXID,
      })
    );
    const [result] = await Promise.all([
      initiatePsbtSigning(page)({
        network: LOOPBACK_TESTNET,
        hex: bytesToHex(psbt.toPSBT()),
        broadcast: true,
      }),
      clickActionButton(context)('Confirm very high fee', ratesRead),
    ]);

    const txid = txidOf(await reqPromise, psbt);

    delete result.id;

    psbt.sign(addressKeychain.privateKey!);

    test.expect(result).toEqual(createExpectedResult(bytesToHex(psbt.toPSBT()), txid));
  });

  test('that only requested inputs are signed', async ({ page, context }) => {
    // HACK -- Cat21: a fee as high as this one is compared with the present rates.
    const ratesRead = await answerTestnetFeeRates(context);
    const psbt = createTestPsbt();
    const [result] = await Promise.all([
      initiatePsbtSigning(page)({
        network: LOOPBACK_TESTNET,
        hex: bytesToHex(psbt.toPSBT()),
        signAtIndex: 0,
        broadcast: false,
      }),
      clickActionButton(context)('Confirm very high fee', ratesRead),
    ]);

    delete result.id;

    psbt.signIdx(addressKeychain.privateKey!, 0);

    test.expect(result).toEqual(createExpectedResult(bytesToHex(psbt.toPSBT())));
  });

  test('that the request can be signed and broadcast', async ({ page, context }) => {
    // HACK -- Cat21: a fee as high as this one is compared with the present rates.
    const ratesRead = await answerTestnetFeeRates(context);
    const psbt = createTestPsbt();
    const requestPromise = interceptBroadcastRequest(context, route =>
      route.fulfill({
        body: BROADCAST_TXID,
      })
    );

    const [result] = await Promise.all([
      initiatePsbtSigning(page)({
        network: LOOPBACK_TESTNET,
        hex: bytesToHex(psbt.toPSBT()),
        broadcast: true,
      }),
      clickActionButton(context)('Confirm very high fee', ratesRead),
    ]);

    const txid = txidOf(await requestPromise, psbt);

    delete result.id;

    psbt.signIdx(addressKeychain.privateKey!, 0);

    test
      .expect(result)
      .toEqual(
        createExpectedResult(
          '70736274ff01007b02000000028a457809337ca26120182e5af8b97444af6b89ed4ab375ea1ac7116e53849f5b0100000000ffffffffe850fd5f720bff5ef393a3f8a9be6dbd3a22892fb453ad753692e4a8cb8b968d0100000000ffffffff01e803000000000000160014a8113965cee4d5ffa2d9996a204866a58200131d000000000001011fc512000000000000160014c0cebcd6c3d3ca8c75dc5ec62ebe55330ef910e222020330d54fd0dd420a6e5f8d3624f5f3482cae350f79d5f0753bf5beef9c2d91af3c483045022100d1f029ef3afeeca1cc7d58f5d3ae91bf7f13d4747e41271fcca2feb8b80a3ff10220656856c22a937aebe8a4e30acc0ff87639196636eb40f785b18fa133b0cbf61c010001011f7feff10000000000160014c0cebcd6c3d3ca8c75dc5ec62ebe55330ef910e222020330d54fd0dd420a6e5f8d3624f5f3482cae350f79d5f0753bf5beef9c2d91af3c48304502210097908ba21a97c7efcdf4b61e01a89a3c572b5fd0d5a72f0180b29c3e6c06d09c0220158c1803c9b4301770548395a8d5ca7816bf3729b6bd1ed720f3ca1b1d54eaee010000',
          txid
        )
      );

    psbt.sign(addressKeychain.privateKey!);

    test.expect(result).toEqual(createExpectedResult(bytesToHex(psbt.toPSBT()), txid));

    const request = await requestPromise;
    const requestBody = request.postDataBuffer();
    test.expect(requestBody).toBeDefined();
  });

  test('that the request to sign can be canceled', async ({ page, context }) => {
    // HACK -- Cat21: a fee as high as this one is compared with the present rates.
    const ratesRead = await answerTestnetFeeRates(context);
    const psbt = createTestPsbt();
    const [result] = await Promise.all([
      initiatePsbtSigning(page)({
        network: LOOPBACK_TESTNET,
        hex: bytesToHex(psbt.toPSBT()),
        broadcast: false,
      }),
      clickActionButton(context)('Cancel', ratesRead),
    ]);

    delete result.id;

    test.expect(result).toEqual(createExpectedError(4001, 'User rejected signing PSBT request'));
  });

  test('that a failed request occurs if an invalid index is provided', async ({
    page,
    context,
  }) => {
    const psbt = createTestPsbt();

    const [result] = await Promise.all([
      initiatePsbtSigning(page)({
        network: LOOPBACK_TESTNET,
        hex: bytesToHex(psbt.toPSBT()),
        signAtIndex: 4,
        broadcast: false,
      }),
      readRefusalAndCancel(context, 'This account has no key for input 5'),
    ]);

    delete result.id;

    // HACK -- Cat21: the wallet refused, not the person. Upstream:
    // test.expect(result).toEqual(createExpectedError(4001, 'User rejected signing PSBT request'));
    test
      .expect(result)
      .toEqual(
        createExpectedError(
          RpcErrorCode.INVALID_REQUEST,
          'The wallet returned no signature for this request.'
        )
      );
  });

  test('that failed broadcasts return an error to the app', async ({ page, context }) => {
    // HACK -- Cat21: a fee as high as this one is compared with the present rates.
    const ratesRead = await answerTestnetFeeRates(context);
    const psbt = createTestPsbt();
    const requestPromise = interceptBroadcastRequest(context, route =>
      route.fulfill(refusedByNode)
    );

    const [result] = await Promise.all([
      initiatePsbtSigning(page)({
        network: LOOPBACK_TESTNET,
        hex: bytesToHex(psbt.toPSBT()),
        broadcast: true,
      }),
      clickActionButton(context)('Confirm very high fee', ratesRead),
    ]);

    await requestPromise;

    delete result.id;

    /* HACK -- Cat21: the wallet was to send, so the app gets no signature. Upstream:
    psbt.sign(addressKeychain.privateKey!);

    test.expect(result).toEqual(
      createExpectedError(4002, 'Failed to broadcast transaction', {
        hex: bytesToHex(psbt.toPSBT()),
      })
    );
    */
    test.expect(result).toEqual(createExpectedError(4002, 'Failed to broadcast transaction'));
  });

  // HACK -- Cat21: the server's answer does not say whether the network has it.
  test('that an unknown outcome is told as unknown', async ({ page, context }) => {
    // A fee as high as this one is compared with the present rates.
    const ratesRead = await answerTestnetFeeRates(context);
    // The wallet asks the built-in testnet server where the transaction is.
    await context.route(
      url =>
        url.pathname === '/testnet/api/txs/outspends' &&
        url.searchParams.get('txids') === unknownTestnetTxids.join(','),
      route => route.fulfill({ contentType: 'application/json', body: '[[],[],[]]' })
    );
    const psbt = createTestPsbt();
    const requestPromise = interceptBroadcastRequest(context, route =>
      route.fulfill({ status: 502, body: 'an error, it failed' })
    );
    const popupOpened = context.waitForEvent('page');
    const answer = initiatePsbtSigning(page)({
      network: LOOPBACK_TESTNET,
      hex: bytesToHex(psbt.toPSBT()),
      broadcast: true,
    });
    const popup = await popupOpened;
    await popup.setViewportSize({ width: 390, height: 600 });
    await ratesRead();
    await tickEveryAsset(popup);
    await confirmVeryHighFee(popup);

    const request = await requestPromise;
    const result = await answer;
    test.expect(result).toEqual({
      ...createExpectedError(-32603, 'It is not known whether the transaction was sent.', {
        txid: txidOf(request, psbt),
      }),
      id: test.expect.any(String),
    });
    await test
      .expect(popup.getByText('The transaction may have been sent'))
      .toBeInViewport({ ratio: 1 });
    await test
      .expect(
        popup.getByText(
          'Check your activity before you try again. If you send again now, you could pay twice.'
        )
      )
      .toBeInViewport({ ratio: 1 });
    await test.expect(popup.getByText('Close window')).toBeInViewport({ ratio: 1 });
    await takeUxPicture(popup, 'outcome-unknown-sign-psbt-390');
  });

  test.describe('Taproot inputs', () => {
    const taprootKeychain = createTaprootKeychainFromTestMnemonic();
    if (!taprootKeychain.publicKey) throw new Error('No taproot publicKey');

    const schnorrPubKey = ecdsaPublicKeyToSchnorr(taprootKeychain.publicKey);
    const taprootPayment = btc.p2tr(schnorrPubKey, undefined, bitcoinTestnet);

    function createTaprootTestPsbt() {
      const psbt = new btc.Transaction();
      psbt.addInput(
        coinOf({
          txid: '3f6c95b9895cd22943c8f8bcac899c10997b99651f0a7d9bd8c0c6f3536cbbc7',
          index: 2,
          witnessUtxo: {
            amount: 5000n,
            script: taprootPayment.script,
          },
          tapInternalKey: taprootPayment.tapInternalKey,
        })
      );

      psbt.addInput(
        coinOf({
          txid: 'b7a3e8d14f2c6a0953e1d4b8c7f5a2e9d6b3c0f1a4e7d2c5b8f1a4d7c0e3f6a9',
          index: 3,
          witnessUtxo: {
            amount: 10000n,
            script: taprootPayment.script,
          },
          tapInternalKey: taprootPayment.tapInternalKey,
        })
      );

      psbt.addOutputAddress('tb1q4qgnjewwun2llgken94zqjrx5kpqqycaz5522d', 1000n, bitcoinTestnet);
      return psbt;
    }

    function createTaprootTestPsbtWithoutTapInternalKey() {
      const psbt = new btc.Transaction();
      psbt.addInput(
        coinOf({
          txid: '3f6c95b9895cd22943c8f8bcac899c10997b99651f0a7d9bd8c0c6f3536cbbc7',
          index: 2,
          witnessUtxo: {
            amount: 5000n,
            script: taprootPayment.script,
          },
        })
      );

      psbt.addInput(
        coinOf({
          txid: 'b7a3e8d14f2c6a0953e1d4b8c7f5a2e9d6b3c0f1a4e7d2c5b8f1a4d7c0e3f6a9',
          index: 3,
          witnessUtxo: {
            amount: 10000n,
            script: taprootPayment.script,
          },
        })
      );

      psbt.addOutputAddress('tb1q4qgnjewwun2llgken94zqjrx5kpqqycaz5522d', 1000n, bitcoinTestnet);
      return psbt;
    }

    test('that all taproot inputs are signed and broadcast', async ({ page, context }) => {
      const psbt = createTaprootTestPsbt();
      const reqPromise = interceptBroadcastRequest(context, route =>
        route.fulfill({
          body: BROADCAST_TXID,
        })
      );
      const [result] = await Promise.all([
        initiatePsbtSigning(page)({
          network: LOOPBACK_TESTNET,
          hex: bytesToHex(psbt.toPSBT()),
          broadcast: true,
        }),
        clickActionButton(context)('Confirm'),
      ]);

      const txid = txidOf(await reqPromise, psbt);

      delete result.id;

      test.expect(result.jsonrpc).toEqual('2.0');
      test.expect(result.result).toBeDefined();
      test.expect(result.result.txid).toEqual(txid);

      const signedTx = btc.Transaction.fromPSBT(hexToBytes(result.result.hex));
      test.expect(signedTx.getInput(0).tapKeySig).toBeDefined();
      test.expect(signedTx.getInput(1).tapKeySig).toBeDefined();
    });

    test('that only requested taproot input is signed', async ({ page, context }) => {
      const psbt = createTaprootTestPsbt();
      const [result] = await Promise.all([
        initiatePsbtSigning(page)({
          network: LOOPBACK_TESTNET,
          hex: bytesToHex(psbt.toPSBT()),
          signAtIndex: 0,
          broadcast: false,
        }),
        clickActionButton(context)('Confirm'),
      ]);

      delete result.id;

      test.expect(result.jsonrpc).toEqual('2.0');
      test.expect(result.result).toBeDefined();

      const signedTx = btc.Transaction.fromPSBT(hexToBytes(result.result.hex));
      test.expect(signedTx.getInput(0).tapKeySig).toBeDefined();
      test.expect(signedTx.getInput(1).tapKeySig).toBeUndefined();
    });

    test('that taproot PSBT without tapInternalKey signs successfully via auto-injection', async ({
      page,
      context,
    }) => {
      const psbt = createTaprootTestPsbtWithoutTapInternalKey();
      const reqPromise = interceptBroadcastRequest(context, route =>
        route.fulfill({
          body: BROADCAST_TXID,
        })
      );
      const [result] = await Promise.all([
        initiatePsbtSigning(page)({
          network: LOOPBACK_TESTNET,
          hex: bytesToHex(psbt.toPSBT()),
          broadcast: true,
        }),
        clickActionButton(context)('Confirm'),
      ]);

      const txid = txidOf(await reqPromise, psbt);

      delete result.id;

      test.expect(result.result).toBeDefined();
      test.expect(result.result.hex).toBeTruthy();
      test.expect(result.result.txid).toEqual(txid);
    });

    test('that taproot signing request can be canceled', async ({ page, context }) => {
      const psbt = createTaprootTestPsbt();
      const [result] = await Promise.all([
        initiatePsbtSigning(page)({
          network: LOOPBACK_TESTNET,
          hex: bytesToHex(psbt.toPSBT()),
          broadcast: false,
        }),
        clickActionButton(context)('Cancel'),
      ]);

      delete result.id;

      test.expect(result).toEqual(createExpectedError(4001, 'User rejected signing PSBT request'));
    });
  });

  test.describe('Mixed inputs (p2wpkh + p2tr)', () => {
    const taprootKeychain = createTaprootKeychainFromTestMnemonic();
    if (!taprootKeychain.publicKey) throw new Error('No taproot publicKey');

    const schnorrPubKey = ecdsaPublicKeyToSchnorr(taprootKeychain.publicKey);
    const taprootPayment = btc.p2tr(schnorrPubKey, undefined, bitcoinTestnet);

    function createMixedTestPsbt() {
      const psbt = new btc.Transaction();
      psbt.addInput(
        coinOf({
          txid: '2965dc62a012028b529c902da59606d65d35353c966aeaf9287f534547609f5f',
          index: 1,
          witnessUtxo: {
            amount: 4805n,
            script: btc.p2wpkh(addressKeychain.publicKey!, bitcoinTestnet).script,
          },
        })
      );

      psbt.addInput(
        coinOf({
          txid: '3f6c95b9895cd22943c8f8bcac899c10997b99651f0a7d9bd8c0c6f3536cbbc7',
          index: 2,
          witnessUtxo: {
            amount: 10000n,
            script: taprootPayment.script,
          },
          tapInternalKey: taprootPayment.tapInternalKey,
        })
      );

      psbt.addOutputAddress('tb1q4qgnjewwun2llgken94zqjrx5kpqqycaz5522d', 1000n, bitcoinTestnet);
      return psbt;
    }

    test('that all mixed inputs are signed and broadcast', async ({ page, context }) => {
      const psbt = createMixedTestPsbt();
      const reqPromise = interceptBroadcastRequest(context, route =>
        route.fulfill({
          body: BROADCAST_TXID,
        })
      );
      const [result] = await Promise.all([
        initiatePsbtSigning(page)({
          network: LOOPBACK_TESTNET,
          hex: bytesToHex(psbt.toPSBT()),
          broadcast: true,
        }),
        clickActionButton(context)('Confirm'),
      ]);

      const txid = txidOf(await reqPromise, psbt);

      delete result.id;

      test.expect(result.jsonrpc).toEqual('2.0');
      test.expect(result.result).toBeDefined();
      test.expect(result.result.txid).toEqual(txid);

      const signedTx = btc.Transaction.fromPSBT(hexToBytes(result.result.hex));
      test.expect(signedTx.getInput(0).partialSig).toBeDefined();
      test.expect(signedTx.getInput(1).tapKeySig).toBeDefined();
    });

    test('that only taproot input is signed in mixed PSBT', async ({ page, context }) => {
      const psbt = createMixedTestPsbt();
      const [result] = await Promise.all([
        initiatePsbtSigning(page)({
          network: LOOPBACK_TESTNET,
          hex: bytesToHex(psbt.toPSBT()),
          signAtIndex: 1,
          broadcast: false,
        }),
        clickActionButton(context)('Confirm'),
      ]);

      delete result.id;

      test.expect(result.jsonrpc).toEqual('2.0');
      test.expect(result.result).toBeDefined();

      const signedTx = btc.Transaction.fromPSBT(hexToBytes(result.result.hex));
      test.expect(signedTx.getInput(0).partialSig).toBeUndefined();
      test.expect(signedTx.getInput(1).tapKeySig).toBeDefined();
    });
  });

  test.describe('Descriptor (wsh miniscript) inputs', () => {
    const seed = mnemonicToSeedSync(TEST_ACCOUNT_SECRET_KEY);
    // HACK -- Cat21: coin type 0, see above. Upstream: m/84'/1'/0'
    const nativeSegwitAccountXpub =
      HDKey.fromMasterSeed(seed).derive("m/84'/0'/0'").publicExtendedKey;
    const otherAccountXpub = HDKey.fromMasterSeed(new Uint8Array(32).fill(2)).derive(
      "m/84'/1'/0'"
    ).publicExtendedKey;
    const digest = '00'.repeat(32);

    // pk(A) is the current account's key (which must always sign), combined with
    // a timelock-or-(hashlock + pk(B)) branch — mirrors the user's example policy.
    const descriptor = `wsh(and_v(v:or_i(after(1000),and_v(v:sha256(${digest}),pk(${otherAccountXpub}/0/*))),pk(${nativeSegwitAccountXpub}/0/*)))`;
    const { scriptPubKey } = compileWshDescriptor(descriptor);

    function createDescriptorTestPsbt() {
      const psbt = new btc.Transaction();
      psbt.addInput(
        coinOf({
          txid: '2965dc62a012028b529c902da59606d65d35353c966aeaf9287f534547609f5f',
          index: 0,
          witnessUtxo: { amount: 20000n, script: scriptPubKey },
        })
      );
      psbt.addOutputAddress('tb1q4qgnjewwun2llgken94zqjrx5kpqqycaz5522d', 1000n, bitcoinTestnet);
      return psbt;
    }

    test('that the descriptor input is signed with the account key', async ({ page, context }) => {
      const psbt = createDescriptorTestPsbt();
      const [result] = await Promise.all([
        initiatePsbtSigning(page)({
          network: LOOPBACK_TESTNET,
          hex: bytesToHex(psbt.toPSBT()),
          descriptor,
        }),
        clickActionButton(context)('Confirm'),
      ]);

      delete result.id;

      test.expect(result.jsonrpc).toEqual('2.0');
      test.expect(result.result).toBeDefined();

      const signedTx = btc.Transaction.fromPSBT(hexToBytes(result.result.hex));
      const partialSig = signedTx.getInput(0).partialSig;
      test.expect(partialSig).toBeDefined();
      test.expect(bytesToHex(partialSig![0][0])).toEqual(bytesToHex(addressKeychain.publicKey!));
    });

    test('that a raw-pubkey (0/0) descriptor input is signed with the account key', async ({
      page,
      context,
    }) => {
      const rawPubkeyDescriptor = `wsh(and_v(v:after(5),pk(${bytesToHex(addressKeychain.publicKey!)})))`;
      const { scriptPubKey: rawScriptPubKey } = compileWshDescriptor(rawPubkeyDescriptor);

      const psbt = new btc.Transaction();
      psbt.addInput(
        coinOf({
          txid: '2965dc62a012028b529c902da59606d65d35353c966aeaf9287f534547609f5f',
          index: 0,
          witnessUtxo: { amount: 20000n, script: rawScriptPubKey },
        })
      );
      psbt.addOutputAddress('tb1q4qgnjewwun2llgken94zqjrx5kpqqycaz5522d', 1000n, bitcoinTestnet);

      const [result] = await Promise.all([
        initiatePsbtSigning(page)({
          network: LOOPBACK_TESTNET,
          hex: bytesToHex(psbt.toPSBT()),
          descriptor: rawPubkeyDescriptor,
        }),
        clickActionButton(context)('Confirm'),
      ]);

      delete result.id;

      test.expect(result.result).toBeDefined();
      const signedTx = btc.Transaction.fromPSBT(hexToBytes(result.result.hex));
      const partialSig = signedTx.getInput(0).partialSig;
      test.expect(partialSig).toBeDefined();
      test.expect(bytesToHex(partialSig![0][0])).toEqual(bytesToHex(addressKeychain.publicKey!));
    });

    const singleKeyDescriptor = `wsh(pk(${nativeSegwitAccountXpub}/0/*))`;
    const { scriptPubKey: singleKeyScriptPubKey } = compileWshDescriptor(singleKeyDescriptor);

    function createSingleKeyDescriptorPsbt() {
      const psbt = new btc.Transaction();
      psbt.addInput(
        coinOf({
          txid: '2965dc62a012028b529c902da59606d65d35353c966aeaf9287f534547609f5f',
          index: 0,
          witnessUtxo: { amount: 20000n, script: singleKeyScriptPubKey },
        })
      );
      psbt.addOutputAddress('tb1q4qgnjewwun2llgken94zqjrx5kpqqycaz5522d', 1000n, bitcoinTestnet);
      return psbt;
    }

    test('that a fully satisfiable descriptor psbt is finalized and broadcast', async ({
      page,
      context,
    }) => {
      const psbt = createSingleKeyDescriptorPsbt();
      const requestPromise = interceptBroadcastRequest(context, route =>
        route.fulfill({ body: BROADCAST_TXID })
      );

      const [result] = await Promise.all([
        initiatePsbtSigning(page)({
          network: LOOPBACK_TESTNET,
          hex: bytesToHex(psbt.toPSBT()),
          descriptor: singleKeyDescriptor,
          broadcast: true,
        }),
        clickActionButton(context)('Confirm'),
      ]);

      const request = await requestPromise;

      delete result.id;

      test.expect(result.jsonrpc).toEqual('2.0');
      test.expect(result.result).toBeDefined();
      test.expect(result.result.txid).toEqual(txidOf(request, psbt));

      const signedTx = btc.Transaction.fromPSBT(hexToBytes(result.result.hex));
      const partialSig = signedTx.getInput(0).partialSig;
      test.expect(partialSig).toBeDefined();
      test.expect(bytesToHex(partialSig![0][0])).toEqual(bytesToHex(addressKeychain.publicKey!));

      const broadcastBody = request.postDataBuffer();
      test.expect(broadcastBody).toBeDefined();
      const broadcastTx = btc.Transaction.fromRaw(hexToBytes(broadcastBody!.toString()), {
        allowUnknownInputs: true,
      });
      test.expect(broadcastTx.getInput(0).finalScriptWitness?.length).toBeGreaterThan(0);
    });

    test('that an unsatisfiable descriptor psbt is returned partially signed without broadcasting', async ({
      page,
      context,
    }) => {
      const psbt = createDescriptorTestPsbt();
      let broadcastAttempted = false;
      const interceptPromise = (async () => {
        // HACK -- Cat21: also what the extension's service worker sends. Upstream:
        // const popup = await context.waitForEvent('page');
        // await popup.route('**/api/tx', route => {
        await context.route('**/api/tx', route => {
          broadcastAttempted = true;
          return route.fulfill({ body: 'not-a-real-txid-response' });
        });
      })();

      const [result] = await Promise.all([
        initiatePsbtSigning(page)({
          network: LOOPBACK_TESTNET,
          hex: bytesToHex(psbt.toPSBT()),
          descriptor,
          broadcast: true,
        }),
        interceptPromise,
        clickActionButton(context)('Confirm'),
      ]);

      delete result.id;

      test.expect(result.jsonrpc).toEqual('2.0');
      test.expect(result.result).toBeDefined();
      test.expect(result.result.txid).toBeUndefined();
      test.expect(broadcastAttempted).toBe(false);

      const signedTx = btc.Transaction.fromPSBT(hexToBytes(result.result.hex));
      const partialSig = signedTx.getInput(0).partialSig;
      test.expect(partialSig).toBeDefined();
      test.expect(bytesToHex(partialSig![0][0])).toEqual(bytesToHex(addressKeychain.publicKey!));
    });

    // HACK -- Cat21: the wallet was to send, so the app gets no signature. Upstream:
    // test('that a failed descriptor broadcast returns the signed psbt in the error', async ({
    test('that a failed descriptor broadcast returns an error without the signed psbt', async ({
      page,
      context,
    }) => {
      const psbt = createSingleKeyDescriptorPsbt();
      const requestPromise = interceptBroadcastRequest(context, route =>
        route.fulfill(refusedByNode)
      );

      const [result] = await Promise.all([
        initiatePsbtSigning(page)({
          network: LOOPBACK_TESTNET,
          hex: bytesToHex(psbt.toPSBT()),
          descriptor: singleKeyDescriptor,
          broadcast: true,
        }),
        clickActionButton(context)('Confirm'),
      ]);

      await requestPromise;

      delete result.id;

      test.expect(result.error).toBeDefined();
      test.expect(result.error.code).toEqual(4002);
      test.expect(result.error.message).toEqual('Failed to broadcast transaction');

      /* HACK -- Cat21: the wallet was to send, so the app gets no signature. Upstream:
      const signedTx = btc.Transaction.fromPSBT(hexToBytes(result.error.data.hex));
      const partialSig = signedTx.getInput(0).partialSig;
      test.expect(partialSig).toBeDefined();
      test.expect(bytesToHex(partialSig![0][0])).toEqual(bytesToHex(addressKeychain.publicKey!));
      */
      test.expect(result).toEqual(createExpectedError(4002, 'Failed to broadcast transaction'));
    });

    test('that a descriptor without the current account is rejected', async ({ page, context }) => {
      const foreignDescriptor = `wsh(and_v(v:or_i(after(1000),and_v(v:sha256(${digest}),pk(${otherAccountXpub}/0/*))),pk(${otherAccountXpub}/1/*)))`;
      const psbt = createDescriptorTestPsbt();
      const [result] = await Promise.all([
        initiatePsbtSigning(page)({
          network: LOOPBACK_TESTNET,
          hex: bytesToHex(psbt.toPSBT()),
          descriptor: foreignDescriptor,
        }),
        readRefusalAndCancel(context, 'so nothing was signed'),
      ]);

      delete result.id;

      test
        .expect(result)
        .toEqual(
          createExpectedError(
            RpcErrorCode.INVALID_REQUEST,
            'The wallet returned no signature for this request.'
          )
        );
    });

    test('that a non-wsh descriptor is rejected with invalid params', async ({ page }) => {
      const psbt = createDescriptorTestPsbt();
      const result = await initiatePsbtSigning(page)({
        network: LOOPBACK_TESTNET,
        hex: bytesToHex(psbt.toPSBT()),
        descriptor: `wpkh(${nativeSegwitAccountXpub}/0/*)`,
      });

      delete result.id;

      test
        .expect(result)
        .toEqual(
          createExpectedError(RpcErrorCode.INVALID_PARAMS, 'Only wsh() descriptors are supported')
        );
    });
  });
});
