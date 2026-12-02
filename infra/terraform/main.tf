# ============================================================
# AirIsDrop — Terraform Main Configuration
# Provider: render-oss/render v1.9.1
# ============================================================
#
# render_web_service schema (v1.9.x):
#   top-level attrs: name, plan, region, start_command,
#                    health_check_path, env_vars (map)
#   runtime_source block → native_runtime → {repo_url, branch,
#                           build_command, runtime, auto_deploy}
#
# Usage:
#   terraform init -backend=false
#   terraform validate
#   terraform plan   -var-file=terraform.tfvars
#   terraform apply  -var-file=terraform.tfvars
# ============================================================

resource "render_web_service" "airisdrop_api" {
  name          = var.render_service_name
  plan          = var.render_plan
  region        = var.render_region
  start_command = "node server/server.js"

  health_check_path = "/api/health"

  # Runtime source — native Node.js from GitHub
  runtime_source = {
    native_runtime = {
      repo_url      = "https://github.com/AriesThadheus/AirIsDrop"
      branch        = var.render_branch
      build_command = "npm install --omit=dev"
      runtime       = "node"
      auto_deploy   = true
    }
  }

  # Environment variables (map of key → {value})
  env_vars = {
    NODE_ENV                        = { value = var.node_env }
    CORS_ORIGIN                     = { value = var.cors_origin }
    DB_HOST                         = { value = var.db_host }
    DB_PORT                         = { value = var.db_port }
    DB_USER                         = { value = var.db_user }
    DB_PASSWORD                     = { value = var.db_password }
    DB_NAME                         = { value = var.db_name }
    DB_SSL                          = { value = var.db_ssl }
    JWT_SECRET                      = { value = var.jwt_secret }
    JWT_REFRESH_SECRET              = { value = var.jwt_refresh_secret }
    FIREBASE_PROJECT_ID             = { value = var.firebase_project_id }
    FIREBASE_SERVICE_ACCOUNT_BASE64 = { value = var.firebase_service_account_base64 }
  }
}
