output "instance_id" {
  description = "OCID of the provisioned instance"
  value       = oci_core_instance.a1_flex.id
}

output "instance_name" {
  description = "Display name of the instance"
  value       = oci_core_instance.a1_flex.display_name
}

output "availability_domain" {
  description = "Availability domain of the instance"
  value       = oci_core_instance.a1_flex.availability_domain
}

output "instance_ip" {
  description = "Primary private IP address"
  value       = oci_core_instance.a1_flex.private_ip
}

output "public_ip" {
  description = "Public IP address (if assigned)"
  value       = oci_core_instance.a1_flex.public_ip
  depends_on   = [oci_core_instance.a1_flex]
}

output "ssh_command" {
  description = "SSH command to connect to the instance"
  value       = "ssh -i ~/.ssh/your-key ubuntu@${oci_core_instance.a1_flex.public_ip}"
}

output "health_endpoint" {
  description = "Health check endpoint"
  value       = "http://${oci_core_instance.a1_flex.public_ip}:8080"
}

output "image_id" {
  description = "Image OCID used for the instance"
  value       = one(data.oci_core_images.ubuntu_2204_arm.images[*].id)
}

output "shape_config" {
  description = "Instance shape configuration"
  value = {
    ocpus         = var.ocpus
    memory_in_gbs = var.memory_in_gbs
  }
}