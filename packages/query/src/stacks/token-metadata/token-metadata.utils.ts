/* HACK -- Cat21: the metadata here is that of non-fungible tokens alone. */
import type {
  NftMetadataResponse,
  NotFoundErrorResponse,
} from '@hirosystems/token-metadata-api-client';

export type NftAssetResponse = NftMetadataResponse | NotFoundErrorResponse;

function isAssetMetadataNotFoundResponse(resp: NftAssetResponse): resp is NotFoundErrorResponse {
  return 'error' in resp;
}

export function isNftAsset(resp: NftAssetResponse | null | undefined): resp is NftMetadataResponse {
  return !!resp && !isAssetMetadataNotFoundResponse(resp);
}
