import { type BitcoinTransaction, OwnedUtxo, Utxo, UtxoId } from '@leather.io/models';
import { initBigNumber } from '@leather.io/utils';

/* HACK -- Cat21: the coins come from the network's Esplora API; the mapping
   of an Esplora coin to an owned UTXO is pinned in `utxos.service.spec.ts`. */
import {
  dustSatThreshold,
  fallbackUtxoHeight,
  filterMatchesAnyUtxoId,
  filterOutMatchesAnyUtxoId,
  getKeyOrigin,
  getOutboundUtxos,
  getUtxoIdFromOutpoint,
  getUtxoTotals,
  isDustUtxo,
  isUnconfirmedUtxo,
  selectUniqueUtxoIds,
  sumUtxoValues,
  utxoToId,
} from './utxos.utils';

describe(getUtxoIdFromOutpoint.name, () => {
  it('splits a valid outpoint and produces a corresponding utxo id', () => {
    const txid = 'abcdef12345';
    const vout = '0';
    const outpoint = `${txid}:${vout}`;
    const utxoId = getUtxoIdFromOutpoint(outpoint);
    expect(utxoId?.txid).toEqual(txid);
    expect(utxoId?.vout).toEqual(Number(vout));
  });

  it('returns undefined for invalid outpoints', () => {
    expect(getUtxoIdFromOutpoint('abcdef12345')).toEqual(undefined);
    expect(getUtxoIdFromOutpoint('abcdef:abcdef')).toEqual(undefined);
    expect(getUtxoIdFromOutpoint('')).toEqual(undefined);
    expect(getUtxoIdFromOutpoint(null!)).toEqual(undefined);
    expect(getUtxoIdFromOutpoint(undefined!)).toEqual(undefined);
  });
});

describe('utxo list filtering', () => {
  const utxos = [
    {
      txid: '1234',
      vout: 0,
      value: 100000,
    },
    {
      txid: '2468',
      vout: 1,
      value: 100000,
    },
    {
      txid: '3692',
      vout: 2,
      value: 100000,
    },
    {
      txid: '4826',
      vout: 3,
      value: 100000,
    },
  ] as Utxo[];

  const ids = [
    {
      txid: '1234',
      vout: 4,
    },
    {
      txid: '2468',
      vout: 1,
    },
    {
      txid: '4826',
      vout: 3,
    },
    {
      txid: '5050',
      vout: 5,
    },
  ] as UtxoId[];

  describe(filterMatchesAnyUtxoId.name, () => {
    it('filters for matching utxos against list of utxo ids', () => {
      const filteredUtxos = utxos.filter(filterMatchesAnyUtxoId(ids));
      expect(filteredUtxos).toEqual([
        {
          txid: '2468',
          vout: 1,
          value: 100000,
        },
        {
          txid: '4826',
          vout: 3,
          value: 100000,
        },
      ]);
    });
    it('handles empty id lists', () => {
      const filteredUtxos = utxos.filter(filterMatchesAnyUtxoId([]));
      expect(filteredUtxos).toEqual([]);
    });
  });

  describe(filterOutMatchesAnyUtxoId.name, () => {
    it('filters out matching utxos against list of utxo ids', () => {
      const filteredUtxos = utxos.filter(filterOutMatchesAnyUtxoId(ids));
      expect(filteredUtxos).toEqual([
        {
          txid: '1234',
          vout: 0,
          value: 100000,
        },
        {
          txid: '3692',
          vout: 2,
          value: 100000,
        },
      ]);
    });
    it('handles empty id lists', () => {
      const filteredUtxos = utxos.filter(filterOutMatchesAnyUtxoId([]));
      expect(filteredUtxos.length).toEqual(4);
    });
  });
});

describe(isUnconfirmedUtxo.name, () => {
  const utxos = [
    {
      txid: '1234',
      vout: 0,
      value: 100000,
      height: 1234,
    },
    {
      txid: '2468',
      vout: 1,
      value: 100000,
    },
    {
      txid: '3692',
      vout: 2,
      value: 100000,
      height: 2468,
    },
    {
      txid: '4826',
      vout: 3,
      value: 100000,
    },
  ] as Utxo[];

  it('should filter confirmed tx with a block height value', () => {
    const unconfirmedUtxos = utxos.filter(isUnconfirmedUtxo);
    expect(unconfirmedUtxos).toEqual([
      {
        txid: '2468',
        vout: 1,
        value: 100000,
      },
      {
        txid: '4826',
        vout: 3,
        value: 100000,
      },
    ]);
  });
});

describe(utxoToId.name, () => {
  it('returns the id of a UTXO', () => {
    const txid = 'txid';
    const vout = 2;
    const utxoId = { txid, vout };
    const utxo = {
      ...utxoId,
      value: 50000,
    } as unknown as Utxo;
    expect(utxoToId(utxo)).toEqual(utxoId);
  });
});

