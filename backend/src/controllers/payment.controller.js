const asyncHandler = require('../middleware/asyncHandler');
const { User } = require('../models');
const paymentService = require('../services/payment.service');

const createCheckout = asyncHandler(async (req, res) => {
  const { planId, successUrl, cancelUrl, gateway } = req.body;

  const user = await User.findByPk(req.user.id);
  const result = await paymentService.createCheckout(user, planId, successUrl, cancelUrl, gateway);

  res.json({ success: true, ...result });
});

/**
 * Verify a checkout the signed-in user started. The gateway is not taken from the
 * body: it is read from the payment row that the checkout created, so the browser
 * cannot pick which gateway checks its own claim.
 */
const verify = asyncHandler(async (req, res) => {
  const { sessionId, razorpayPaymentId, razorpaySignature } = req.body;

  const result = await paymentService.verifySession(sessionId, req.user, {
    razorpayPaymentId,
    razorpaySignature,
  });
  // success comes from the result, not from "the request worked".
  res.json(result);
});

/**
 * Webhook handler — receives raw body for signature verification.
 * Gateway is determined by request headers.
 */
const webhook = asyncHandler(async (req, res) => {
  const stripeSignature = req.headers['stripe-signature'];
  const razorpaySignature = req.headers['x-razorpay-signature'];

  if (stripeSignature) {
    await paymentService.handleStripeWebhook(req.body, stripeSignature);
  } else if (razorpaySignature) {
    // For Razorpay, body is parsed JSON (raw was used for stripe)
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    await paymentService.handleRazorpayWebhook(body, razorpaySignature);
  } else {
    return res.status(400).json({ success: false, message: 'Unknown payment gateway.' });
  }

  res.json({ received: true });
});

module.exports = { createCheckout, verify, webhook };
