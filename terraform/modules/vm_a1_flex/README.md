# A1 Flex Instance Module

Terraform module for provisioning Oracle Cloud Always Free Ampere A1 Flex instances (2 OCPU / 12 GB).

## Features

- **Always Free Compliant**: Enforces 1-2 OCPU, 6-12 GB memory limits
- **Auto Image Selection**: Finds latest Ubuntu 22.04 Minimal ARM image
- **Cloud-Init Bootstrap**: Installs Docker, Tailscale, health endpoint, UFW
- **Security Lists**: Opens SSH (22), Health (8080), and custom service port
- **Tagging**: Standardized tags for management (managed-by, service, environment)

## Usage

```hcl
module "a1_flex" {
  source = "../../modules/vm_a1_flex"

  compartment_ocid     = "ocid1.compartment.oc1..xxxxx"
  instance_name       = "oradev-a1"
  availability_domain = "GGWV:AP-HYDERABAD-1-AD-1"
  ocpus               = 2
  memory_in_gbs       = 12
  subnet_ocid         = "ocid1.subnet.oc1..xxxxx"
  ssh_public_key      = "ssh-ed25519 AAAA..."
}
```

## Inputs

| Name | Description | Type | Default | Required |
|------|-------------|------|---------|:--------:|
| compartment_ocid | OCI compartment OCID | `string` | - | yes |
| instance_name | Instance display name | `string` | `"oradev-a1"` | no |
| service_name | Service tag identifier | `string` | `"vm-a1-oci"` | no |
| environment | Environment tag | `string` | `"prod"` | no |
| availability_domain | AD name (e.g., GGWV:AP-HYDERABAD-1-AD-1) | `string` | - | yes |
| ocpus | OCPUs (1-2 for Always Free) | `number` | `2` | no |
| memory_in_gbs | Memory GB (6-12 for Always Free) | `number` | `12` | no |
| boot_volume_size_in_gbs | Boot volume size (min 50) | `number` | `50` | no |
| subnet_ocid | Public subnet OCID | `string` | - | yes |
| vcn_ocid | VCN OCID for security list | `string` | `""` | no |
| nsg_ocid | NSG OCID | `string` | `""` | no |
| ssh_public_key | SSH public key | `string` | - | yes |
| assign_public_ip | Assign public IP | `bool` | `true` | no |
| service_port | Service port to open | `number` | `8080` | no |
| additional_tags | Extra tags | `map(string)` | `{}` | no |

## Outputs

| Name | Description |
|------|-------------|
| instance_id | Instance OCID |
| instance_name | Display name |
| availability_domain | AD name |
| instance_ip | Private IP |
| public_ip | Public IP |
| ssh_command | Ready-to-use SSH command |
| health_endpoint | Health check URL |
| image_id | Image OCID used |
| shape_config | OCPU/memory config |

## Post-Provision Bootstrap

After Terraform applies, SSH into the instance and run:

```bash
# The cloud-init already installs Docker, Tailscale, health endpoint

# 1. Configure Tailscale
sudo tailscale up --ssh --advertise-exit-node

# 2. Narad (arm64 rebuild needed)
cd /opt && git clone https://github.com/sdachary/narad.git
cd narad
# Fix Dockerfile for arm64 sops, then:
docker compose up -d --build narad

# 3. Ollama (local LLM)
curl -fsSL https://ollama.com/install.sh | sh
ollama serve &
ollama pull qwen2.5-coder:7b

# 4. n8n
docker run -d --name n8n --restart unless-stopped \
  -p 5678:5678 -v ~/.n8n:/home/node/.n8n \
  -e N8N_ENCRYPTION_KEY="$(openssl rand -hex 32)" \
  n8nio/n8n:latest

# 5. Pi-hole + Unbound + Coturn (copy configs from old oradev)
```

## Capacity Errors

If you get "Out of host capacity":
1. Wait 5-10 minutes
2. Re-run `terraform apply` - it will retry the same instance
3. Or try a different AD in the same region

## Requirements

- Terraform >= 1.0
- OCI Provider >= 5.0
- OCI API credentials configured
- Always Free A1 quota available in home region