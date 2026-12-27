'use strict';

const CLAIM_CONFIG = {
  auth: { scope: ['api::gateway-payment-attempt.gateway-payment-attempt.update'] },
  policies: ['global::is-admin-or-api-token'],
};

module.exports = {
  routes: [{
    method: 'POST',
    path: '/gateway-payment-attempts/claim',
    handler: 'gateway-payment-attempt.claim',
    config: CLAIM_CONFIG,
  }, {
    method: 'POST',
    path: '/gateway-payment-attempts/token-claim',
    handler: 'gateway-payment-attempt.claimTokenIssue',
    config: CLAIM_CONFIG,
  }, {
    method: 'POST',
    path: '/gateway-payment-attempts/token-result',
    handler: 'gateway-payment-attempt.completeTokenIssue',
    config: CLAIM_CONFIG,
  }, {
    method: 'POST',
    path: '/gateway-payment-attempts/outcomes',
    handler: 'gateway-payment-attempt.recordOutcome',
    config: CLAIM_CONFIG,
  }, {
    method: 'POST',
    path: '/gateway-payment-attempts/outcomes/delivered',
    handler: 'gateway-payment-attempt.markOutcomeDelivered',
    config: CLAIM_CONFIG,
  }],
};
