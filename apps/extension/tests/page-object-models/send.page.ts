import { Locator, Page, expect } from '@playwright/test';
// HACK -- Cat21: the button of the review waits for the end of the page.
import { seeToEnd } from '@tests/fixtures/see-to-end';
import { CoreAssetSelectors } from '@tests/selectors/mocked-tokens.selectors';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { createTestSelector } from '@tests/utils';

import { RouteUrls } from '@shared/route-urls';

export class SendPage {
  readonly page: Page;
  readonly amountInput: Locator;
  readonly amountInputErrorLabel: Locator;
  readonly confirmationDetails: Locator;
  readonly confirmationDetailsRecipient: Locator;
  readonly previewSendTxButton: Locator;
  readonly recipientSelectRecipientTypeDropdown: Locator;
  readonly recipientSelectFieldAddress: Locator;
  readonly recipientSelectFieldBnsName: Locator;
  readonly recipientInput: Locator;
  readonly recipientBnsAddressLabel: Locator;
  readonly sendMaxButton: Locator;
  readonly feesListItem: Locator;
  readonly infoCardButton: Locator;
  readonly broadcastErrorTitle: Locator;

  constructor(page: Page) {
    this.page = page;
    this.amountInput = this.page.getByTestId(SendCryptoAssetSelectors.AmountFieldInput);
    this.amountInputErrorLabel = this.page.getByTestId(
      SendCryptoAssetSelectors.AmountFieldInputErrorLabel
    );
    this.confirmationDetails = this.page.getByTestId(SendCryptoAssetSelectors.ConfirmationDetails);
    this.confirmationDetailsRecipient = this.page.getByTestId(
      SendCryptoAssetSelectors.ConfirmationDetailsRecipient
    );
    this.previewSendTxButton = page.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn);
    this.page.getByTestId(SendCryptoAssetSelectors.RecipientSelectFieldAddress);
    this.recipientSelectRecipientTypeDropdown = this.page.getByTestId(
      SendCryptoAssetSelectors.RecipientSelectRecipientTypeDropdown
    );
    this.recipientSelectFieldAddress = this.page.getByTestId(
      SendCryptoAssetSelectors.RecipientSelectFieldAddress
    );
    this.recipientSelectFieldBnsName = this.page.getByTestId(
      SendCryptoAssetSelectors.RecipientSelectFieldBnsName
    );
    this.recipientInput = this.page.getByTestId(SendCryptoAssetSelectors.RecipientFieldInput);
    this.recipientBnsAddressLabel = this.page.getByTestId(
      SendCryptoAssetSelectors.RecipientBnsAddressLabel
    );

    this.sendMaxButton = page.getByTestId(SendCryptoAssetSelectors.SendMaxBtn);
    this.feesListItem = page.getByTestId(SharedComponentsSelectors.FeesListItem);
    this.infoCardButton = page.getByTestId(SharedComponentsSelectors.InfoCardButton);
    this.broadcastErrorTitle = page.getByTestId(SharedComponentsSelectors.BroadcastErrorTitle);
  }

  async selectBtcAndGoToSendForm() {
    await this.page.waitForURL('**' + RouteUrls.SendCryptoAsset);
    await expect(
      this.page.getByTestId(SendCryptoAssetSelectors.ChooseAssetToSendPage)
    ).toBeVisible();
    await this.page.getByTestId(CoreAssetSelectors.BtcAsset).click();
    await this.page.waitForURL('**' + `${RouteUrls.SendCryptoAsset}/btc`);

    await this.page.getByTestId(SendCryptoAssetSelectors.SendForm).waitFor();
  }

  async selectStxAndGoToSendForm() {
    await this.page.waitForURL('**' + RouteUrls.SendCryptoAsset);
    await expect(
      this.page.getByTestId(SendCryptoAssetSelectors.ChooseAssetToSendPage)
    ).toBeVisible();
    await this.page.getByTestId(CoreAssetSelectors.StxAsset).click();
    await this.page.waitForURL('**' + `${RouteUrls.SendCryptoAsset}/stx`);
    await this.page.getByTestId(SendCryptoAssetSelectors.SendForm).waitFor();
  }

  async waitForSendPageReady() {
    await this.page.waitForSelector(createTestSelector(SendCryptoAssetSelectors.SendPageReady), {
      state: 'attached',
    });
  }

  async goBack() {
    await this.page.getByTestId(SharedComponentsSelectors.HeaderBackBtn).click({ force: true });
  }

  // HACK -- Cat21: see `clickInfoCardButton`.
  seeToEndOfReview() {
    return seeToEnd(this.page, SendCryptoAssetSelectors.ConfirmationDetailsEnd);
  }

  async clickInfoCardButton() {
    // HACK -- Cat21: the button waits until the whole review was seen.
    await this.seeToEndOfReview();
    await this.infoCardButton.click();
  }
}
