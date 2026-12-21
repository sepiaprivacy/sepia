variable "name" {
  description = "Prefix for every resource name."
  type        = string
  default     = "sepia"
}

variable "region" {
  description = "AWS region for Lightsail, SES (send and receive), S3 and SNS. SES receiving exists only in some regions (us-east-1, us-west-2, eu-west-1, ...)."
  type        = string
  default     = "us-east-1"
}

variable "domain" {
  description = "Product domain. The API is served at api.<domain> and the web app at app.<domain>."
  type        = string
}

variable "mail_domain" {
  description = "Separate domain (or subdomain) for customer mailboxes, e.g. yourbrand-mail.com. Keeps the brand domain's reputation apart."
  type        = string
}

# ── Lightsail ─────────────────────────────────────────────────────────────────────────────────────

variable "instance_bundle_id" {
  description = "Lightsail plan. small_3_0 = 2 GB RAM, 2 vCPU, 60 GB SSD, 3 TB transfer, public IPv4 ($12/mo). Upgrade: medium_3_0 (4 GB). List: aws lightsail get-bundles."
  type        = string
  default     = "small_3_0"
}

variable "instance_blueprint_id" {
  description = "OS image. List: aws lightsail get-blueprints."
  type        = string
  default     = "ubuntu_24_04"
}

variable "ssh_public_key" {
  description = "Public key for the ubuntu user. Empty = use the Lightsail default key pair of the region (download it from the Lightsail console)."
  type        = string
  default     = ""
}

variable "ssh_allowed_cidrs" {
  description = "Who may reach port 22. GitHub Actions runners deploy over SSH from changing addresses, so the default is open (key-only auth, fail2ban)."
  type        = list(string)
  default     = ["0.0.0.0/0"]
}

variable "auto_snapshots" {
  description = "Daily Lightsail instance snapshots (extra ~$0.05/GB-month of snapshot storage). The nightly pg_dump to S3 is the primary backup."
  type        = bool
  default     = false
}

# ── DNS ───────────────────────────────────────────────────────────────────────────────────────────

variable "route53_zone_id" {
  description = "Route 53 hosted zone of var.domain. Empty = do not create api/app records (create them at your DNS provider from the dns_records output)."
  type        = string
  default     = ""
}

variable "mail_route53_zone_id" {
  description = "Route 53 hosted zone of var.mail_domain. Empty = do not create mail records (see the dns_records output)."
  type        = string
  default     = ""
}

variable "dmarc_policy" {
  description = "DMARC record for the mail domain. Start at quarantine; move to reject once reports look clean."
  type        = string
  default     = "v=DMARC1; p=quarantine; adkim=r; aspf=r; pct=100"
}

# ── Mail and storage ──────────────────────────────────────────────────────────────────────────────

variable "subscribe_api_to_sns" {
  description = "Subscribe https://api.<domain>/api/inbound/ses to the SNS topics. Turn on after the API is deployed and reachable over HTTPS, so it can confirm the subscription."
  type        = bool
  default     = false
}

variable "inbound_retention_days" {
  description = "Days raw inbound mail stays in the SES inbound bucket (the API copies what it needs as evidence)."
  type        = number
  default     = 90
}

variable "backup_retention_days" {
  description = "Days nightly database backups are kept under backups/ in the files bucket."
  type        = number
  default     = 30
}

variable "create_access_keys" {
  description = "Create access keys for the app and backup IAM users (the secrets land in OpenTofu state). Set false to create them by hand in the IAM console."
  type        = bool
  default     = true
}

variable "state_passphrase" {
  description = "State and plan encryption passphrase (16+ characters). Set TF_VAR_state_passphrase from 1Password; never commit it."
  type        = string
  sensitive   = true
}
