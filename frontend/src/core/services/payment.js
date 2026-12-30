import api from './api';

export const paymentService = {
  createCheckout: async (planId) => {
    const response = await api.post('/payment/create-checkout', {
      planId,
      successUrl: `${window.location.origin}/payment/success`,
      cancelUrl: `${window.location.origin}/pricing`,
    });

    // Redirect to Stripe/Razorpay
    window.location.href = response.data.checkoutUrl;
  },

  // sessionId: the Stripe Checkout Session id (?session_id= on the success page),
  // or the Razorpay subscription id. For Razorpay also pass what its browser SDK
  // handed back — razorpay_payment_id and razorpay_signature — or the server has
  // nothing to check the claim against and answers "not paid".
  // The gateway is not sent: the server knows it from the checkout it created.
  verifyPayment: async (sessionId, { razorpayPaymentId, razorpaySignature } = {}) => {
    const response = await api.post('/payment/verify', {
      sessionId,
      ...(razorpayPaymentId ? { razorpayPaymentId } : {}),
      ...(razorpaySignature ? { razorpaySignature } : {}),
    });
    return response.data;
  },

  getSubscriptionStatus: async () => {
    const response = await api.get('/subscription/status');
    return response.data;
  },
};
