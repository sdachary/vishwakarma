variable "compartment_ocid" {
  description = "OCI compartment OCID"
  type        = string
}

variable "instance_name" {
  description = "Name for the Prometheus instance"
  type        = string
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

variable "storage_size_gb" {
  description = "Block volume size for Prometheus storage in GBs"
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
  description = "CIDR blocks allowed to access Prometheus and Pushgateway ports"
  type        = list(string)
  default    = []
}