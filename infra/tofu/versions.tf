terraform {
  required_version = ">= 1.13.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "6.10.0"
    }
  }

  # Remote state in your own AWS account, in the bucket scripts/bootstrap-tofu-state.sh creates once. S3-native
  # locking (use_lockfile), no DynamoDB. The state holds the app's IAM secret keys, so it is also encrypted
  # client-side below.
  # The bucket is not named here: its name carries an account id, and every operator has their own. It comes from
  # backend.hcl (git-ignored; copy backend.hcl.example):  tofu init -backend-config=backend.hcl
  backend "s3" {
    key          = "prod/sepia.tfstate"
    region       = "us-east-1"
    encrypt      = true
    use_lockfile = true
  }

  # OpenTofu state and plan encryption. The passphrase only ever comes from the environment
  # (TF_VAR_state_passphrase, read from your password manager; docs/aws-setup.md).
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
