terraform {
  required_version = ">= 1.0"
  required_providers {
    oci = {
      source  = "oracle/oci"
      version = "~> 6.0"
    }
  }
  backend "local" {}
}

provider "oci" {
  region              = var.region
  tenancy_ocid       = var.tenancy_ocid
  user_ocid          = var.user_ocid
  fingerprint        = var.fingerprint
  private_key_path    = var.private_key_path
  private_key_password = var.private_key_password
}

module "docker_host" {
  source = "../../modules/docker_host"

  compartment_ocid    = var.compartment_ocid
  instance_name     = var.instance_name
  instance_shape   = var.instance_shape

  availability_domain = var.availability_domain
  os_version      = var.os_version

  ocpus              = var.ocpus
  memory_in_gbs       = var.memory_in_gbs
  boot_volume_size_in_gbs = var.boot_volume_size_in_gbs

  subnet_ocid        = var.subnet_ocid
  vcn_ocid          = var.vcn_ocid
  nsg_ocid          = var.nsg_ocid

  ssh_public_key     = var.ssh_public_key
  private_ip_address = var.private_ip_address
  assign_public_ip  = var.assign_public_ip

  docker_port       = var.docker_port
  allowed_cidr_blocks = var.allowed_cidr_blocks
}

variable "region" {
  description = "OCI region (e.g., ap-hyderabad-1)"
  type        = string
  default     = "ap-hyderabad-1"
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
  description = "Path to private key file"
  type        = string
}

variable "private_key_password" {
  description = "Private key password (optional)"
  type        = string
  default     = ""
  sensitive  = true
}

variable "compartment_ocid" {
  description = "OCI compartment OCID"
  type        = string
}

variable "instance_name" {
  description = "Name for the Docker host instance"
  type        = string
  default     = "docker-host"
}

variable "instance_shape" {
  description = "Instance shape (e.g., VM.Standard.E4.Flex)"
  type        = string
  default     = "VM.Standard.E4.Flex"
}

variable "availability_domain" {
  description = "Availability domain number"
  type        = number
  default    = 1
}

variable "os_version" {
  description = "Operating system version"
  type        = string
  default     = "9"
}

variable "ocpus" {
  description = "Number of OCPUs"
  type        = number
  default     = 2
}

variable "memory_in_gbs" {
  description = "Memory in GBs"
  type        = number
  default     = 4
}

variable "boot_volume_size_in_gbs" {
  description = "Boot volume size in GBs"
  type        = number
  default     = 50
}

variable "subnet_ocid" {
  description = "OCI subnet OCID"
  type        = string
}

variable "vcn_ocid" {
  description = "OCI VCN OCID for security list (optional)"
  type        = string
  default     = ""
}

variable "nsg_ocid" {
  description = "Network security group OCID (optional)"
  type        = string
  default     = ""
}

variable "ssh_public_key" {
  description = "SSH public key for access"
  type        = string
}

variable "private_ip_address" {
  description = "Private IP address (optional)"
  type        = string
  default     = ""
}

variable "assign_public_ip" {
  description = "Assign public IP address"
  type        = bool
  default     = true
}

variable "docker_port" {
  description = "Docker API port (2375 unencrypted, 2376 TLS)"
  type        = number
  default     = 2375
}

variable "allowed_cidr_blocks" {
  description = "CIDR blocks allowed to access Docker port"
  type        = list(string)
  default    = ["0.0.0.0/0"]
}

output "docker_host_public_ip" {
  description = "Public IP of the Docker host"
  value       = module.docker_host.public_ip
}

output "docker_host_private_ip" {
  description = "Private IP of the Docker host"
  value       = module.docker_host.instance_ip
}

output "instance_id" {
  description = "Instance OCID"
  value       = module.docker_host.instance_id
}

output "docker_endpoint" {
  description = "Docker API endpoint"
  value       = module.docker_host.docker_endpoint
}