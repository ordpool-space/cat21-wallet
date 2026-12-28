import {
  ContractCallPayload as ConnectContractCallPayload,
  ContractDeployPayload as ConnectContractDeployPayload,
  STXTransferPayload as ConnectSTXTransferPayload,
} from '@stacks/connect-jwt';
import type { StacksNetwork } from '@stacks/network';
import {
  type PostCondition,
  type PostConditionMode,
  type PostConditionWire,
} from '@stacks/transactions';

import type { ReplaceTypes } from '@leather.io/models';
import type { TransactionTypes } from '@leather.io/stacks';

// This file exists to support legacy requests and type inconsistencies from @stacks/connect

export type ContractCallPayload = ReplaceTypes<
  ConnectContractCallPayload,
  {
    txType: TransactionTypes.ContractCall;
    network: StacksNetwork;
    postConditions?: PostCondition[] | PostConditionWire[];
    postConditionMode?: PostConditionMode;
  }
>;
export type ContractDeployPayload = ReplaceTypes<
  ConnectContractDeployPayload,
  {
    txType: TransactionTypes.ContractDeploy;
    network: StacksNetwork;
    postConditions?: PostCondition[] | PostConditionWire[];
    postConditionMode?: PostConditionMode;
  }
>;
export type STXTransferPayload = ReplaceTypes<
  ConnectSTXTransferPayload,
  {
    txType: TransactionTypes.StxTokenTransfer;
    network: StacksNetwork;
    postConditions?: PostCondition[] | PostConditionWire[];
    postConditionMode?: PostConditionMode;
  }
>;
