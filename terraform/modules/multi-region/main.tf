# Multi-Region OCI Support Module
# For use as a child module - call from main.tf with: module "replica" { source = "./modules/multi-region" }

# ─── Variables ──────────────────────────────────────────────────────────────────

variable "tenancy_ocid" {
  type        = string
  description = "OCI tenancy OCID"
}

variable "user_ocid" {
  type        = string
  description = "OCI user OCID"
}

variable "fingerprint" {
  type        = string
  description = "API key fingerprint"
}

variable "private_key" {
  type        = string
  description = "API private key"
}

variable "additional_region" {
  type        = string
  description = "Additional OCI region for replica deployment"
}

variable "compartment_ocid" {
  type        = string
  description = "OCI compartment OCID"
}

variable "client_name" {
  type        = string
  description = "Client identifier"
}

variable "primary_region" {
  type        = string
  description = "Primary OCI region"
}

variable "shape" {
  type    = string
  default = "VM.Standard.E2.1.Micro"
}

# ─── Data Sources ───────────────────────────────────────────────────────────────

data "oci_identity_availability_domains" "ads" {
  provider       = oci.additional
  compartment_id = var.compartment_ocid
}

data "oci_core_images" "ubuntu" {
  provider                 = oci.additional
  compartment_id           = var.compartment_ocid
  operating_system         = "Canonical Ubuntu"
  operating_system_version = "22.04"
  shape                    = var.shape
  sort_by                  = "TIMECREATED"
  sort_order               = "DESC"
}

# ─── Replica Instance in Additional Region ───────────────────────────────────────

resource "oci_core_instance" "replica" {
  provider            = oci.additional
  compartment_id      = var.compartment_ocid
  availability_domain = data.oci_identity_availability_domains.ads.availability_domains[0].name
  display_name        = "${var.client_name}-replica-${var.additional_region}"
  shape               = var.shape

  source_details {
    source_type = "image"
    source_id   = data.oci_core_images.ubuntu.images[0].id
  }

  create_vnic_details {
    assign_public_ip = true
    display_name     = "${var.client_name}-replica-vnic"
  }

  metadata = {
    user_data = base64encode("#cloud-config\nruncmd:\n  - echo 'Replica instance in ${var.additional_region}'\n")
  }

  freeform_tags = {
    client         = var.client_name
    primary_region = var.primary_region
    managed_by     = "nisha-platform"
  }
}

# ─── Outputs ───────────────────────────────────────────────────────────────────

output "replica_public_ip" {
  value       = oci_core_instance.replica.public_ip
  description = "Replica instance public IP"
}

output "replica_instance_id" {
  value = oci_core_instance.replica.id
}

output "replica_region" {
  value = var.additional_region
}

output "replica_hostname" {
  value = "${var.client_name}-replica"
}
