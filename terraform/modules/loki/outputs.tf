output "instance_id" {
  description = "The ID of the Loki instance"
  value       = oci_core_instance.this.id
}

output "instance_public_ip" {
  description = "The public IP address of the Loki instance"
  value       = oci_core_instance.this.public_ip_address
}

output "instance_private_ip" {
  description = "The private IP address of the Loki instance"
  value       = oci_core_instance.this.private_ip_address
}

output "loki_storage_volume_id" {
  description = "The ID of the block volume attached for Loki storage"
  value       = oci_core_volume.loki_storage.id
}

output "loki_port" {
  description = "The port on which Loki is accessible"
  value       = 3100
}