# services/vishwakarma/terraform/main.tf
# Nisha Platform — Client VM Provisioning
# Stack: OCI VM + Nextcloud + Pi-hole + Tailscale + optional: Vaultwarden, n8n, Uptime Kuma

terraform {
  required_version = ">= 1.5"
  required_providers {
    oci    = { source = "oracle/oci", version = "~> 5.0" }
    tls    = { source = "hashicorp/tls", version = "~> 4.0" }
    random = { source = "hashicorp/random", version = "~> 3.0" }
  }
  # cloud {
  #   organization = "d-cloud"
  #   workspaces { name = "client-provisioning" }
  # }
}

provider "oci" {
  tenancy_ocid = var.tenancy_ocid
  user_ocid    = var.user_ocid
  fingerprint  = var.fingerprint
  private_key  = var.private_key
  region       = var.region != "" ? var.region : "ap-hyderabad-1"
}

# ─── Variables ────────────────────────────────────────────────────────────────

variable "tenancy_ocid" { type = string }
variable "user_ocid" { type = string }

variable "fingerprint" {
  type      = string
  sensitive = true
}

variable "private_key" {
  type        = string
  sensitive   = true
  description = "OCI API private key PEM content"
}

variable "region" {
  type        = string
  default     = "ap-hyderabad-1"
  description = "Primary OCI region for deployment"
}

variable "additional_regions" {
  type        = list(string)
  default     = []
  description = "Additional OCI regions for multi-region deployments"
}

variable "preferred_ad_index" {
  type        = number
  default     = 0
  description = "Availability domain index (0=AD-1, 1=AD-2, 2=AD-3). Auto-retried by workflow."
}

variable "compartment_ocid" {
  type    = string
  default = ""
}

variable "client_name" {
  type        = string
  description = "Client identifier — used as resource name prefix"
}

variable "project_name" {
  type        = string
  default     = ""
  description = "Auto-generated project name from naming convention (e.g. pcloud-deepakshar-a3f2). Falls back to client_name."
}

variable "use_case_id" {
  type        = string
  default     = "personal-cloud"
  description = "Use case stack selected by the client (e.g. personal-cloud, small-business, ai-automation)"
}

variable "shape" {
  type    = string
  default = "VM.Standard.E2.1.Micro"
}

variable "volume_size" {
  type    = number
  default = 150
}

variable "nextcloud_admin_password" {
  type        = string
  sensitive   = true
  default     = ""
  description = "Nextcloud admin password. Auto-generated if empty."
}

variable "nextcloud_admin_email" { type = string }

variable "nextcloud_version" {
  type    = string
  default = "28"
}

variable "pihole_admin_password" {
  type        = string
  sensitive   = true
  default     = ""
  description = "Pi-hole admin password. Auto-generated if empty."
}

variable "vaultwarden_admin_token" {
  type        = string
  sensitive   = true
  default     = ""
  description = "Vaultwarden admin token. Auto-generated if empty."
}

variable "n8n_password" {
  type        = string
  sensitive   = true
  default     = ""
  description = "n8n admin password. Auto-generated if empty."
}

# ── Service install flags ─────────────────────────────────────────────────────
# These are set by the provision workflow based on the client's selected services.
# All default to false — only installed when explicitly requested.

variable "install_nextcloud" {
  type        = bool
  default     = true
  description = "Install Nextcloud (default: true for backward compatibility)"
}

variable "install_pihole" {
  type        = bool
  default     = false
  description = "Install Pi-hole network ad blocker"
}

variable "install_tailscale" {
  type        = bool
  default     = false
  description = "Install Tailscale for remote access"
}

variable "install_vaultwarden" {
  type        = bool
  default     = false
  description = "Install Vaultwarden password manager (Bitwarden-compatible)"
}

variable "install_n8n" {
  type        = bool
  default     = false
  description = "Install n8n workflow automation"
}

variable "install_uptime_kuma" {
  type        = bool
  default     = false
  description = "Install Uptime Kuma monitoring dashboard"
}

# ── Infrastructure keys ───────────────────────────────────────────────────────

variable "tailscale_auth_key" {
  type      = string
  sensitive = true
  default   = ""
}

variable "telegram_bot_token" {
  type      = string
  sensitive = true
  default   = ""
}

variable "telegram_chat_id" {
  type    = string
  default = ""
}

# ─── Locals ───────────────────────────────────────────────────────────────────

