# ============================================================
# AirIsDrop — Terraform Variable Definitions
# ============================================================
# NEVER put secret values here. All sensitive variables are
# supplied via:
#   1. CI/CD: GitHub Actions secrets → TF_VAR_* env vars
#   2. Local: terraform.tfvars (gitignored)
#   3. Render dashboard: sync:false vars applied post-deploy
# ============================================================

# ── Render API credentials ────────────────────────────────────────────────────

variable "render_api_key" {
  description = "Render.com API key (from dashboard → Account Settings → API Keys)"
  type        = string
  sensitive   = true
}

variable "render_owner_id" {
  description = "Render workspace owner ID (visible in Render dashboard URL)"
  type        = string
  # Not sensitive — it's just an identifier
}

# ── Service configuration ─────────────────────────────────────────────────────

variable "render_service_name" {
  description = "Name of the Render Web Service"
  type        = string
  default     = "airisdrop-api"
}

variable "render_region" {
  description = "Render region to deploy to"
  type        = string
  default     = "oregon"
  validation {
    condition     = contains(["oregon", "frankfurt", "singapore", "ohio"], var.render_region)
    error_message = "Must be a valid Render region: oregon, frankfurt, singapore, ohio."
  }
}

variable "render_plan" {
  description = "Render service plan (free, starter, standard, pro)"
  type        = string
  default     = "free"
}

variable "render_branch" {
  description = "Git branch to auto-deploy from"
  type        = string
  default     = "main"
}

# ── Application environment (non-secret) ──────────────────────────────────────

variable "node_env" {
  description = "NODE_ENV value"
  type        = string
  default     = "production"
}

variable "cors_origin" {
  description = "Comma-separated CORS allowed origins"
  type        = string
  default     = "https://airisdrop.web.app,https://airdrop-e819e.web.app,https://airisdrop.firebaseapp.com"
}

variable "db_ssl" {
  description = "Enable SSL for database connection"
  type        = string
  default     = "true"
}

# ── Database credentials (sensitive) ─────────────────────────────────────────
# These are stored as Render environment variables (sync:false).
# Terraform sets them once; Render keeps them encrypted at rest.

variable "db_host" {
  description = "MySQL/Aiven database hostname"
  type        = string
  sensitive   = true
}

variable "db_port" {
  description = "MySQL database port"
  type        = string
  default     = "3306"
}

variable "db_user" {
  description = "MySQL database username"
  type        = string
  sensitive   = true
}

variable "db_password" {
  description = "MySQL database password"
  type        = string
  sensitive   = true
}

variable "db_name" {
  description = "MySQL database name"
  type        = string
  default     = "defaultdb"
}

# ── Application secrets (sensitive) ──────────────────────────────────────────

variable "jwt_secret" {
  description = "JWT signing secret (min 32 chars)"
  type        = string
  sensitive   = true
  validation {
    condition     = length(var.jwt_secret) >= 32
    error_message = "JWT_SECRET must be at least 32 characters."
  }
}

variable "jwt_refresh_secret" {
  description = "JWT refresh token signing secret (min 32 chars)"
  type        = string
  sensitive   = true
  validation {
    condition     = length(var.jwt_refresh_secret) >= 32
    error_message = "JWT_REFRESH_SECRET must be at least 32 characters."
  }
}

variable "firebase_service_account_base64" {
  description = "Base64-encoded Firebase Admin SDK service account JSON"
  type        = string
  sensitive   = true
  default     = ""
}

variable "firebase_project_id" {
  description = "Firebase project ID"
  type        = string
  default     = "airdrop-e819e"
}

variable "firebase_client_email" {
  description = "Firebase service account client email"
  type        = string
  sensitive   = true
  default     = ""
}

variable "firebase_private_key" {
  description = "Firebase service account private key (with literal \\n)"
  type        = string
  sensitive   = true
  default     = ""
}

variable "payment_webhook_secret" {
  description = "Payment webhook HMAC secret"
  type        = string
  sensitive   = true
  default     = ""
}

# ── Optional Redis ────────────────────────────────────────────────────────────

variable "redis_host" {
  description = "Redis hostname (optional — enables token blacklist + rate-limit sharing)"
  type        = string
  default     = ""
}

variable "redis_port" {
  description = "Redis port"
  type        = string
  default     = "6379"
}
