/**
 * Long-stop for saved camera reference pictures: a bucket lifecycle rule that
 * deletes snapshots/ objects SNAPSHOT_KEEP_DAYS days (default 365) after they
 * were last written.
 *
 * This is NOT the expiry rule any more, and the difference matters. The sweep
 * in liveSnapshot.service replaces a picture older than SNAPSHOT_MAX_AGE_DAYS
 * (14) while the camera is online, and KEEPS it when it cannot be replaced --
 * an offline camera's last picture is the only view of it the product has, and
 * a zone editor with no picture cannot be drawn on. A rule set at 15 days would
 * delete exactly those pictures a day after the sweep decided to keep them,
 * quietly undoing that. So this bounds how long an unreplaceable picture is
 * held, and nothing else; set SNAPSHOT_KEEP_DAYS to whatever the installation's
 * retention policy says.
 *
 * A bucket has ONE lifecycle configuration and PUT replaces all of it, so this
 * reads the current rules, swaps in only the rule with our ID, and writes the
 * merged set back. Dry run by default: it prints what it would write.
 *
 *   node scripts/s3-snapshot-lifecycle.js           # show current + merged rules
 *   node scripts/s3-snapshot-lifecycle.js --apply   # write them
 *
 * Uses the app's S3_* settings (same bucket and credentials as the backend).
 * If the bucket is managed by the provider's console instead, create the rule
 * there: prefix "snapshots/", expire current versions after SNAPSHOT_KEEP_DAYS
 * days -- NOT 15, which would delete the pictures the sweep deliberately kept.
 */

const crypto = require('crypto');
const {
  GetBucketLifecycleConfigurationCommand,
  PutBucketLifecycleConfigurationCommand,
} = require('@aws-sdk/client-s3');
const s3 = require('../src/services/s3.service');

const RULE_ID = 'drishyam-snapshots-expiry';
// Deliberately NOT derived from SNAPSHOT_MAX_AGE_DAYS: that is when a picture
// wants replacing, not when it stops being worth keeping.
const days = parseInt(process.env.SNAPSHOT_KEEP_DAYS, 10) || 365;
const apply = process.argv.includes('--apply');

async function currentRules() {
  try {
    const res = await s3.client.send(new GetBucketLifecycleConfigurationCommand({ Bucket: s3.bucket }));
    return res.Rules || [];
  } catch (err) {
    if (err.name === 'NoSuchLifecycleConfiguration' || err.Code === 'NoSuchLifecycleConfiguration') return [];
    throw err;
  }
}

async function main() {
  const existing = await currentRules();
  const rule = {
    ID: RULE_ID,
    Status: 'Enabled',
    Filter: { Prefix: 'snapshots/' },
    Expiration: { Days: days },
  };
  const rules = [...existing.filter((r) => r.ID !== RULE_ID), rule];

  console.log(`bucket ${s3.bucket}: ${existing.length} rule(s) now`);
  console.log(JSON.stringify(rules, null, 2));
  if (!apply) {
    console.log('\ndry run — pass --apply to write these rules');
    return;
  }
  const put = new PutBucketLifecycleConfigurationCommand({
    Bucket: s3.bucket,
    LifecycleConfiguration: { Rules: rules },
  });
  // S3-compatible stores (MinIO, and others) require Content-MD5 on this call;
  // SDK v3 now sends only a CRC32 checksum, which they reject.
  put.middlewareStack.add((next) => async (args) => {
    if (typeof args.request.body === 'string') {
      args.request.headers['content-md5'] = crypto.createHash('md5').update(args.request.body).digest('base64');
    }
    return next(args);
  }, { step: 'build', name: 'contentMd5' });
  await s3.client.send(put);
  const after = await currentRules();
  console.log(`\nwritten; bucket now has ${after.length} rule(s):`, after.map((r) => r.ID).join(', '));
}

main().then(() => process.exit(0)).catch((err) => {
  console.error('lifecycle update failed:', err.name, err.message);
  process.exit(1);
});
