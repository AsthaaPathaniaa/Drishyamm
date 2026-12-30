// Fixed settings for the feature checks, set before anything reads .env (dotenv
// never overrides a variable that is already set). Only the DB_HOST / DB_PORT /
// DB_USER / DB_PASSWORD of the machine are used. No outside service is reachable:
// a test must never touch a real camera, bucket, mailbox or payment account.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const NOWHERE = 'http://127.0.0.1:9';
const url = `http://127.0.0.1:${process.env.FEATURE_STUB_PORT || 39997}`;

Object.assign(process.env, {
  NODE_ENV: 'test',
  DB_NAME: 'drishyam_features',            // config/database.js adds "_test"
  JWT_SECRET: 'feature-test-jwt-secret-at-least-32-characters',
  JWT_REFRESH_SECRET: 'feature-test-refresh-secret-at-least-32-chars',
  SERVICE_TOKEN: 'feature-test-service-token-at-least-32-chars',
  CAMERA_CRED_KEY: Buffer.alloc(32, 7).toString('base64'),
  STRIPE_SECRET_KEY: 'sk_test_dummy', STRIPE_WEBHOOK_SECRET: 'whsec_dummy',
  RAZORPAY_KEY_ID: 'rzp_test_dummy', RAZORPAY_KEY_SECRET: 'dummy', RAZORPAY_WEBHOOK_SECRET: 'dummy',
  // One small stand-in server plays the media server and the AI service.
  STREAM_SERVICE_API_URL: url, MEDIAMTX_API_URL: url,
  STREAM_SERVICE_INTERNAL_HLS_URL: url, STREAM_SERVICE_HLS_URL: url, STREAM_SERVICE_WEBRTC_URL: url,
  AI_SERVICE_URL: url, ACTIVITY_SERVICE_URL: url, PERSON_TRACKER_URL: url, SMART_CAM_TRANSCODER_URL: url,
  S3_ENDPOINT: NOWHERE, S3_ACCESS_KEY: 'dummy', S3_SECRET_KEY: 'dummy', ANTHROPIC_API_KEY: '',
  REDIS_URL: 'redis://127.0.0.1:9',
  EMAIL_HOST: '127.0.0.1', EMAIL_PORT: '9',
  ENFORCE_CAMERA_LIMITS: 'true', FREE_TIER_MAX_CAMERAS: '0',
  RECORD_USER_IDS: '', RECORD_CONTINUOUS: '0', STREAMING_ENGINE: 'mediamtx',
  STREAM_SERVICE_RECORDINGS_DIR: process.env.FEATURE_RECORDINGS_DIR
    || (process.env.FEATURE_RECORDINGS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'features-rec-'))),
});
