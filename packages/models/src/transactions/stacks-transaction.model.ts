/* HACK -- Cat21: only the pieces of a Stacks transaction that a package reads. */
import type { MempoolTransaction, Transaction } from '@stacks/stacks-blockchain-api-types';

export type StacksTx = MempoolTransaction | Transaction;
