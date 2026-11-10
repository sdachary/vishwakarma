variable "compartment_ocid" {
  description = "OCI compartment OCID"
  type        = string
}

variable "instance_name" {
  description = "Name for the A1 Flex instance"
  type        = string
  default     = "oradev-a1"
}

variable "service_name" {
  description = "Service identifier for tagging"
  type        = string
  default     = "vm-a1-oci"
}

variable "environment" {
  description = "Environment tag (prod, staging, dev)"
  type        = string
  default     = "prod"
}

variable "availability_domain" {
  description = "Availability domain name (e.g., GGWV:AP-HYDERABAD-1-AD-1)"
  type        = string
}

variable "ocpus" {
  description = "Number of OCPUs (1-2 for Always Free A1)"
  type        = number
  default     = 2
  validation {
    condition     = var.ocpus >= 1 && var.ocpus <= 2
    error_message = "OCPUs must be between 1 and 2 for Always Free A1 Flex."
  }
}

variable "memory_in_gbs" {
  description = "Memory in GBs (6-12 for Always Free A1)"
  type        = number
  default     = 12
  validation {
    condition     = var.memory_in_gbs >= 6 && var.memory_in_gbs <= 12
    error_message = "Memory must be between 6 and 12 GB for Always Free A1 Flex."
  }
}

variable "boot_volume_size_in_gbs" {
  description = "Boot volume size in GBs (min 50 for A1)"
  type        = number
  default     = 50
  validation {
    condition     = var.boot_volume_size_in_gbs >= 50
    error_message = "Boot volume must be at least 50 GB for A1 Flex."
  }
}

variable "subnet_ocid" {
  description = "OCI public subnet OCID (must allow TCP 22 & 8080 inbound)"
  type        = string
}

variable "vcn_ocid" {
  description = "OCI VCN OCID for security list creation (optional)"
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

variable "assign_public_ip" {
  description = "Assign public IP address"
  type        = bool
  default     = true
}

variable "service_port" {
  description = "Service port to open in security list"
  type        = number
  default     = 8080
}

variable "additional_tags" {
  description = "Additional freeform tags"
  type        = map(string)
  default     = {}
}