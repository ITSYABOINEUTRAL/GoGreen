'use strict';

// Keep the historical stellar module path as a small compatibility barrel.
const config = require('./stellar-config');
const accounts = require('./stellar-accounts');
const payments = require('./stellar-payments');
const contracts = require('./stellar-contracts');
const { parseEscrowError } = require('./stellar-error-mapping');

module.exports = { ...config, ...accounts, ...payments, ...contracts, parseEscrowError };
