terraform {
  required_version = ">= 1.6.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "6.10.0"
    }
  }

  # State is local by default (terraform.tfstate holds the generated IAM secret keys: keep it private and backed up).
  # To share state, create an S3 bucket by hand and uncomment:
  # backend "s3" {
  #   bucket       = "brokerhub-tfstate-<account-id>"
  #   key          = "brokerhub/terraform.tfstate"
  #   region       = "us-east-1"
  #   use_lockfile = true
  #   encrypt      = true
  # }
}

provider "aws" {
  region = var.region

  default_tags {
    tags = {
      Project   = var.name
      ManagedBy = "terraform"
    }
  }
}

data "aws_caller_identity" "current" {}
