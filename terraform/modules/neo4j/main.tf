# Neo4j Module for Vishwakarma
# Provisions an OCI VM and runs Neo4j in Docker container

variable "compartment_ocid" {}
variable "availability_domain" {}
variable "ssh_public_key" {}

# Optional variables with defaults
variable "instance_shape" {
  default = "VM.Standard.E2.1.Micro"
}

variable "image_ocid" {
  default = "ocid1.image.oc1.eu-frankfurt-1.aaaaaaaa..." # Ubuntu 22.04 LTS
}

variable "boot_volume_size" {
  default = 50 # GB
}

variable "neo4j_data_volume_size" {
  default = 50 # GB
}

variable "neo4j_password" {
  default = "neo4j"
  sensitive = true
}

variable "neo4j_accept_license" {
  default = "YES"
}

# Network resources
resource "oci_core_vcn" "neo4j_vcn" {
  cidr_block       = "10.0.0.0/16"
  compartment_id   = var.compartment_ocid
  display_name     = "neo4j-vcn"
  dns_label        = "neo4jvcn"
}

resource "oci_core_internet_gateway" "neo4j_igw" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.neo4j_vcn.id
  display_name   = "neo4j-igw"
}

resource "oci_core_route_table" "neo4j_rt" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.neo4j_vcn.id
  display_name   = "neo4j-rt"

  route_rules {
    destination = "0.0.0.0/0"
    network_entity_id = oci_core_internet_gateway.neo4j_igw.id
  }
}

resource "oci_core_subnet" "neo4j_subnet" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.neo4j_vcn.id
  display_name   = "neo4j-subnet"
  cidr_block     = "10.0.0.0/24"
  route_table_id = oci_core_route_table.neo4j_rt.id
  dns_label      = "neo4jsubnet"
}

# Security list for Neo4j ports
resource "oci_core_security_list" "neo4j_sl" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.neo4j_vcn.id
  display_name   = "neo4j-sl"

  ingress_security_rules {
    # SSH
    protocol = "6"
    source   = "0.0.0.0/0"
    tcp_options {
      min = 22
      max = 22
    }
  }

  ingress_security_rules {
    # Neo4j HTTP
    protocol = "6"
    source   = "0.0.0.0/0"
    tcp_options {
      min = 7474
      max = 7474
    }
  }

  ingress_security_rules {
    # Neo4j Bolt
    protocol = "6"
    source   = "0.0.0.0/0"
    tcp_options {
      min = 7687
      max = 7687
    }
  }

  egress_security_rules {
    protocol = "all"
    destination = "0.0.0.0/0"
  }
}

# Block volume for Neo4j data persistence
resource "oci_core_volume" "neo4j_data_volume" {
  availability_domain = var.availability_domain
  compartment_id      = var.compartment_ocid
  display_name        = "neo4j-data-volume"
  size_in_gbs         = var.neo4j_data_volume_size
}

# Compute instance
resource "oci_core_instance" "neo4j_vm" {
  availability_domain = var.availability_domain
  compartment_id      = var.compartment_ocid
  shape               = var.instance_shape
  display_name        = "neo4j-vm"

  # Boot volume
  create_vnic_details {
    subnet_id         = oci_core_subnet.neo4j_subnet.id
    assign_public_ip  = true
    hostname_label    = "neo4jvm"
    skip_source_dest_check = false
  }

  # Attach boot volume
  source_details {
    source_type = "image"
    source_id   = var.image_ocid
    
    boot_volume_size_in_gbs = var.boot_volume_size
  }

  metadata = {
    ssh_authorized_keys = var.ssh_public_key
  }
}

# Attach data volume for Neo4j persistence
resource "oci_core_volume_attachment" "neo4j_data_attachment" {
  instance_id = oci_core_instance.neo4j_vm.id
  volume_id   = oci_core_volume.neo4j_data_volume.id
  display_name = "neo4j-data-attachment"
}

# Neo4j configuration via cloud-init
data "oci_core_instance_console_connection" "neo4j_console" {
  instance_id = oci_core_instance.neo4j_vm.id
}

# Using cloud-init to configure Docker and run Neo4j
data "template_file" "neo4j_cloud_init" {
  template = file("${path.module}/cloud-init.yml")

  vars = {
    neo4j_password    = var.neo4j_password
    neo4j_accept_license = var.neo4j_accept_license
  }
}

# Wait for instance to be running then apply cloud-init
resource "null_resource" "neo4j_config" {
  depends_on = [
    oci_core_instance.neo4j_vm,
    oci_core_volume_attachment.neo4j_data_attachment
  ]

  provisioner "remote-exec" {
    connection {
      host        = oci_core_instance.neo4j_vm.public_ip_address
      type        = "ssh"
      user        = "ubuntu"
      private_key = file("~/.ssh/id_rsa") # Adjust path as needed
    }

    inline = [
      "sudo apt-get update",
      "sudo apt-get install -y docker.io",
      "sudo systemctl enable docker",
      "sudo systemctl start docker",
      "sudo usermod -aG docker ubuntu",
      "mkdir -p /neo4j/data",
      "sudo mkfs.ext4 /dev/oracleoci/oraclevdb",
      "sudo mount /dev/oracleoci/oraclevdb /neo4j/data",
      "echo '/dev/oracleoci/oraclevdb /neo4j/data ext4 defaults,nofail 0 2' | sudo tee -a /etc/fstab",
      "sudo docker run -d \\",
      "  --name neo4j \\",
      "  -p 7474:7474 \\",
      "  -p 7687:7687 \\",
      "  -v /neo4j/data:/data \\",
      "  -e NEO4J_AUTH=neo4j/${var.neo4j_password} \\",
      "  -e NEO4J_ACCEPT_LICENSE_AGREEMENT=${var.neo4j_accept_license} \\",
      "  neo4j:latest"
    ]
  }
}

# Outputs
output "neo4j_vm_public_ip" {
  description = "Public IP address of the Neo4j VM"
  value       = oci_core_instance.neo4j_vm.public_ip_address
}

output "neo4j_browser_url" {
  description = "URL to access Neo4j Browser"
  value       = "http://${oci_core_instance.neo4j_vm.public_ip_address}:7474"
}

output "neo4j_bolt_url" {
  description = "Bolt protocol URL for Neo4j"
  value       = "bolt://${oci_core_instance.neo4j_vm.public_ip_address}:7687"
}