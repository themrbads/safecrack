terraform {
  required_version = ">= 1.6.0"

  required_providers {
    cloudflare = {
      source = "cloudflare/cloudflare"
      # Exact pin: v5 release notes list many breaking changes. Read them before moving.
      version = "5.30.0"
    }
  }
}

# The token comes from CLOUDFLARE_API_TOKEN in the environment. Never put it in a file here.
provider "cloudflare" {}
