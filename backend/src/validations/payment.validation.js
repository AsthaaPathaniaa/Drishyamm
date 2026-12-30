const Joi = require('joi');

const createCheckout = Joi.object({
  planId: Joi.string().uuid().required(),
  successUrl: Joi.string().uri().required(),
  cancelUrl: Joi.string().uri().required(),
  gateway: Joi.string().valid('stripe', 'razorpay').default('razorpay'),
});

// No `gateway` here on purpose: the server reads it from the payment row the
// checkout created. Unknown keys are stripped by the validate middleware, so a
// client still sending one gets no error, and no say either.
const verify = Joi.object({
  sessionId: Joi.string().max(255).required(),
  // Razorpay only: what its browser SDK hands back when a payment succeeds.
  // Optional, because a Stripe checkout has neither.
  razorpayPaymentId: Joi.string().max(255),
  razorpaySignature: Joi.string().hex().max(255),
});

module.exports = { createCheckout, verify };
