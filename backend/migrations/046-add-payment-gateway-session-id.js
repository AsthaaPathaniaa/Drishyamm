'use strict';

/**
 * payments.gateway_session_id: the id of the checkout we sent the customer to —
 * a Stripe Checkout Session id, or a Razorpay subscription id — written when the
 * checkout is created, before the customer has paid anything.
 *
 * Without it the server had no record of a checkout it started, so /payment/verify
 * had to be told by the browser which gateway to ask, and the webhook settled an
 * arbitrary pending row of that user's (two checkouts open at once settled the
 * wrong one).
 *
 * Distinct from gateway_payment_id, which is only known once the gateway reports
 * the money taken; this one exists from the first second of the checkout.
 *
 * NULL for every row created before this migration, and for free plans, which
 * never open a checkout.
 *
 * Idempotent: adds the column only if absent.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const table = await queryInterface.describeTable('payments').catch(() => null);
    if (!table || table.gateway_session_id) return;
    await queryInterface.addColumn('payments', 'gateway_session_id', {
      type: Sequelize.STRING(255),
      allowNull: true,
    });
    await queryInterface.addIndex('payments', ['gateway_session_id']).catch(() => {});
  },

  async down(queryInterface) {
    await queryInterface.removeIndex('payments', ['gateway_session_id']).catch(() => {});
    await queryInterface.removeColumn('payments', 'gateway_session_id').catch(() => {});
  },
};