locals {
  pihole_password      = var.pihole_admin_password != "" ? var.pihole_admin_password : random_password.pihole_admin.result
  nextcloud_password   = var.nextcloud_admin_password != "" ? var.nextcloud_admin_password : random_password.nextcloud_admin.result
  vaultwarden_password = var.vaultwarden_admin_token != "" ? var.vaultwarden_admin_token : random_password.vaultwarden_admin.result
  n8n_password         = var.n8n_password != "" ? var.n8n_password : random_password.n8n_admin.result
  compartment_id       = var.compartment_ocid != "" ? var.compartment_ocid : var.tenancy_ocid
  effective_name       = var.project_name != "" ? var.project_name : var.client_name

  ad_count = length(data.oci_identity_availability_domains.ads.availability_domains)
  ad_index = var.preferred_ad_index < local.ad_count ? var.preferred_ad_index : 0
  ad_name  = data.oci_identity_availability_domains.ads.availability_domains[local.ad_index].name

  cloud_init_template = templatefile("${path.module}/cloud-init-nextcloud.sh", {
    client_name              = local.effective_name
    nextcloud_admin_password = local.nextcloud_password
    nextcloud_admin_email    = var.nextcloud_admin_email
    nextcloud_version        = var.nextcloud_version
    timezone                 = "Asia/Kolkata"
    tailscale_auth_key       = var.tailscale_auth_key
    telegram_bot_token       = var.telegram_bot_token
    telegram_chat_id         = var.telegram_chat_id
    install_nextcloud        = var.install_nextcloud
    install_pihole           = var.install_pihole
    install_tailscale        = var.install_tailscale
    install_vaultwarden      = var.install_vaultwarden
    install_n8n              = var.install_n8n
    install_uptime_kuma      = var.install_uptime_kuma
    use_case_id              = var.use_case_id
    pihole_admin_password    = local.pihole_password
    vaultwarden_admin_token  = local.vaultwarden_password
    n8n_password             = local.n8n_password
    PIHOLE_PASSWORD          = local.pihole_password
    VAULTWARDEN_ADMIN_TOKEN  = local.vaultwarden_password
    N8N_PASSWORD             = local.n8n_password
    TAILSCALE_AUTH_KEY       = var.tailscale_auth_key
    CLIENT_NAME              = local.effective_name
    PUBLIC_IP                = "0.0.0.0"
  })
}

# ─── Data Sources ─────────────────────────────────────────────────────────────

data "oci_identity_availability_domains" "ads" {
  compartment_id = local.compartment_id
}

data "oci_core_images" "ubuntu" {
  compartment_id           = local.compartment_id
  operating_system         = "Canonical Ubuntu"
  operating_system_version = "22.04"
  shape                    = var.shape
  sort_by                  = "TIMECREATED"
  sort_order               = "DESC"
}

# ─── Networking ───────────────────────────────────────────────────────────────

resource "oci_core_vcn" "main" {
  compartment_id = local.compartment_id
  display_name   = "${local.effective_name}-vcn"
  cidr_block     = "10.0.0.0/16"
  dns_label      = substr(replace(local.effective_name, "-", ""), 0, 15)
}

resource "oci_core_internet_gateway" "igw" {
  compartment_id = local.compartment_id
  vcn_id         = oci_core_vcn.main.id
  display_name   = "${local.effective_name}-igw"
  enabled        = true
}

resource "oci_core_route_table" "public" {
  compartment_id = local.compartment_id
  vcn_id         = oci_core_vcn.main.id
  display_name   = "${local.effective_name}-rt"
  route_rules {
    destination       = "0.0.0.0/0"
    network_entity_id = oci_core_internet_gateway.igw.id
  }
}

resource "oci_core_security_list" "main" {
  compartment_id = local.compartment_id
  vcn_id         = oci_core_vcn.main.id
  display_name   = "${local.effective_name}-sl"

  egress_security_rules {
    destination = "0.0.0.0/0"
    protocol    = "all"
  }

  ingress_security_rules {
    protocol = "6"
    source   = "0.0.0.0/0"
    tcp_options {
      min = 22
      max = 22
    }
  }
  ingress_security_rules {
    protocol = "6"
    source   = "0.0.0.0/0"
    tcp_options {
      min = 80
      max = 80
    }
  }
  ingress_security_rules {
    protocol = "6"
    source   = "0.0.0.0/0"
    tcp_options {
      min = 443
      max = 443
    }
  }
  # Pi-hole DNS
  ingress_security_rules {
    protocol = "17"
    source   = "0.0.0.0/0"
    udp_options {
      min = 53
      max = 53
    }
  }
  ingress_security_rules {
    protocol = "6"
    source   = "0.0.0.0/0"
    tcp_options {
      min = 53
      max = 53
    }
  }
  # Tailscale
  ingress_security_rules {
    protocol = "17"
    source   = "0.0.0.0/0"
    udp_options {
      min = 41641
      max = 41641
    }
  }
  # n8n
  ingress_security_rules {
    protocol = "6"
    source   = "0.0.0.0/0"
    tcp_options {
      min = 5678
      max = 5678
    }
  }
  # Uptime Kuma
  ingress_security_rules {
    protocol = "6"
    source   = "0.0.0.0/0"
    tcp_options {
      min = 3001
      max = 3001
    }
  }
}

resource "oci_core_subnet" "public" {
  compartment_id      = local.compartment_id
  vcn_id              = oci_core_vcn.main.id
  display_name        = "${local.effective_name}-subnet"
  cidr_block          = "10.0.1.0/24"
  availability_domain = local.ad_name
  route_table_id      = oci_core_route_table.public.id
  security_list_ids   = [oci_core_security_list.main.id]
  dns_label           = "public"
}

