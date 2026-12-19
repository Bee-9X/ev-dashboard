import { costOf } from './pricing.rules';

describe('costOf', () => {
    const price = { currency: 'LKR', pricePerKwh: 85, startFee: 50 };

    it('adds the start fee to the energy and takes the discount off both', () => {
        expect(costOf(price, 0, 10_000)).toEqual({ gross: 900, discount: 0, total: 900 });
        expect(costOf(price, 20, 10_000)).toEqual({ gross: 900, discount: 180, total: 720 });
        expect(costOf(price, 100, 10_000)).toEqual({ gross: 900, discount: 900, total: 0 });
    });

    it('rounds to cents', () => {
        expect(costOf({ currency: 'LKR', pricePerKwh: 85.55, startFee: 0 }, 15, 1234)).toEqual({ gross: 105.57, discount: 15.84, total: 89.73 });
    });

    it('costs nothing when no energy was delivered, or the meter ran backwards', () => {
        expect(costOf(price, 0, 0).total).toBe(0);
        expect(costOf(price, 0, -500).total).toBe(0);
    });
});
