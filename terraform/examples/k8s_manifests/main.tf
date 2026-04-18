terraform {
  required_version = ">= 1.0"

  required_providers {
    oci = {
      source  = "oracle/oci"
      version = "~> 6.0"
    }
  }
}

module "k3s_cluster" {
  source = "../../modules/k3s_cluster"

  compartment_ocid             = var.compartment_ocid
  instance_name              = var.instance_name
  instance_shape            = var.instance_shape
  availability_domain       = var.availability_domain
  os_version                = var.os_version
  ocpus                     = var.ocpus
  memory_in_gbs             = var.memory_in_gbs
  boot_volume_size_in_gbs   = var.boot_volume_size_in_gbs
  subnet_ocid               = var.subnet_ocid
  vcn_ocid                  = var.vcn_ocid
  ssh_public_key             = var.ssh_public_key
  private_ip_address        = var.private_ip_address
  k3s_version               = var.k3s_version
  traefik_enabled           = var.traefik_enabled
}

output "api_server_endpoint" {
  value = module.k3s_cluster.api_server_endpoint
}

output "public_ip" {
  value = module.k3s_cluster.public_ip
  description = "Public IP for SSH access"
}

variable "compartment_ocid" {
  description = "OCI compartment OCID"
  type        = string
}

variable "instance_name" {
  description = "Name for the K3s node instance"
  type        = string
  default     = "vishwakarma-k3s"
}

variable "instance_shape" {
  description = "Instance shape"
  type        = string
  default     = "VM.Standard.E4.Flex"
}

variable "availability_domain" {
  description = "Availability domain number"
  type        = number
  default     = 1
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
  description = "OCI VCN OCID"
  type        = string
  default     = ""
}

variable "ssh_public_key" {
  description = "SSH public key"
  type        = string
}

variable "private_ip_address" {
  description = "Private IP address"
  type        = string
  default     = ""
}

variable "k3s_version" {
  description = "K3s version"
  type        = string
  default     = "v1.31.3+k3s1"
}

variable "traefik_enabled" {
  description = "Disable Traefik"
  type        = bool
  default     = false
}