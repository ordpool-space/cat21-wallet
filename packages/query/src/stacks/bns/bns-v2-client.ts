/* HACK -- Cat21: only the lookup of a recipient's bitcoin address is here. */
import axios from 'axios';

import { BNS_V2_API_BASE_URL } from '@leather.io/models';

import { BnsV2ZoneFileDataResponse, bnsV2ZoneFileDataSchema } from './bns.schemas';

export type BnsV2Client = ReturnType<typeof bnsV2Client>;

/**
 * @see https://bnsv2.com/docs
 */
export function bnsV2Client(basePath = BNS_V2_API_BASE_URL) {
  return {
    async getZoneFileData(bnsName: string, signal?: AbortSignal) {
      const resp = await axios.get<BnsV2ZoneFileDataResponse>(
        `${basePath}/resolve-name/${bnsName}`,
        { signal }
      );
      return bnsV2ZoneFileDataSchema.parse(resp.data.zonefile);
    },
  };
}
