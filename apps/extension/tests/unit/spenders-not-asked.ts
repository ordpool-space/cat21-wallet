/** The parts of `createSpentCoins` that ask who spends the coins of a request, for specs of other questions. */
export const spendersNotAsked = {
  readSpenders: () => Promise.reject(new Error('who spends a coin is not asked here')),
  networkOf: () => Promise.reject(new Error('no request is asked about here')),
};
