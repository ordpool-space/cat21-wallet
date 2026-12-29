/* HACK -- Cat21: only the lookup of a recipient is answered. */
import type { Page } from '@playwright/test';

import { bnsV2ZoneFileResponseSchema } from '@leather.io/query';

function createSuccessfulBnsV2ZoneFileLookupMockResponse(owner: string, btcAddress: string) {
  return bnsV2ZoneFileResponseSchema.parse({
    zonefile: {
      owner,
      btc: btcAddress,
      general: '',
      twitter: '',
      url: '',
      nostr: '',
      lightning: '',
      subdomains: [],
    },
  });
}

export function mockBnsV2ZoneFileLookup(page: Page) {
  return ({ name, owner, btcAddress }: { name: string; owner: string; btcAddress: string }) =>
    page.route(`**/api.bnsv2.com/resolve-name/${name}`, route =>
      route.fulfill({ json: createSuccessfulBnsV2ZoneFileLookupMockResponse(owner, btcAddress) })
    );
}

export function mockBnsV2NameLookup(page: Page) {
  return function ({ name, fullName, owner }: { name: string; fullName: string; owner: string }) {
    return page.route(`**/api.bnsv2.com/names/${fullName}`, route =>
      route.fulfill({
        json: {
          current_burn_block: 900937,
          status: 'active',
          data: {
            name_string: name,
            namespace_string: 'btc',
            full_name: fullName,
            owner,
            registered_at: '17467',
            renewal_height: '1125982',
            stx_burn: '0',
            revoked: false,
            imported_at: 'none',
            preordered_by: 'none',
            is_valid: true,
          },
        },
      })
    );
  };
}
