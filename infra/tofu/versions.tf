terraform {
  required_version = ">= 1.13.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "6.10.0"
    }
  }

  # Remote state in the Sepia account, created once by scripts/bootstrap-tofu-state.sh. S3-native locking
  # (use_lockfile), no DynamoDB. The state holds the app's IAM secret keys, so it is also encrypted client-side below.
  backend "s3" {
    bucket       = "sepia-tofu-state-064401727110"
    key          = "prod/sepia.tfstate"
    region       = "us-east-1"
    encrypt      = true
    use_lockfile = true
  }

  # OpenTofu state and plan encryption. The passphrase only ever comes from the environment:
  #   export TF_VAR_state_passphrase="$(op read 'op://Private/Sepia OpenTofu state/password')"
  # It is never committed. Losing it means losing the state: the S3 copy is unreadable without it.
  encryption {
    key_provider "pbkdf2" "main" {
      passphrase = var.state_passphrase
    }
    method "aes_gcm" "main" {
      keys = key_provider.pbkdf2.main
    }
    state {
      method   = method.aes_gcm.main
      enforced = true
    }
    plan {
      method   = method.aes_gcm.main
      enforced = true
    }
  }
}

provider "aws" {
  region = var.region

  default_tags {
    tags = {
      Project   = var.name
      ManagedBy = "opentofu"
    }
  }
}

data "aws_caller_identity" "current" {}