describe(isDustUtxo.name, () => {
  it('returns a boolean reflecting whether utxo value is less than dust sat threshold', () => {
    const dustUtxo = {
      value: dustSatThreshold - 1,
    } as unknown as Utxo;
    const nonDustUtxo = {
      value: dustSatThreshold + 1,
    } as unknown as Utxo;
    expect(isDustUtxo(dustUtxo)).toEqual(true);
    expect(isDustUtxo(nonDustUtxo)).toEqual(false);
  });
});

describe(sumUtxoValues.name, () => {
  it('returns summed values of all utxo in list', () => {
    const utxos = [
      {
        value: 10000,
      },
      {
        value: 20000,
      },
      {
        value: 30000,
      },
      {
        value: 40000,
      },
    ] as Utxo[];
    expect(sumUtxoValues(utxos)).toEqual(initBigNumber('100000'));
  });
});

describe(selectUniqueUtxoIds.name, () => {
  const utxos = [
    {
      txid: '1234',
      vout: 0,
      value: 100000,
    },
    {
      txid: '1234',
      vout: 0,
      value: 200000,
    },
    {
      txid: '1234',
      vout: 1,
      value: 100000,
    },
    {
      txid: '5678',
      vout: 0,
      value: 100000,
    },
    {
      txid: '5678',
      vout: 0,
      value: 300000,
    },
  ] as Utxo[];

  it('removes duplicate UTXOs, keeping first occurrence', () => {
    expect(selectUniqueUtxoIds(utxos)).toEqual([
      {
        txid: '1234',
        vout: 0,
        value: 100000,
      },
      {
        txid: '1234',
        vout: 1,
        value: 100000,
      },
      {
        txid: '5678',
        vout: 0,
        value: 100000,
      },
    ]);
  });

  it('removes duplicate UTXO IDs', () => {
    const utxos: UtxoId[] = [
      {
        txid: '1234',
        vout: 0,
      },
      {
        txid: '1234',
        vout: 0,
      },
      {
        txid: '1234',
        vout: 1,
      },
      {
        txid: '5678',
        vout: 0,
      },
      {
        txid: '5678',
        vout: 0,
      },
    ];
    expect(selectUniqueUtxoIds(utxos)).toEqual([
      {
        txid: '1234',
        vout: 0,
      },
      {
        txid: '1234',
        vout: 1,
      },
      {
        txid: '5678',
        vout: 0,
      },
    ]);
  });
});

describe(getOutboundUtxos.name, () => {
  const ORIGINAL_TX_HEIGHT = 100_000;
  const ownedVin = {
    txid: '3',
    n: 0,
    value: '10000',
    address: 'bc1q123',
    owned: true,
    path: 'bc1q123-path',
  };
  const externalVin = {
    txid: '2',
    n: 1,
    value: '20000',
    address: 'bc1q246',
    path: 'bc1q246-path',
  };
  const ownedVout = {
    n: 0,
    value: '30000',
    address: 'bc1q369',
    owned: true,
    path: 'bc1q369-path',
  };
  const txs: BitcoinTransaction[] = [
    {
      txid: '1',
      vin: [ownedVin],
      vout: [],
    },
    {
      txid: '2',
      vin: [externalVin],
      vout: [],
    },
    {
      txid: '3',
      height: ORIGINAL_TX_HEIGHT,
      vin: [],
      vout: [ownedVout],
    },
    {
      txid: '4',
      height: 60000, // confirmed
      vin: [],
      vout: [],
    },
  ];

  it('maps owned vins of unconfirmed, outbound transactions to UTXOs', () => {
    const outboundUtxos = getOutboundUtxos(txs, 'fingerprint');

    expect(outboundUtxos.length).toEqual(1);
    expect(outboundUtxos[0].txid).toEqual(ownedVin.txid);
    expect(outboundUtxos[0].vout).toEqual(ownedVin.n);
    expect(outboundUtxos[0].address).toEqual(ownedVin.address);
    expect(outboundUtxos[0].path).toEqual(ownedVin.path);
    expect(outboundUtxos[0].value).toEqual(Number(ownedVin.value));
    expect(outboundUtxos[0].keyOrigin).toEqual('fingerprint/bc1q123-path');
  });

  it('reads the original tx height if available, otherwise falls back to a default', () => {
    const originalHeightUtxos = getOutboundUtxos(txs, 'fingerprint');
    const defaultHeightUtxos = getOutboundUtxos(txs.slice(0, 1), 'fingerprint');

    expect(originalHeightUtxos[0].height).toEqual(ORIGINAL_TX_HEIGHT);
    expect(defaultHeightUtxos[0].height).toEqual(fallbackUtxoHeight);
  });
});

describe(getKeyOrigin.name, () => {
  it('returns the key origin for a given fingerprint and path', () => {
    const fingerprint = 'deadbeef';
    const path = "m/84'/0'/0'/0/0";
    const keyOrigin = getKeyOrigin(fingerprint, path);
    expect(keyOrigin).toEqual("deadbeef/84'/0'/0'/0/0");
  });
});

