// /payment/verify used to answer "paid" to any string at all for Razorpay, and it
// let the request body choose which gateway would check it. These tests pin that
// the answer now comes from a signature Razorpay made, and the gateway from the
// payment row the checkout created.
jest.mock('../src/config/logger', () => ({ warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../src/services/shinobi.service', () => ({ provisionUser: jest.fn() }));

const crypto = require('crypto');

const KEY_SECRET = 'test_key_secret';
jest.mock('../src/config/env', () => ({
  razorpay: { keyId: 'rzp_test_key', keySecret: 'test_key_secret', webhookSecret: 'wh' },
  stripe: { secretKey: 'sk_test', webhookSecret: 'wh' },
}));
jest.mock('stripe', () => jest.fn(() => ({ checkout: { sessions: {} }, webhooks: {} })));
jest.mock('razorpay', () => jest.fn(() => ({ subscriptions: {} })));

const mockPayments = [];
jest.mock('../src/models', () => ({
  Plan: { findByPk: jest.fn() },
  Subscription: { create: jest.fn(), findOne: jest.fn() },
  User: { findByPk: jest.fn(), update: jest.fn() },
  Payment: {
    create: jest.fn(async (row) => { mockPayments.push(row); return row; }),
    update: jest.fn(async () => [0]),
    findOne: jest.fn(async ({ where }) => mockPayments.find(
      (p) => p.gatewaySessionId === where.gatewaySessionId && p.userId === where.userId
    ) || null),
  },
}));

const mockGetSession = jest.fn();
jest.mock('../src/services/stripe.service', () => ({
  createCheckoutSession: jest.fn(async () => ({ checkoutUrl: 'https://pay.example/s', sessionId: 'cs_test_1' })),
  getSession: (...a) => mockGetSession(...a),
}));

const paymentService = require('../src/services/payment.service');

const USER = { id: 'u1', email: 'a@example.com' };
const SUB_ID = 'sub_ABC123';

const signatureFor = (paymentId, subscriptionId, secret = KEY_SECRET) =>
  crypto.createHmac('sha256', secret).update(`${paymentId}|${subscriptionId}`).digest('hex');

beforeEach(() => {
  mockPayments.length = 0;
  mockGetSession.mockReset();
  // A Razorpay checkout this user really started.
  mockPayments.push({ userId: 'u1', gateway: 'razorpay', gatewaySessionId: SUB_ID, status: 'pending' });
});

describe('Razorpay verify', () => {
  test('a real signature from Razorpay is accepted', async () => {
    const result = await paymentService.verifySession(SUB_ID, USER, {
      razorpayPaymentId: 'pay_1',
      razorpaySignature: signatureFor('pay_1', SUB_ID),
    });
    expect(result).toMatchObject({ success: true, gateway: 'razorpay', subscriptionId: SUB_ID });
  });

  test('a forged signature is refused', async () => {
    const result = await paymentService.verifySession(SUB_ID, USER, {
      razorpayPaymentId: 'pay_1',
      razorpaySignature: signatureFor('pay_1', SUB_ID, 'not_our_secret'),
    });
    expect(result).toMatchObject({ success: false, reason: 'signature_invalid' });
  });

  test('a payment id swapped for another one is refused', async () => {
    // Signature was made for pay_1; claiming pay_2 with it must not pass.
    const result = await paymentService.verifySession(SUB_ID, USER, {
      razorpayPaymentId: 'pay_2',
      razorpaySignature: signatureFor('pay_1', SUB_ID),
    });
    expect(result).toMatchObject({ success: false, reason: 'signature_invalid' });
  });

  test('no signature at all is not "paid"', async () => {
    const result = await paymentService.verifySession(SUB_ID, USER, {});
    expect(result).toMatchObject({ success: false, reason: 'signature_required' });
  });

  test('verifying never writes a payment or a subscription', async () => {
    const { Payment, Subscription } = require('../src/models');
    await paymentService.verifySession(SUB_ID, USER, {
      razorpayPaymentId: 'pay_1',
      razorpaySignature: signatureFor('pay_1', SUB_ID),
    });
    expect(Payment.update).not.toHaveBeenCalled();
    expect(Subscription.create).not.toHaveBeenCalled();
  });
});

describe('which checkout the id belongs to', () => {
  test('an id this user never started is a 404, not an answer', async () => {
    await expect(paymentService.verifySession('sub_MADE_UP', USER, {}))
      .rejects.toMatchObject({ statusCode: 404 });
  });

  test("another user's checkout id gets the same 404", async () => {
    mockPayments.push({ userId: 'u2', gateway: 'razorpay', gatewaySessionId: 'sub_THEIRS', status: 'pending' });
    await expect(paymentService.verifySession('sub_THEIRS', USER, {}))
      .rejects.toMatchObject({ statusCode: 404 });
  });

  test('the gateway comes from the stored row, so a Stripe checkout is asked of Stripe', async () => {
    mockPayments.push({ userId: 'u1', gateway: 'stripe', gatewaySessionId: 'cs_test_1', status: 'pending' });
    mockGetSession.mockResolvedValue({ payment_status: 'paid', subscription: 'sub_stripe_1' });

    const result = await paymentService.verifySession('cs_test_1', USER, {
      // A Razorpay-shaped claim on a Stripe checkout is simply ignored.
      razorpayPaymentId: 'pay_1',
      razorpaySignature: signatureFor('pay_1', 'cs_test_1'),
    });

    expect(mockGetSession).toHaveBeenCalledWith('cs_test_1');
    expect(result).toMatchObject({ success: true, gateway: 'stripe', subscriptionId: 'sub_stripe_1' });
  });

  test('an unpaid Stripe session is not "paid"', async () => {
    mockPayments.push({ userId: 'u1', gateway: 'stripe', gatewaySessionId: 'cs_test_2', status: 'pending' });
    mockGetSession.mockResolvedValue({ payment_status: 'unpaid', subscription: null });
    await expect(paymentService.verifySession('cs_test_2', USER, {}))
      .resolves.toMatchObject({ success: false, gateway: 'stripe' });
  });
});

describe('checkout records the session it opened', () => {
  test('the pending payment row carries the checkout id', async () => {
    const { Plan, User } = require('../src/models');
    Plan.findByPk.mockResolvedValue({ id: 'p1', price: '499.00', isActive: true, stripePriceId: 'price_1' });
    User.findByPk.mockResolvedValue(USER);

    await paymentService.createCheckout(USER, 'p1', 'https://a/ok', 'https://a/no', 'stripe');

    const row = mockPayments.find((p) => p.gatewaySessionId === 'cs_test_1');
    expect(row).toMatchObject({ userId: 'u1', gateway: 'stripe', status: 'pending' });
  });
});
