/* HACK -- Cat21: only the lookup of a recipient's bitcoin address is here. */
import { z } from 'zod';

export const bnsV2ZoneFileDataSchema = z.object({
  owner: z.string(),
  general: z.string(),
  twitter: z.string(),
  url: z.string(),
  nostr: z.string(),
  lightning: z.string(),
  btc: z.string(),
  subdomains: z.array(z.string()),
});

export type BnsV2ZoneFileData = z.infer<typeof bnsV2ZoneFileDataSchema>;

export const bnsV2ZoneFileResponseSchema = z.object({
  zonefile: bnsV2ZoneFileDataSchema,
});

export type BnsV2ZoneFileDataResponse = z.infer<typeof bnsV2ZoneFileResponseSchema>;
