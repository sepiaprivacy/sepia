#!/usr/bin/env bash
# One-time: create the S3 bucket that holds Sepia's OpenTofu state, in the Sepia Privacy account.
# Safe to run again: every step checks or re-applies the same settings.
#
#   AWS_PROFILE=sepia scripts/bootstrap-tofu-state.sh
#
# Bucket: versioned (old state versions recoverable), all public access blocked, SSE-S3 by default, TLS-only policy.
# Locking uses S3-native lock files (use_lockfile = true in infra/tofu/versions.tf); no DynamoDB table.
set -euo pipefail

ACCOUNT_EXPECTED=064401727110
REGION=us-east-1
BUCKET="sepia-tofu-state-${ACCOUNT_EXPECTED}"

account=$(aws sts get-caller-identity --query Account --output text)
if [[ "$account" != "$ACCOUNT_EXPECTED" ]]; then
  echo "Refusing: logged into account $account, expected Sepia Privacy $ACCOUNT_EXPECTED (use AWS_PROFILE=sepia)." >&2
  exit 1
fi

if aws s3api head-bucket --bucket "$BUCKET" 2>/dev/null; then
  echo "Bucket ${BUCKET} exists; re-applying settings."
else
  echo "Creating ${BUCKET} in ${REGION}..."
  aws s3api create-bucket --bucket "$BUCKET" --region "$REGION" >/dev/null
fi

aws s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-ownership-controls --bucket "$BUCKET" \
  --ownership-controls 'Rules=[{ObjectOwnership=BucketOwnerEnforced}]'
aws s3api put-bucket-versioning --bucket "$BUCKET" --versioning-configuration Status=Enabled
aws s3api put-bucket-encryption --bucket "$BUCKET" --server-side-encryption-configuration \
  '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"},"BucketKeyEnabled":true}]}'
aws s3api put-bucket-policy --bucket "$BUCKET" --policy "$(cat <<JSON
{"Version":"2012-10-17","Statement":[{"Sid":"TlsOnly","Effect":"Deny","Principal":"*","Action":"s3:*",
"Resource":["arn:aws:s3:::${BUCKET}","arn:aws:s3:::${BUCKET}/*"],"Condition":{"Bool":{"aws:SecureTransport":"false"}}}]}
JSON
)"
# Keep old state versions for a year, then let them go.
aws s3api put-bucket-lifecycle-configuration --bucket "$BUCKET" --lifecycle-configuration \
  '{"Rules":[{"ID":"old-state-versions","Status":"Enabled","Filter":{},"NoncurrentVersionExpiration":{"NoncurrentDays":365}}]}'

echo "Done: s3://$BUCKET is ready. Next: cd infra/tofu && tofu init"
