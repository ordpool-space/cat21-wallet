import { Page } from '@playwright/test';
import { setupMockApis } from '@tests/mocks/mock-apis';

export class GlobalPage {
  readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  async gotoNakedRoot(extensionId: string) {
    await this.page.goto(`chrome-extension://${extensionId}/index.html`);
  }

  async setupAndUseApiCalls(extensionId: string) {
    // HACK -- Cat21: the route setup is its own method so a spec can run it
    // without the extension (live-net-guard-precedence.spec.ts).
    // await this.page.route(/.*/, route => route.continue());
    // await setupMockApis(this.page);
    await this.routeApiCalls();
    await this.page.waitForTimeout(1500);
    await this.gotoNakedRoot(extensionId);
  }

  /* HACK -- Cat21: the mocked APIs answer what they cover, and every other
     request falls back to the context routes, where the live-network guard
     (tests/fixtures/live-net-stubs.ts) answers it from a fixture or aborts it.
     A page route takes precedence over a context route, so a page route that
     continued a request would send it to the network past the guard. */
  async routeApiCalls() {
    await this.page.route(/.*/, route => route.fallback());
    await setupMockApis(this.page);
  }

  async setupAndUseMockedApiCalls(extensionId: string) {
    await this.page.route(/.*/, route => route.abort());
    await setupMockApis(this.page);
    await this.gotoNakedRoot(extensionId);
  }
}
