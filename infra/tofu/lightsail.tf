# One Lightsail instance runs the whole stack (docker-compose.prod.yml). Static IP and firewall come with it.

resource "aws_lightsail_key_pair" "deploy" {
  count      = var.ssh_public_key == "" ? 0 : 1
  name       = "${var.name}-deploy"
  public_key = var.ssh_public_key
}

resource "aws_lightsail_instance" "server" {
  name              = "${var.name}-1"
  availability_zone = "${var.region}a"
  blueprint_id      = var.instance_blueprint_id
  bundle_id         = var.instance_bundle_id
  key_pair_name     = var.ssh_public_key == "" ? null : aws_lightsail_key_pair.deploy[0].name
  # Lightsail prepends its own setup and runs the result with /bin/sh (dash), so hand our script to bash explicitly.
  user_data = "bash -s <<'SEPIA_BOOTSTRAP'\n${file("${path.module}/../../deploy/bootstrap.sh")}\nSEPIA_BOOTSTRAP\n"

  dynamic "add_on" {
    for_each = var.auto_snapshots ? [1] : []
    content {
      type          = "AutoSnapshot"
      snapshot_time = "06:00"
      status        = "Enabled"
    }
  }

  lifecycle {
    # The database lives on this instance's disk. Editing bootstrap.sh must never replace it, and OpenTofu refuses
    # any plan that would destroy it (a bundle change does: resize through a snapshot instead, see docs/deploy.md "Growing past one server").
    ignore_changes  = [user_data, blueprint_id]
    prevent_destroy = true
  }
}

resource "aws_lightsail_static_ip" "server" {
  name = "${var.name}-ip"
}

resource "aws_lightsail_static_ip_attachment" "server" {
  static_ip_name = aws_lightsail_static_ip.server.name
  instance_name  = aws_lightsail_instance.server.name
}

# Replaces Lightsail's default rules: only SSH, HTTP and HTTPS (TCP + UDP for HTTP/3).
resource "aws_lightsail_instance_public_ports" "server" {
  instance_name = aws_lightsail_instance.server.name

  port_info {
    protocol  = "tcp"
    from_port = 22
    to_port   = 22
    cidrs     = var.ssh_allowed_cidrs
  }

  port_info {
    protocol  = "tcp"
    from_port = 80
    to_port   = 80
  }

  port_info {
    protocol  = "tcp"
    from_port = 443
    to_port   = 443
  }

  port_info {
    protocol  = "udp"
    from_port = 443
    to_port   = 443
  }
}
