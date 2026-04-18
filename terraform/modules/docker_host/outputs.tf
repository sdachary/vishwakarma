output "instance_id" {
  description = "OCID of the provisioned instance"
  value       = oci_core_instance.this.id
}

output "instance_ip" {
  description = "Primary private IP address"
  value       = oci_core_instance.this.primary_private_ip
}

output "public_ip" {
  description = "Public IP address (if assigned)"
  value       = oci_core_instance.this.public_ip
  depends_on = [oci_core_instance.this]
}

output "docker_port" {
  description = "Docker API port"
  value       = var.docker_port
}

output "docker_endpoint" {
  description = "Docker API endpoint"
  value       = "tcp://${oci_core_instance.this.primary_private_ip}:${var.docker_port}"
}