# Minimal network for an A1 Flex instance — VCN, internet gateway, route
# table, public subnet and an NSG open on 22/8080. The vm_a1_flex module only
# needs a public subnet with those ports; this stack is the "no network yet"
# path (e.g. a fresh Mumbai compartment) that produces that subnet_ocid.
#
# Not yet terraform-validated locally (no terraform binary in the dev box) —
# first run is the validation: terraform init && terraform validate && plan.

terraform {
  required_version = ">= 1.0"
  required_providers {
    oci = {
      source  = "oracle/oci"
      version = "~> 5.0"
    }
  }
}

provider "oci" {
  tenancy_ocid     = var.tenancy_ocid
  user_ocid        = var.user_ocid
  fingerprint      = var.fingerprint
  private_key_path = var.private_key_path
  region           = var.region
}

resource "oci_core_vcn" "this" {
  compartment_id = var.compartment_ocid
  display_name   = var.vcn_name
  cidr_block     = var.vcn_cidr
  dns_label      = var.dns_label
}

resource "oci_core_internet_gateway" "this" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.this.id
  display_name   = "${var.vcn_name}-igw"
  enabled        = true
}

resource "oci_core_route_table" "public" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.this.id
  display_name   = "${var.vcn_name}-public-rt"

  route_rules {
    destination       = "0.0.0.0/0"
    destination_type  = "CIDR_BLOCK"
    network_entity_id = oci_core_internet_gateway.this.id
  }
}

resource "oci_core_subnet" "public" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.this.id
  cidr_block     = var.subnet_cidr
  dns_label      = var.dns_label
  route_table_id = oci_core_route_table.public.id
  # Public subnet: instances can take a public IP directly.
  prohibit_public_ip_on_vnic = false
}

resource "oci_core_network_security_group" "this" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.this.id
  display_name   = "${var.vcn_name}-nsg"
}

resource "oci_core_network_security_group_security_rule" "ssh" {
  network_security_group_id = oci_core_network_security_group.this.id
  direction                 = "INGRESS"
  protocol                  = "6" # TCP
  source                    = var.admin_cidr
  source_type               = "CIDR_BLOCK"
  tcp_options {
    destination_port_range {
      min = 22
      max = 22
    }
  }
}

resource "oci_core_network_security_group_security_rule" "http" {
  network_security_group_id = oci_core_network_security_group.this.id
  direction                 = "INGRESS"
  protocol                  = "6"
  source                    = "0.0.0.0/0"
  source_type               = "CIDR_BLOCK"
  tcp_options {
    destination_port_range {
      min = 8080
      max = 8080
    }
  }
}

output "vcn_ocid" {
  description = "Pass to vm_a1_flex as var.vcn_ocid (optional)."
  value       = oci_core_vcn.this.id
}

output "subnet_ocid" {
  description = "Pass to vm_a1_flex as var.subnet_ocid."
  value       = oci_core_subnet.public.id
}

output "nsg_ocid" {
  description = "Pass to vm_a1_flex as var.nsg_ocid (optional)."
  value       = oci_core_network_security_group.this.id
}

variable "tenancy_ocid" {
  description = "OCI tenancy OCID"
  type        = string
}

variable "user_ocid" {
  description = "OCI user OCID"
  type        = string
}

variable "fingerprint" {
  description = "API key fingerprint"
  type        = string
}

variable "private_key_path" {
  description = "Path to the OCI API signing key PEM"
  type        = string
}

variable "region" {
  description = "Region to build the network in"
  type        = string
}

variable "compartment_ocid" {
  description = "Compartment that owns the network"
  type        = string
}

variable "vcn_name" {
  description = "Display name for the VCN"
  type        = string
  default     = "vishwakarma-vcn"
}

variable "vcn_cidr" {
  description = "VCN address space"
  type        = string
  default     = "10.0.0.0/16"
}

variable "subnet_cidr" {
  description = "Public subnet address space (inside the VCN)"
  type        = string
  default     = "10.0.1.0/24"
}

variable "dns_label" {
  description = "Short DNS label (<=15 chars, letters and digits only)"
  type        = string
  default     = "vishwakarma"
}

variable "admin_cidr" {
  description = "CIDR allowed to SSH in — narrow this to your office/home IP"
  type        = string
  default     = "0.0.0.0/0"
}
