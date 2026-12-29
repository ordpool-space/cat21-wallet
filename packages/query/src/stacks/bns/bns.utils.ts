/* HACK -- Cat21: only the lookup of a recipient's bitcoin address is here. */
import { BnsV2Client } from './bns-v2-client';

export async function fetchBtcNameOwner(
  client: BnsV2Client,
  bnsName: string
): Promise<string | null> {
  try {
    const zoneFileData = await client.getZoneFileData(bnsName);
    return zoneFileData.btc ?? null;
  } catch {
    // Name not found or invalid zonefile
    return null;
  }
}
