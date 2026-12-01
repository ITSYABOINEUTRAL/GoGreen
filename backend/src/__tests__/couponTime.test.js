'use strict';

const { couponNowExpression } = require('../utils/couponTime');

describe('couponNowExpression', () => {
  it('uses SQLite datetime syntax for the SQLite adapter', () => {
    expect(couponNowExpression({ isPostgres: false })).toBe("datetime('now')");
  });

  it('uses PostgreSQL NOW() for the PostgreSQL adapter', () => {
    expect(couponNowExpression({ isPostgres: true })).toBe('NOW()');
  });
});
