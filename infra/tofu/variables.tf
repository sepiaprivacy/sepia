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

# ── Postmark (outbound mail) ──────────────────────────────────────────────────────────────────────
# Optional DNS records Postmark asks for when MAIL_OUTBOUND_DRIVER=postmark (docs/deploy.md "Switching outbound to
# Postmark"). Both default to empty: a plan without them changes nothing. Records for a domain under var.mail_domain
# go to mail_route53_zone_id, under var.domain to route53_zone_id, anything else (sepialetters.com later) only to the
# dns_records output until it has a zone here.

variable "postmark_dkim" {
  description = "Postmark DKIM TXT records by sending domain, copied from Postmark (Sender Signatures, Domains, DNS Settings). Example: { \"mail.sepiaprivacy.com\" = { selector = \"20261221123456pm\", value = \"k=rsa;p=MIGf...\" } }. The selector is the hostname part before ._domainkey."
  type = map(object({
    selector = string
    value    = string
  }))
  default = {}
}

variable "postmark_return_path_domains" {
  description = "Sending domains that get Postmark's custom Return-Path: CNAME pm-bounces.<domain> -> pm.mtasv.net. Example: [\"mail.sepiaprivacy.com\", \"notify.sepiaprivacy.com\"]."
  type        = list(string)
  default     = []
}

# ── Mail and storage ──────────────────────────────────────────────────────────────────────────────

variable "subscribe_api_to_sns" {
  description = "Subscribe https://api.<domain>/api/inbound/ses to the SNS topics. Turn on after the API is deployed and reachable over HTTPS, so it can confirm the subscription."
  type        = bool
  default     = false
}

variable "inbound_retention_days" {
  description = "Days an inbound message may stay in the SES inbound bucket. The API deletes each one as soon as it has handled it; this is the outer limit for mail it never handled (it was down, or the message was for nobody)."
  type        = number
  default     = 7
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

# Company email on the apex domain (Google Workspace). All empty by default.

variable "apex_txt" {
  description = "TXT values on the apex domain: Google site verification and, once mail is live, the SPF record (\"v=spf1 include:_spf.google.com ~all\"). Route 53 keeps all apex TXT values in one record set."
  type        = list(string)
  default     = []
}

variable "company_mx" {
  description = "MX values for company email on the apex domain, e.g. [\"1 smtp.google.com\"]."
  type        = list(string)
  default     = []
}

variable "company_dkim" {
  description = "Google Workspace DKIM TXT value for google._domainkey (from Admin console > Gmail > Authenticate email). Long values are split into 255-character chunks by Route 53 syntax: pass them pre-split with \"\" \"\" between chunks."
  type        = string
  default     = ""
}

variable "company_dmarc" {
  description = "DMARC TXT for the apex domain. Start with monitoring: \"v=DMARC1; p=none; rua=mailto:...\"."
  type        = string
  default     = ""
}
