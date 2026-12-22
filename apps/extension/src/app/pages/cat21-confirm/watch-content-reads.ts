import { contentReadEndedByLimit } from '@app/features/plain-send-coins/content-read-signal';
import type { Cat21RpcDeps } from '@background/cat21/cat21-rpc.service';

/** `deps`, telling `onRead` each coin whose content is read through them. */
export function watchContentReads(
  deps: Cat21RpcDeps,
  onRead: (outpoint: string) => void
): Cat21RpcDeps {
  return {
    ...deps,
    classifyOutpoint: outpoint => {
      onRead(outpoint);
      return deps.classifyOutpoint(outpoint);
    },
    catUtxoContent: {
      inspectCatUtxo: outpoint => {
        onRead(outpoint);
        return deps.catUtxoContent.inspectCatUtxo(outpoint);
      },
    },
  };
}

/** Whether the time limit ended the read of one of these coins. */
export function anyReadEndedByLimit(outpoints: Iterable<string>): boolean {
  return [...outpoints].some(contentReadEndedByLimit);
}
