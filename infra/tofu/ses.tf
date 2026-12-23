# SES sends from and receives for every address on var.mail_domain.
#   Sending:   domain identity with Easy DKIM, custom MAIL FROM (bounce.<mail_domain>), a configuration set that
#              publishes bounces and complaints to SNS.
#   Receiving: a catch-all receipt rule stores each message in the inbound bucket and notifies an SNS topic, which
#              POSTs to https://api.<domain>/api/inbound/ses.

locals {
  rule_set_name    = "${var.name}-inbound"
  mail_from_domain = "bounce.${var.mail_domain}"
  inbound_endpoint = "https://api.${var.domain}/api/inbound/ses"
}

# ── sending ───────────────────────────────────────────────────────────────────────────────────────

resource "aws_sesv2_configuration_set" "main" {
  configuration_set_name = var.name

  reputation_options {
    reputation_metrics_enabled = true
  }

  sending_options {
    sending_enabled = true
  }

  suppression_options {
    suppressed_reasons = ["BOUNCE", "COMPLAINT"]
  }

  # AWS reports an empty delivery_options block (0 seconds: no limit) that nobody set. Leave it, or every plan wants
  # to remove it.
  lifecycle {
    ignore_changes = [delivery_options]
  }
}

resource "aws_sesv2_email_identity" "mail" {
  email_identity         = var.mail_domain
  configuration_set_name = aws_sesv2_configuration_set.main.configuration_set_name

  dkim_signing_attributes {
    next_signing_key_length = "RSA_2048_BIT"
  }
}

resource "aws_sesv2_email_identity_mail_from_attributes" "mail" {
  email_identity         = aws_sesv2_email_identity.mail.email_identity
  mail_from_domain       = local.mail_from_domain
  behavior_on_mx_failure = "USE_DEFAULT_VALUE"
}

# Bounce / complaint / delivery events → SNS → API.
resource "aws_sns_topic" "events" {
  name = "${var.name}-ses-events"
}

resource "aws_sesv2_configuration_set_event_destination" "events" {
  configuration_set_name = aws_sesv2_configuration_set.main.configuration_set_name
  event_destination_name = "sns"

  event_destination {
    enabled              = true
    matching_event_types = ["BOUNCE", "COMPLAINT", "REJECT", "DELIVERY", "DELIVERY_DELAY"]
    sns_destination {
      topic_arn = aws_sns_topic.events.arn
    }
  }
}

# ── receiving ─────────────────────────────────────────────────────────────────────────────────────

resource "aws_sns_topic" "inbound" {
  name = "${var.name}-ses-inbound"
}

data "aws_iam_policy_document" "sns_from_ses" {
  for_each = {
    inbound = aws_sns_topic.inbound.arn
    events  = aws_sns_topic.events.arn
  }

  statement {
    sid       = "AllowSESPublish"
    actions   = ["SNS:Publish"]
    resources = [each.value]
    principals {
      type        = "Service"
      identifiers = ["ses.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "AWS:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

resource "aws_sns_topic_policy" "inbound" {
  arn    = aws_sns_topic.inbound.arn
  policy = data.aws_iam_policy_document.sns_from_ses["inbound"].json
}

resource "aws_sns_topic_policy" "events" {
  arn    = aws_sns_topic.events.arn
  policy = data.aws_iam_policy_document.sns_from_ses["events"].json
}

# Only one receipt rule set can be active per region and account: activating this one replaces any other.
resource "aws_ses_receipt_rule_set" "main" {
  rule_set_name = local.rule_set_name
}

resource "aws_ses_active_receipt_rule_set" "main" {
  rule_set_name = aws_ses_receipt_rule_set.main.rule_set_name
}

resource "aws_ses_receipt_rule" "catch_all" {
  name          = "catch-all"
  rule_set_name = aws_ses_receipt_rule_set.main.rule_set_name
  recipients    = [var.mail_domain] # every address @mail_domain
  enabled       = true
  scan_enabled  = true # spam + virus verdicts land in the SNS payload
  tls_policy    = "Optional"

  s3_action {
    position          = 1
    bucket_name       = aws_s3_bucket.inbound.id
    object_key_prefix = "inbound/"
    topic_arn         = aws_sns_topic.inbound.arn
  }

  depends_on = [aws_s3_bucket_policy.inbound, aws_sns_topic_policy.inbound]
}

# ── API subscriptions (enable once the API is live: the API confirms them via the SubscribeURL) ──────

resource "aws_sns_topic_subscription" "inbound_api" {
  count                           = var.subscribe_api_to_sns ? 1 : 0
  topic_arn                       = aws_sns_topic.inbound.arn
  protocol                        = "https"
  endpoint                        = local.inbound_endpoint
  endpoint_auto_confirms          = false
  raw_message_delivery            = false
  confirmation_timeout_in_minutes = 5

  # The default gives up after three tries in about a minute, so a broker's reply that arrives during a restart or a
  # failed deploy would never reach the API. Keep trying for close to an hour (the most SNS allows for HTTPS): a few
  # quick tries, then with growing pauses. A message that still fails stays in the inbound bucket, where the API
  # collects it once it is back (apps/api/src/inbound-copy.ts).
  delivery_policy = jsonencode({
    healthyRetryPolicy = {
      minDelayTarget     = 20
      maxDelayTarget     = 300
      numRetries         = 15
      numNoDelayRetries  = 0
      numMinDelayRetries = 3
      numMaxDelayRetries = 8
      backoffFunction    = "exponential"
    }
  })
}

resource "aws_sns_topic_subscription" "events_api" {
  count                           = var.subscribe_api_to_sns ? 1 : 0
  topic_arn                       = aws_sns_topic.events.arn
  protocol                        = "https"
  endpoint                        = local.inbound_endpoint
  endpoint_auto_confirms          = false
  raw_message_delivery            = false
  confirmation_timeout_in_minutes = 5
}

# ── customer email (sign-in links, invites, alerts) ─────────────────────────────────────────────────
# A separate identity on the brand domain, so broker letters' reputation (var.mail_domain) never touches the mail
# customers rely on. Sends only; it has no receipt rule.

locals {
  notify_domain           = "notify.${var.domain}"
  notify_mail_from_domain = "bounce.notify.${var.domain}"
}

resource "aws_sesv2_email_identity" "notify" {
  email_identity         = local.notify_domain
  configuration_set_name = aws_sesv2_configuration_set.main.configuration_set_name

  dkim_signing_attributes {
    next_signing_key_length = "RSA_2048_BIT"
  }
}

resource "aws_sesv2_email_identity_mail_from_attributes" "notify" {
  email_identity         = aws_sesv2_email_identity.notify.email_identity
  mail_from_domain       = local.notify_mail_from_domain
  behavior_on_mx_failure = "USE_DEFAULT_VALUE"
}