# ─── SSH Key ──────────────────────────────────────────────────────────────────

resource "tls_private_key" "ssh" {
  algorithm = "RSA"
  rsa_bits  = 4096
}

# ─── Block Storage ────────────────────────────────────────────────────────────

resource "oci_core_volume" "data" {
  compartment_id      = local.compartment_id
  availability_domain = local.ad_name
  display_name        = "${local.effective_name}-data-volume"
  size_in_gbs         = var.volume_size
  freeform_tags = {
    client     = local.effective_name
    use_case   = var.use_case_id
    managed_by = "nisha-platform"
  }
}

resource "oci_core_volume_backup_policy" "monthly" {
  compartment_id = local.compartment_id
  display_name   = "${local.effective_name}-monthly-backup"
  schedules {
    backup_type       = "INCREMENTAL"
    period            = "ONE_MONTH"
    retention_seconds = 5184000
    time_zone         = "REGIONAL_DATA_CENTER_TIME"
    day_of_month      = 1
    hour_of_day       = 0
  }
}

resource "oci_core_volume_backup_policy_assignment" "data" {
  asset_id  = oci_core_volume.data.id
  policy_id = oci_core_volume_backup_policy.monthly.id
}

# ─── Compute Instance ─────────────────────────────────────────────────────────

resource "random_password" "pihole_admin" {
  length  = 16
  special = false
}

resource "random_password" "nextcloud_admin" {
  length  = 16
  special = false
}

resource "random_password" "vaultwarden_admin" {
  length  = 32
  special = true
}

resource "random_password" "n8n_admin" {
  length  = 16
  special = false
}

resource "oci_core_instance" "vm" {
  compartment_id      = local.compartment_id
  availability_domain = local.ad_name
  display_name        = "${local.effective_name}-vm"
  shape               = var.shape

  source_details {
    source_type = "image"
    source_id   = data.oci_core_images.ubuntu.images[0].id
  }

  create_vnic_details {
    subnet_id        = oci_core_subnet.public.id
    assign_public_ip = true
    display_name     = "${local.effective_name}-vnic"
  }

  metadata = {
    ssh_authorized_keys = tls_private_key.ssh.public_key_openssh
    user_data           = base64encode(local.cloud_init_template)
  }

  freeform_tags = {
    client     = local.effective_name
    use_case   = var.use_case_id
    managed_by = "nisha-platform"
  }

  depends_on = [oci_core_volume.data]
}

resource "oci_core_volume_attachment" "data" {
  attachment_type = "paravirtualized"
  instance_id     = oci_core_instance.vm.id
  volume_id       = oci_core_volume.data.id
  display_name    = "${local.effective_name}-data-attachment"
  is_read_only    = false
}

# ─── Outputs ─────────────────────────────────────────────────────────────────

output "public_ip" {
  value       = oci_core_instance.vm.public_ip
  description = "VM public IP"
}

output "instance_id" {
  value = oci_core_instance.vm.id
}

output "ssh_private_key" {
  value     = tls_private_key.ssh.private_key_pem
  sensitive = true
}

output "nextcloud_url" {
  value = "https://${local.effective_name}.${oci_core_instance.vm.public_ip}.nip.io"
}

output "nextcloud_admin_user" {
  value = "admin"
}

output "nextcloud_admin_password" {
  value     = local.nextcloud_password
  sensitive = true
}

output "pihole_admin_url" {
  value = "http://${oci_core_instance.vm.public_ip}/admin"
}

output "pihole_admin_password" {
  value     = local.pihole_password
  sensitive = true
}

output "dns_server_ip" {
  value = oci_core_instance.vm.public_ip
}

output "tailscale_hostname" {
  value = "${local.effective_name}-server"
}

output "domain" {
  value = "${local.effective_name}.${oci_core_instance.vm.public_ip}.nip.io"
}

output "data_volume_id" {
  value = oci_core_volume.data.id
}

output "project_name" {
  value = local.effective_name
}

output "vaultwarden_url" {
  value = "https://${local.effective_name}.${oci_core_instance.vm.public_ip}.nip.io/vault"
}

output "vaultwarden_admin_token" {
  value     = local.vaultwarden_password
  sensitive = true
}

output "n8n_url" {
  value = "https://${local.effective_name}.${oci_core_instance.vm.public_ip}.nip.io/n8n"
}

output "n8n_password" {
  value     = local.n8n_password
  sensitive = true
}

output "use_case_id" {
  value = var.use_case_id
}

# ─── Multi-Region Replica Deployment ───────────────────────────────────────────
# Uncomment to enable multi-region support
# module "replica" {
#   source = "./modules/multi-region"
#   count = length(var.additional_regions) > 0 ? 1 : 0
#   tenancy_ocid       = var.tenancy_ocid
#   user_ocid          = var.user_ocid
#   fingerprint        = var.fingerprint
#   private_key        = var.private_key
#   additional_region  = var.additional_regions[0]
#   compartment_ocid   = local.compartment_id
#   client_name        = local.effective_name
#   primary_region     = var.region
#   shape              = var.shape
# }
