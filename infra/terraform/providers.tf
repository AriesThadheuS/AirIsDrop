terraform {
  required_version = ">= 1.6.0"

  required_providers {
    # Render provider — manages Web Services, environment groups, and deploys
    render = {
      source  = "render-oss/render"
      version = "~> 1.3"
    }
    # Random used for generating stable resource name suffixes
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }

  # Remote state: GitHub Actions writes state to an S3-compatible backend.
  # For local development, comment this block out and use local state.
  # State is NEVER committed to git (see infra/terraform/.gitignore).
  backend "s3" {
    # All values injected at `terraform init` time via -backend-config flags
    # or via TF_BACKEND_* environment variables — never hardcoded here.
    # Example init command (secrets from CI env):
    #   terraform init \
    #     -backend-config="bucket=$TF_BACKEND_BUCKET" \
    #     -backend-config="key=airisdrop/prod/terraform.tfstate" \
    #     -backend-config="region=$TF_BACKEND_REGION" \
    #     -backend-config="access_key=$AWS_ACCESS_KEY_ID" \
    #     -backend-config="secret_key=$AWS_SECRET_ACCESS_KEY"
    #
    # For Render-only deployments without S3, switch to the local backend:
    #   backend "local" {}
    bucket = "REPLACE_AT_INIT_TIME"
    key    = "airisdrop/prod/terraform.tfstate"
    region = "us-east-1"
  }
}

provider "render" {
  # API key read from TF_VAR_render_api_key env var or terraform.tfvars
  # (terraform.tfvars is gitignored — see .gitignore)
  api_key = var.render_api_key
  # owner_id is your Render workspace/team ID (not secret — just an ID)
  owner_id = var.render_owner_id
}
