import { screen } from '@testing-library/react';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';

/** The rows of an info card whose value is a text, each as its label and its value. */
export function rowsOfInfoCard() {
  return screen
    .queryAllByTestId(SharedComponentsSelectors.InfoCardRowValue)
    .map(value => [value.previousElementSibling?.textContent, value.textContent]);
}
