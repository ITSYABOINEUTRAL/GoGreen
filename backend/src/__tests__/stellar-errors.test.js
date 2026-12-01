'use strict';

const { parseEscrowError } = require('../utils/stellar-error-mapping');

describe('parseEscrowError', () => {
  it.each([
    [23, 'escrow_not_disputed'],
    [24, 'escrow_evidence_limit_reached'],
    [25, 'escrow_invalid_coop_config'],
    [26, 'escrow_invalid_timeout'],
    [27, 'escrow_invalid_order_id'],
    [28, 'escrow_invalid_royalty'],
    [29, 'escrow_not_initialized'],
    [30, 'escrow_not_in_dispute'],
    [31, 'escrow_invalid_parties'],
  ])('maps contract error #%i to %s', (number, code) => {
    expect(parseEscrowError(new Error(`transaction failed: Error(Contract, #${number})`))).toMatchObject({ code });
  });

  it('returns null for unknown contract error codes', () => {
    expect(parseEscrowError(new Error('Error(Contract, #999)'))).toBeNull();
  });
});
