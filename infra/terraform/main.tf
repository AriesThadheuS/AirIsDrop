# ============================================================
# AirIsDrop — Terraform Main Configuration
# Manages the Render Web Service and its environment variables.
# ============================================================
#
# Architecture:
#   Firebase Hosting (static frontend) → Render Web Service (Node.js API)
#   → Aiven MySQL (external, managed separately)
#
# This configuration:
#   1. Declares the Render Web Service resource
#   2. Sets all non-secret and secret environment variables
#   3. Outputs the service URL for use by Ansible/CI
#
# Usage:
#   terraform init   (see providers.tf for backend-config flags)
#   terraform plan   -var-file=terraform.tfvars
#   terraform apply  -var-file=terraform.tfvars
# ============================================================

# Random suffix ensures resource names survive renames without collisions
resource "random_id" "service_suffix" {
  byte_length = 4
}

# ── Render Web Service ────────────────────────────────────────────────────────
resource "render_web_service" "airisdrop_api" {
  name   = var.render_service_name
  plan   = var.render_plan
  region = var.render_region

  # GitHub repository source
  git_source = {
    repo_url = "https://github.com/AriesThadheus/AirIsDrop"
    branch   = var.render_branch
  }

  runtime_source = {
    native_runtime = {
      auto_deploy    = true
      build_command  = "npm install --omit=dev"
      start_command  = "node server/server.js"
      runtime        = "node"
    }
  }

  # Health check — matches server/server.js /api/health route
  health_check_path = "/api/health"
}

# ── Environment Variable Group ────────────────────────────────────────────────
# Groups all env vars together so a single `terraform apply` syncs everything.
# Sensitive vars are marked sensitive=true in variables.tf — they will NOT
# appear in terraform plan output or state file in plaintext.
resource "render_env_var" "node_env" {
  service_id = render_web_service.airisdrop_api.id
  key        = "NODE_ENV"
  value      = var.node_env
}

resource "render_env_var" "cors_origin" {
  service_id = render_web_service.airisdrop_api.id
  key        = "CORS_ORIGIN"
  value      = var.cors_origin
}

resource "render_env_var" "db_host" {
  service_id = render_web_service.airisdrop_api.id
  key        = "DB_HOST"
  value      = var.db_host
}

resource "render_env_var" "db_port" {
  service_id = render_web_service.airisdrop_api.id
  key        = "DB_PORT"
  value      = var.db_port
}

resource "render_env_var" "db_user" {
  service_id = render_web_service.airisdrop_api.id
  key        = "DB_USER"
  value      = var.db_user
}

resource "render_env_var" "db_password" {
  service_id = render_web_service.airisdrop_api.id
  key        = "DB_PASSWORD"
  value      = var.db_password
}

resource "render_env_var" "db_name" {
  service_id = render_web_service.airisdrop_api.id
  key        = "DB_NAME"
  value      = var.db_name
}

resource "render_env_var" "db_ssl" {
  service_id = render_web_service.airisdrop_api.id
  key        = "DB_SSL"
  value      = var.db_ssl
}

resource "render_env_var" "jwt_secret" {
  service_id = render_web_service.airisdrop_api.id
  key        = "JWT_SECRET"
  value      = var.jwt_secret
}

resource "render_env_var" "jwt_refresh_secret" {
  service_id = render_web_service.airisdrop_api.id
  key        = "JWT_REFRESH_SECRET"
  value      = var.jwt_refresh_secret
}

# Firebase Admin SDK — prefer base64 bundle; fall back to individual fields
resource "render_env_var" "firebase_service_account_base64" {
  count      = var.firebase_service_account_base64 != "" ? 1 : 0
  service_id = render_web_service.airisdrop_api.id
  key        = "FIREBASE_SERVICE_ACCOUNT_BASE64"
  value      = var.firebase_service_account_base64
}

resource "render_env_var" "firebase_project_id" {
  count      = var.firebase_project_id != "" ? 1 : 0
  service_id = render_web_service.airisdrop_api.id
  key        = "FIREBASE_PROJECT_ID"
  value      = var.firebase_project_id
}

resource "render_env_var" "firebase_client_email" {
  count      = var.firebase_client_email != "" ? 1 : 0
  service_id = render_web_service.airisdrop_api.id
  key        = "FIREBASE_CLIENT_EMAIL"
  value      = var.firebase_client_email
}

resource "render_env_var" "firebase_private_key" {
  count      = var.firebase_private_key != "" ? 1 : 0
  service_id = render_web_service.airisdrop_api.id
  key        = "FIREBASE_PRIVATE_KEY"
  value      = var.firebase_private_key
}

resource "render_env_var" "payment_webhook_secret" {
  count      = var.payment_webhook_secret != "" ? 1 : 0
  service_id = render_web_service.airisdrop_api.id
  key        = "PAYMENT_WEBHOOK_SECRET"
  value      = var.payment_webhook_secret
}

# Optional Redis
resource "render_env_var" "redis_host" {
  count      = var.redis_host != "" ? 1 : 0
  service_id = render_web_service.airisdrop_api.id
  key        = "REDIS_HOST"
  value      = var.redis_host
}

resource "render_env_var" "redis_port" {
  count      = var.redis_host != "" ? 1 : 0
  service_id = render_web_service.airisdrop_api.id
  key        = "REDIS_PORT"
  value      = var.redis_port
}
