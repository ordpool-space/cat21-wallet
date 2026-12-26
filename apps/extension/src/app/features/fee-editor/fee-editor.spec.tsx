// @vitest-environment jsdom
import { type ReactNode, useState } from 'react';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMoney } from '@leather.io/utils';

import { feeRatesUnknown } from '@app/components/bitcoin-custom-fee/custom-fee-rate';

import { FeeEditor } from './fee-editor';
import { type Fee, feeEditorContext } from './fee-editor.context';

/* The bounds of a typed rate in the fee editor. The coins cover rates up to
   200 sats/vB; `getCustomFee` stands in for the pricing. */

vi.mock('./components/default-fees-list', () => ({ DefaultFeesList: () => null }));
vi.mock('@leather.io/ui', async importOriginal => {
  const ui = await importOriginal<object>();
  function Plain({ children }: { children?: ReactNode }) {
    return <div>{children}</div>;
  }
  function Actions({ actions }: { actions: ReactNode }) {
    return <div>{actions}</div>;
  }
  const parts = { Header: Plain, Section: Plain, Subheader: Plain, Actions };
  return { ...ui, Approver: Object.assign(Plain, parts) };
});

function fee(priority: Fee['priority'], rate: number | undefined, sats: number): Fee {
  return { priority, feeRate: rate, txFee: createMoney(sats, 'BTC'), time: '' };
}

const onGoBack = vi.fn();
const onSetSelectedFee = vi.fn();

interface EditorProps {
  highRate: number;
  feeType: 'fee-rate' | 'fee-value';
  areFeesCurrent?: boolean;
  priority?: Fee['priority'];
}
function Editor({ highRate, feeType, areFeesCurrent = true, priority = 'custom' }: EditorProps) {
  const [customFee, setCustomFee] = useState('');
  const custom = fee('custom', 2, 282);
  return (
    <feeEditorContext.Provider
      value={{
        availableBalance: createMoney(100_000, 'BTC'),
        customFee,
        feeType,
        isLoadingFees: false,
        isSponsored: false,
        areFeesCurrent,
        marketData: null,
        fees: {
          slow: fee('slow', 1, 141),
          standard: fee('standard', 2, 282),
          fast: fee('fast', highRate, 423),
          custom,
        },
        // An option chosen before the list was priced anew.
        selectedFee: priority === 'custom' ? custom : fee(priority, 9, 999),
        getCustomFee: rate => fee('custom', rate, rate > 200 ? 0 : rate * 141),
        onGoBack,
        onSetCustomFee: value => setCustomFee(value ?? ''),
        onStartEdit: () => undefined,
        onCancelEdit: () => undefined,
        onEndEdit: () => undefined,
        onSetSelectedFee,
        onUserActivatesFeeEditor: () => undefined,
      }}
    >
      <input aria-label="rate" onChange={e => setCustomFee(e.target.value)} value={customFee} />
      <FeeEditor />
    </feeEditorContext.Provider>
  );
}

function save(rate: string) {
  onGoBack.mockClear();
  onSetSelectedFee.mockClear();
  fireEvent.change(screen.getByLabelText('rate'), { target: { value: rate } });
  fireEvent.click(screen.getByText('Save'));
}

afterEach(cleanup);

describe('FeeEditor: a typed rate', () => {
  it('is saved up to 50 times the high rate', () => {
    render(<Editor highRate={3} feeType="fee-rate" />);
    save('150');
    expect(onSetSelectedFee).toHaveBeenCalledWith(fee('custom', 150, 150 * 141));
    expect(onGoBack).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['150.1', 3, 'Fee is too high'],
    ['0.01', 3, 'Fee rate must be at least 0.1 sat/vB'],
    ['', 3, 'Fee is required'],
    ['201', 10, 'Insufficient funds'],
  ])('is not saved at %j with the high rate %s, and the reason shows', (rate, highRate, reason) => {
    render(<Editor highRate={highRate} feeType="fee-rate" />);
    save(rate);
    expect(screen.getByText(reason)).toBeTruthy();
    expect(onGoBack).not.toHaveBeenCalled();
    expect(onSetSelectedFee).not.toHaveBeenCalled();
  });

  it('is checked again when the fee rates arrive', () => {
    const { rerender } = render(<Editor highRate={3} feeType="fee-rate" areFeesCurrent={false} />);
    save('151');
    expect(screen.getByText(feeRatesUnknown.typed)).toBeTruthy();
    expect(onGoBack).not.toHaveBeenCalled();
    rerender(<Editor highRate={3} feeType="fee-rate" areFeesCurrent />);
    expect(screen.queryByText(feeRatesUnknown.typed)).toBeNull();
    expect(screen.getByText('Fee is too high')).toBeTruthy();
    save('150');
    expect(onGoBack).toHaveBeenCalledTimes(1);
  });

  it('leaves a fee typed as a value to its own screens', () => {
    render(<Editor highRate={3} feeType="fee-value" />);
    save('151');
    expect(onGoBack).toHaveBeenCalledTimes(1);
  });
});

describe('FeeEditor: a chosen option', () => {
  it('is saved as the list shows it', () => {
    render(<Editor highRate={3} feeType="fee-rate" priority="fast" />);
    save('');
    expect(onSetSelectedFee).toHaveBeenCalledWith(fee('fast', 3, 423));
    expect(onGoBack).toHaveBeenCalledTimes(1);
  });

  it('is not saved while the fee rates are too old', () => {
    render(<Editor highRate={3} feeType="fee-rate" priority="fast" areFeesCurrent={false} />);
    save('');
    expect(screen.getByText(feeRatesUnknown.options)).toBeTruthy();
    expect(onSetSelectedFee).not.toHaveBeenCalled();
    expect(onGoBack).not.toHaveBeenCalled();
  });
});
