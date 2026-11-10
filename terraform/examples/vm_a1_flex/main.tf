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

module "a1_flex" {
  source = "../../modules/vm_a1_flex"

  compartment_ocid     = var.compartment_ocid
  instance_name       = var.instance_name
  availability_domain = var.availability_domain

  ocpus                 = var.ocpus
  memory_in_gbs         = var.memory_in_gbs
  boot_volume_size_in_gbs = var.boot_volume_size_in_gbs

  subnet_ocid          = var.subnet_ocid
  vcn_ocid             = var.vcn_ocid
  nsg_ocid             = var.nsg_ocid

  ssh_public_key       = var.ssh_public_key
  assign_public_ip     = var.assign_public_ip
  service_port         = var.service_port

  service_name         = var.service_name
  environment          = var.environment
}

# Provider-level variables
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
  description = "Path to private key file"
  type        = string
}

variable "region" {
  description = "OCI region (home region for Always Free)"
  type        = string
  default     = "ap-hyderabad-1"
}

# Module variables
variable "compartment_ocid" {
  description = "OCI compartment OCID"
  type        = string
}

variable "instance_name" {
  description = "Name for the A1 Flex instance"
  type        = string
  default     = "oradev-a1"
}

variable "availability_domain" {
  description = "Availability domain (e.g., GGWV:AP-HYDERABAD-1-AD-1)"
  type        = string
}

variable "ocpus" {
  description = "Number of OCPUs (1-2 for Always Free)"
  type        = number
  default     = 2
}

variable "memory_in_gbs" {
  description = "Memory in GBs (6-12 for Always Free)"
  type        = number
  default     = 12
}

variable "boot_volume_size_in_gbs" {
  description = "Boot volume size in GBs (min 50)"
  type        = number
  default     = 50
}

variable "subnet_ocid" {
  description = "Public subnet OCID (must allow TCP 22 & 8080)"
  type        = string
}

variable "vcn_ocid" {
  description = "VCN OCID for security list (optional)"
  type        = string
  default     = ""
}

variable "nsg_ocid" {
  description = "NSG OCID (optional)"
  type        = string
  default     = ""
}

variable "ssh_public_key" {
  description = "SSH public key"
  type        = string
}

variable "assign_public_ip" {
  description = "Assign public IP"
  type        = bool
  default     = true
}

variable "service_port" {
  description = "Service port"
  type        = number
  default     = 8080
}

variable "service_name" {
  description = "Service name for tagging"
  type        = string
  default     = "vm-a1-oci"
}

variable "environment" {
  description = "Environment tag"
  type        = string
  default     = "prod"
}

# Outputs
output "public_ip" {
  description = "Public IP of the A1 Flex instance"
  value       = module.a1_flex.public_ip
}

output "ssh_command" {
  description = "SSH command"
  value       = module.a1_flex.ssh_command
}

output "health_endpoint" {
  description = "Health check endpoint"
  value       = module.a1_flex.health_endpoint
}

output "instance_id" {
  description = "Instance OCID"
  value       = module.a1_flex.instance_id
}