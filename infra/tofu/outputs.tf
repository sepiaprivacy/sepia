# Output names match the .env variable names (docs/CONVENTIONS.md), so they can be pasted as they are.
#   tofu output -raw env_file      everything for /opt/sepia/.env (includes secret keys)
#   tofu output dns_records        records to create at your DNS provider when Route 53 is not used

output "AWS_REGION" {
  value = var.region
}

output "MAIL_DOMAIN" {
  value = var.mail_domain
}

output "PUBLIC_URL" {
  value = "https://api.${var.domain}"
}

output "APP_URL" {
  value = "https://app.${var.domain}"
}

output "SES_INBOUND_BUCKET" {
  value = aws_s3_bucket.inbound.id
}

output "SES_SNS_TOPIC_ARN" {
  value = aws_sns_topic.inbound.arn
}

output "SES_EVENTS_TOPIC_ARN" {
  description = "Bounce/complaint events (same API endpoint subscribes to it)."
  value       = aws_sns_topic.events.arn
}

output "SES_CONFIGURATION_SET" {
  value = aws_sesv2_configuration_set.main.configuration_set_name
}

output "S3_BUCKET" {
  value = aws_s3_bucket.files.id
}

output "BACKUP_S3_URI" {
  value = "s3://${aws_s3_bucket.files.id}/backups"
}

output "AWS_ACCESS_KEY_ID" {
  value = var.create_access_keys ? aws_iam_access_key.app[0].id : null
}

output "AWS_SECRET_ACCESS_KEY" {
  value     = var.create_access_keys ? aws_iam_access_key.app[0].secret : null
  sensitive = true
}

output "BACKUP_AWS_ACCESS_KEY_ID" {
  value = var.create_access_keys ? aws_iam_access_key.backup[0].id : null
}

output "BACKUP_AWS_SECRET_ACCESS_KEY" {
  value     = var.create_access_keys ? aws_iam_access_key.backup[0].secret : null
  sensitive = true
}

output "server_ip" {
  description = "Static IP of the Lightsail instance (GitHub secret LIGHTSAIL_HOST, A records for api/app)."
  value       = aws_lightsail_static_ip.server.ip_address
}

output "ssh" {
  value = "ssh ubuntu@${aws_lightsail_static_ip.server.ip_address}"
}

output "dns_records" {
  description = "Every DNS record the service needs. Created automatically only for zones you passed to OpenTofu."
  value = [
    for r in concat(local.web_records, local.notify_records, local.mail_records, local.postmark_records) : "${r.name}  ${r.type}  ${join(" | ", r.values)}"
  ]
}

output "env_file" {
  # The POSTMARK_* lines are placeholders: the token and webhook secret are filled in by hand on the server (docs/deploy.md
  # "Switching outbound to Postmark") and never pass through OpenTofu.
  description = "Lines for /opt/sepia/.env (merge with deploy/production.env.example)."
  sensitive   = true
  value       = <<-EOT
    MODE=cloud
    MAIL_DRIVER=ses
    API_HOST=api.${var.domain}
    APP_HOST=app.${var.domain}
    MAIL_DOMAIN=${var.mail_domain}
    NOTIFY_DOMAIN=${local.notify_domain}
    AWS_REGION=${var.region}
    SES_INBOUND_BUCKET=${aws_s3_bucket.inbound.id}
    SES_SNS_TOPIC_ARN=${aws_sns_topic.inbound.arn}
    SES_EVENTS_TOPIC_ARN=${aws_sns_topic.events.arn}
    SES_CONFIGURATION_SET=${aws_sesv2_configuration_set.main.configuration_set_name}
    S3_BUCKET=${aws_s3_bucket.files.id}
    AWS_ACCESS_KEY_ID=${var.create_access_keys ? aws_iam_access_key.app[0].id : ""}
    AWS_SECRET_ACCESS_KEY=${var.create_access_keys ? aws_iam_access_key.app[0].secret : ""}
    BACKUP_S3_URI=s3://${aws_s3_bucket.files.id}/backups
    BACKUP_AWS_ACCESS_KEY_ID=${var.create_access_keys ? aws_iam_access_key.backup[0].id : ""}
    BACKUP_AWS_SECRET_ACCESS_KEY=${var.create_access_keys ? aws_iam_access_key.backup[0].secret : ""}
    MAIL_OUTBOUND_DRIVER=
    POSTMARK_SERVER_TOKEN=
    POSTMARK_NOTIFY_SERVER_TOKEN=
    POSTMARK_LETTERS_STREAM=broker-letters
    POSTMARK_NOTIFY_STREAM=outbound
    POSTMARK_WEBHOOK_SECRET=
  EOT
}
