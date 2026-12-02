# ============================================================
# AirIsDrop — Terraform Outputs
# Used by: Ansible (health check URL), CI/CD (post-deploy verify)
# ============================================================

output "render_service_id" {
  description = "Render Web Service ID (used for API calls and manual operations)"
  value       = render_web_service.airisdrop_api.id
}

output "render_service_url" {
  description = "Live URL of the deployed Render service"
  value       = render_web_service.airisdrop_api.url
}

output "render_health_url" {
  description = "Full health check endpoint URL"
  value       = "${render_web_service.airisdrop_api.url}/api/health"
}

output "render_deploy_hook" {
  description = "Render deploy hook URL — not available via Terraform provider v1.9; configure manually in Render dashboard"
  value       = "Configure via Render Dashboard → Settings → Deploy Hook"
  # Note: deploy_hook is not exposed by render-oss/render provider v1.9.x
  # To trigger manual redeploys: use Render API POST /v1/services/{id}/deploys
}

output "deployment_summary" {
  description = "Human-readable deployment summary"
  value = {
    service_name   = var.render_service_name
    region         = var.render_region
    plan           = var.render_plan
    branch         = var.render_branch
    health_check   = "${render_web_service.airisdrop_api.url}/api/health"
    firebase_app   = "https://airisdrop.web.app"
  }
}
