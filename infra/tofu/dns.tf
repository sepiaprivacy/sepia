# Every record the service needs, in one list. Route 53 creates them when a zone id is given; otherwise copy them
# from the `dns_records` output into your DNS provider.

locals {
  web_records = [
    { key = "web-api", zone = "web", name = "api.${var.domain}", type = "A", ttl = 300, values = [aws_lightsail_static_ip.server.ip_address] },
    { key = "web-app", zone = "web", name = "app.${var.domain}", type = "A", ttl = 300, values = [aws_lightsail_static_ip.server.ip_address] },
    # Marketing site (apps/site) at the apex; Caddy redirects www to it.
    { key = "web-apex", zone = "web", name = var.domain, type = "A", ttl = 300, values = [aws_lightsail_static_ip.server.ip_address] },
    { key = "web-www", zone = "web", name = "www.${var.domain}", type = "CNAME", ttl = 300, values = [var.domain] },
  ]

  mail_records = concat(
    [
      # Inbound: SES receives for the whole mail domain.
      { key = "mail-mx", zone = "mail", name = var.mail_domain, type = "MX", ttl = 300, values = ["10 inbound-smtp.${var.region}.amazonaws.com"] },
      { key = "mail-spf", zone = "mail", name = var.mail_domain, type = "TXT", ttl = 300, values = ["v=spf1 include:amazonses.com -all"] },
      { key = "mail-dmarc", zone = "mail", name = "_dmarc.${var.mail_domain}", type = "TXT", ttl = 300, values = [var.dmarc_policy] },
      # Custom MAIL FROM: bounces come back to SES, and SPF aligns on bounce.<mail_domain>.
      { key = "mailfrom-mx", zone = "mail", name = local.mail_from_domain, type = "MX", ttl = 300, values = ["10 feedback-smtp.${var.region}.amazonses.com"] },
      { key = "mailfrom-spf", zone = "mail", name = local.mail_from_domain, type = "TXT", ttl = 300, values = ["v=spf1 include:amazonses.com -all"] },
    ],
    # Easy DKIM: always three CNAMEs.
    [for i in range(3) : {
      key    = "mail-dkim-${i}"
      zone   = "mail"
      name   = "${aws_sesv2_email_identity.mail.dkim_signing_attributes[0].tokens[i]}._domainkey.${var.mail_domain}"
      type   = "CNAME"
      ttl    = 1800
      values = ["${aws_sesv2_email_identity.mail.dkim_signing_attributes[0].tokens[i]}.dkim.amazonses.com"]
    }],
  )

  # Customer email from notify.<domain>: SPF, DMARC, custom MAIL FROM and DKIM, all in the brand zone.
  notify_records = concat(
    [
      { key = "notify-spf", zone = "web", name = local.notify_domain, type = "TXT", ttl = 300, values = ["v=spf1 include:amazonses.com -all"] },
      { key = "notify-dmarc", zone = "web", name = "_dmarc.${local.notify_domain}", type = "TXT", ttl = 300, values = [var.dmarc_policy] },
      { key = "notify-mailfrom-mx", zone = "web", name = local.notify_mail_from_domain, type = "MX", ttl = 300, values = ["10 feedback-smtp.${var.region}.amazonses.com"] },
      { key = "notify-mailfrom-spf", zone = "web", name = local.notify_mail_from_domain, type = "TXT", ttl = 300, values = ["v=spf1 include:amazonses.com -all"] },
    ],
    [for i in range(3) : {
      key    = "notify-dkim-${i}"
      zone   = "web"
      name   = "${aws_sesv2_email_identity.notify.dkim_signing_attributes[0].tokens[i]}._domainkey.${local.notify_domain}"
      type   = "CNAME"
      ttl    = 1800
      values = ["${aws_sesv2_email_identity.notify.dkim_signing_attributes[0].tokens[i]}.dkim.amazonses.com"]
    }],
  )

  route53_records = concat(
    [for r in local.notify_records : r if var.route53_zone_id != ""],
    [for r in local.web_records : r if var.route53_zone_id != ""],
    [for r in local.mail_records : r if var.mail_route53_zone_id != ""],
  )
}

resource "aws_route53_record" "this" {
  # Static keys: names are not known at plan time (DKIM tokens), keys must be.
  for_each = { for r in local.route53_records : r.key => r }

  zone_id = each.value.zone == "web" ? var.route53_zone_id : var.mail_route53_zone_id
  name    = each.value.name
  type    = each.value.type
  ttl     = each.value.ttl
  records = each.value.values
}
