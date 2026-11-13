# Terraform — export/integration path

Terraform here is a **read/export surface** for the secrets and provision
configs that live in Vishwakarma. It is deliberately **not** an in-app apply:
in-worker provisioning (`engine/providers/*`, the order/fulfil engine and
`provision-a1`) is the deliberate replacement for the retired
GitHub Actions → terraform flow. These stacks exist so the same configurations
can be reproduced by hand, in your own cloud account, from a terminal.

## Stacks

| Path | What it builds |
|---|---|
| `examples/vm_a1_flex/` | One A1 Flex VM (module `modules/vm_a1_flex/`, cloud-init: Docker, Tailscale, healthz :8080, UFW). Always-Free-validated. |
| `examples/vcn_network/` | VCN + internet gateway + public route table + public subnet + NSG (22/8080). The "no network yet" path — run it first, feed its `subnet_ocid` to `vm_a1_flex`. |

No terraform binary is needed until you run one; `terraform.tfvars` files are
git-ignored, `*.example` files carry the shape.

## Path A — portal secrets → Terraform files

The secret manager (`/secrets.html` console, AES-GCM at rest in KV) exports
straight to a ready-to-run variable set:

1. Enter/rotate secrets in the console (names become lowercase TF variable
   names, e.g. `smtp_password` → `smtp_password`).
2. Export (admin-gated at the router, like every `/api/secrets` route):

   ```bash
   curl -X POST https://vishwakarma.pages.dev/api/secrets/terraform \
     -H "Content-Type: application/json" \
     --cookie "<admin session>" \
     -o terraform-export.json
   ```

   Response: `{ "count": N, "files": { "terraform.tfvars": "...", "variables.tf": "..." } }`
   — one sensitive `variable` block per secret, HCL-escaped values
   (`${` becomes `$${`, so passwords with template sequences are safe).
3. Write the two files next to any stack that declares those variables
   (`variables.tf` is generated so nothing else has to hand-declare them).
4. `terraform init && terraform plan && terraform apply`

Each export reads every secret through `getSecret()`, so the DPDP audit log
gains one `read` entry per secret — the trail follows the data.

## Path B — provision-a1 CLI → Terraform files

The A1 Flex provisioner config (`config/provision-a1.json`, the same shape the
wizard encrypts) exports to the `vm_a1_flex` variable contract:

```bash
node provision-a1-cli.mjs --terraform
# → terraform-export/terraform.tfvars + terraform-export/oci_api_key.pem (0600)
cp terraform-export/terraform.tfvars terraform-export/oci_api_key.pem \
   terraform/examples/vm_a1_flex/
cd terraform/examples/vm_a1_flex && terraform init && terraform plan
```

The PEM becomes a real file (`private_key_path = "./oci_api_key.pem"`) instead
of a multi-line HCL string — the classic way exports corrupt.

## Capacity and caps

- **Out of capacity is normal.** A1 Flex in free-tier inventory returns
  "Out of host capacity" frequently, especially Hyderabad; the in-worker
  provisioner retries with backoff (`strategy.maxRetriesPerRegion`), but
  `terraform apply` does not — re-run it, or move to the fallback region
  (Mumbai) by changing `region` + `subnet_ocid`.
- Module validation caps: `ocpus` 1–2, `memory_in_gbs` 6–12,
  `boot_volume_size_in_gbs` ≥ 50. A config carrying the full free budget
  (4 OCPU / 24 GB) as one instance fails that validation by design — lower
  the values for the first run, or relax the module if you want it all in
  one VM.
- Region note: Hyderabad is the home region and gets the week's first try;
  Mumbai is the fallback. Both need subscribed regions and pre-created
  subnets (`vcn_network` exists to make one).

## Rules

- Never commit `terraform.tfvars`, `terraform-export/`, or any PEM.
- Secrets enter the system through the portal console and stay in the
  encrypted KV; exports are point-in-time files you clean up.
- New stack examples belong in `examples/<name>/` with a `terraform.tfvars.example`;
  reusable blocks go in `modules/<name>/` with `variables.tf`.
- Mark any stack that has not been `terraform validate`-run yet in its header
  comment (as `vcn_network` does).