describe(getUtxoTotals.name, () => {
  // A cat lives on a 546-sat UTXO, which the dust filter (< dustSatThreshold)
  // does NOT catch: the `protected` routing is the only thing that keeps the
  // BTC send flow off it (WAL HARD RULE #2).
  function owned(txid: string, vout: number, value: number, height?: number): OwnedUtxo {
    return {
      txid,
      vout,
      value,
      height,
      address: 'bc1qtest',
      path: 'm/84/0/0/0/0',
      keyOrigin: 'f/84/0/0/0/0',
    };
  }
  const cat = owned('c'.repeat(64), 0, 546, 840_000);
  const plain = owned('a'.repeat(64), 1, 50_000, 840_000);

  it('a deposit and own change are inbound until their first block, available from then on', () => {
    const deposit = owned('d'.repeat(64), 0, 50_000);
    const change = owned('e'.repeat(64), 1, 40_000);
    // The pending transaction that pays the change spends a coin of the account.
    const ownPending: BitcoinTransaction = {
      txid: change.txid,
      vin: [
        { txid: plain.txid, n: plain.vout, value: '50000', owned: true, address: plain.address },
      ],
      vout: [{ n: 1, value: '40000', owned: true, address: change.address }],
    };
    const noCats = { catBearing: [], unchecked: [] };
    const pending = getUtxoTotals('f', [deposit, change], [ownPending], noCats);
    expect(pending.inbound).toEqual([deposit, change]);
    expect(pending.available).toEqual([]);

    const inBlock = [deposit, change].map(utxo => ({ ...utxo, height: 840_001 }));
    const settled = getUtxoTotals('f', inBlock, [{ ...ownPending, height: 840_001 }], noCats);
    expect(settled.inbound).toEqual([]);
    expect(settled.available).toEqual(inBlock);
  });

  it('routes a confirmed 546-sat cat UTXO into protected and unspendable, never available', () => {
    expect(cat.value).toBeGreaterThanOrEqual(dustSatThreshold);
    const totals = getUtxoTotals('f', [cat, plain], [], {
      catBearing: [{ txid: cat.txid, vout: cat.vout }],
      unchecked: [],
    });
    expect(totals.protected).toEqual([cat]);
    expect(totals.unspendable).toContainEqual(expect.objectContaining({ txid: cat.txid, vout: 0 }));
    expect(totals.available).toEqual([plain]);
  });
});

describe('getUtxoTotals: the unchecked bucket', () => {
  function owned(txid: string, vout: number, value: number, height?: number): OwnedUtxo {
    return {
      txid,
      vout,
      value,
      ...(height === undefined ? {} : { height }),
      address: 'bc1qtest',
      path: 'm/84/0/0/0/0',
      keyOrigin: 'f/84/0/0/0/0',
    };
  }
  const coin = owned('d'.repeat(64), 0, 50_000, 840_000);
  const plain = owned('a'.repeat(64), 1, 30_000, 840_000);
  const cause = 'cat21-ord answered HTTP 503';
  function probeOf(...coins: OwnedUtxo[]) {
    return {
      catBearing: [],
      unchecked: coins.map(c => ({ id: { txid: c.txid, vout: c.vout }, cause })),
    };
  }

  it('an unchecked coin is held back in protected and unspendable, never available', () => {
    const totals = getUtxoTotals('f', [coin, plain], [], probeOf(coin));
    expect(totals.protected).toEqual([coin]);
    expect(totals.unspendable).toEqual([coin]);
    expect(totals.available).toEqual([plain]);
  });

  it('an unchecked coin is listed in unchecked with its cause', () => {
    const totals = getUtxoTotals('f', [coin, plain], [], probeOf(coin));
    expect(totals.unchecked).toEqual([{ utxo: coin, cause }]);
  });

  it('an unchecked dust, outbound or unconfirmed coin is not listed: it would not be available anyway', () => {
    const dust = owned('e'.repeat(64), 0, dustSatThreshold - 1, 840_000);
    const pending = owned('f'.repeat(64), 0, 40_000);
    const spentTxid = 'b'.repeat(64);
    const pendingSpend: BitcoinTransaction = {
      txid: '9'.repeat(64),
      vin: [{ txid: spentTxid, n: 0, value: '20000', address: 'bc1qtest', owned: true, path: 'p' }],
      vout: [],
    };
    const outbound = { txid: spentTxid, vout: 0 };
    const totals = getUtxoTotals('f', [dust, pending, coin], [pendingSpend], {
      catBearing: [],
      unchecked: [dust, pending, outbound, coin].map(c => ({
        id: { txid: c.txid, vout: c.vout },
        cause,
      })),
    });
    expect(totals.unchecked).toEqual([{ utxo: coin, cause }]);
    expect(totals.available).toEqual([]);
  });

  it('protected is part of unspendable', () => {
    const cat = owned('c'.repeat(64), 0, 546, 840_000);
    const totals = getUtxoTotals('f', [cat, coin, plain], [], {
      catBearing: [{ txid: cat.txid, vout: cat.vout }],
      unchecked: [{ id: { txid: coin.txid, vout: coin.vout }, cause }],
    });
    expect(totals.protected).toEqual([cat, coin]);
    for (const held of totals.protected) expect(totals.unspendable).toContainEqual(held);
  });
});
