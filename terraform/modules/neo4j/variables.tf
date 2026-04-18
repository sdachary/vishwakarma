variable "compartment_ocid" {
  description = "The OCID of the compartment where resources will be created"
  type        = string
}

variable "availability_domain" {
  description = "The availability domain where the VM will be created"
  type        = string
}

variable "ssh_public_key" {
  description = "SSH public key for accessing the VM"
  type        = string
}

variable "instance_shape" {
  description = "Shape of the OCI VM instance"
  type        = string
  default     = "VM.Standard.E2.1.Micro"
}

variable "image_ocid" {
  description = "OCID of the Ubuntu image to use for the VM"
  type        = string
  default     = "ocid1.image.oc1.eu-frankfurt-1.aaaaaaaa..." # Ubuntu 22.04 LTS
}

variable "boot_volume_size" {
  description = "Size of the boot volume in GB"
  type        = number
  default     = 50
}

variable "neo4j_data_volume_size" {
  description = "Size of the Neo4j data volume in GB"
  type        = number
  default     = 50
}

variable "neo4j_password" {
  description = "Password for the Neo4j default user (neo4j)"
  type        = string
  sensitive   = true
  default     = "neo4j"
}

variable "neo4j_accept_license" {
  description = "Whether to accept the Neo4j license agreement (YES/NO)"
  type        = string
  default     = "YES"
}