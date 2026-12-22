# Lightsail instances cannot assume IAM roles, so the containers use access keys of two narrow IAM users:
#   app     send mail through the identity + configuration set, read inbound mail, read/write app files
#   backup  write database dumps under backups/ (nothing else)

data "aws_iam_policy_document" "app" {
  statement {
    sid     = "SendMail"
    actions = ["ses:SendEmail", "ses:SendRawEmail"]
    resources = [
      aws_sesv2_email_identity.mail.arn,
      aws_sesv2_email_identity.notify.arn,
      aws_sesv2_configuration_set.main.arn,
    ]
  }

  # Read each inbound message once, then delete it: the API keeps its own copy, encrypted with its own key
  # (apps/api/src/inbound-copy.ts). The bucket is not versioned, so the delete is final.
  statement {
    sid       = "ReadThenDeleteInboundMail"
    actions   = ["s3:GetObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.inbound.arn}/*"]
  }

  # Find mail the webhook never delivered (the API was down): what is still in the bucket after an hour and a half.
  statement {
    sid       = "ListInboundMail"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.inbound.arn]
  }

  statement {
    sid       = "ReadWriteFiles"
    actions   = ["s3:GetObject", "s3:PutObject"]
    resources = ["${aws_s3_bucket.files.arn}/*"]
  }

  # Account deletion: list a deleted profile's files (every version, since the bucket is versioned) and remove them
  # permanently. Limited to the app's own files/ prefix; backups/ stays denied below.
  statement {
    sid       = "ListOwnFiles"
    actions   = ["s3:ListBucket", "s3:ListBucketVersions"]
    resources = [aws_s3_bucket.files.arn]
    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["files/*"]
    }
  }

  statement {
    sid       = "DeleteFiles"
    actions   = ["s3:DeleteObject", "s3:DeleteObjectVersion"]
    resources = ["${aws_s3_bucket.files.arn}/files/*"]
  }

  statement {
    sid       = "NoBackups"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = ["${aws_s3_bucket.files.arn}/backups/*"]
  }
}

resource "aws_iam_user" "app" {
  name = "${var.name}-app"
}

resource "aws_iam_user_policy" "app" {
  name   = "${var.name}-app"
  user   = aws_iam_user.app.name
  policy = data.aws_iam_policy_document.app.json
}

data "aws_iam_policy_document" "cloud_browser" {
  # Amazon's cloud browser (people-search sites and web forms). The API mints short-lived credentials limited to these
  # three actions for the browser container, which never holds a key of its own (packages/agent/src/cloud-browser.ts).
  statement {
    sid       = "CloudBrowser"
    actions   = ["bedrock-agentcore:StartBrowserSession", "bedrock-agentcore:StopBrowserSession", "bedrock-agentcore:ConnectBrowserAutomationStream"]
    resources = ["arn:aws:bedrock-agentcore:${var.region}:aws:browser/aws.browser.v1"]
  }

  statement {
    sid       = "CloudBrowserCredentials"
    actions   = ["sts:GetFederationToken"]
    resources = ["arn:aws:sts::${data.aws_caller_identity.current.account_id}:federated-user/sepia-browser"]
  }
}

resource "aws_iam_user_policy" "cloud_browser" {
  name   = "${var.name}-cloud-browser"
  user   = aws_iam_user.app.name
  policy = data.aws_iam_policy_document.cloud_browser.json
}

resource "aws_iam_access_key" "app" {
  count = var.create_access_keys ? 1 : 0
  user  = aws_iam_user.app.name
}

data "aws_iam_policy_document" "backup" {
  statement {
    sid       = "WriteBackups"
    actions   = ["s3:PutObject", "s3:AbortMultipartUpload"]
    resources = ["${aws_s3_bucket.files.arn}/backups/*"]
  }
}

resource "aws_iam_user" "backup" {
  name = "${var.name}-backup"
}

resource "aws_iam_user_policy" "backup" {
  name   = "${var.name}-backup"
  user   = aws_iam_user.backup.name
  policy = data.aws_iam_policy_document.backup.json
}

resource "aws_iam_access_key" "backup" {
  count = var.create_access_keys ? 1 : 0
  user  = aws_iam_user.backup.name
}
