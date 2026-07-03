export function cors(allowedOrigin) {
  return {
    'Access-Control-Allow-Origin': allowedOrigin || '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS, PATCH',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, CF-Access-Jwt-Assertion, X-Admin-Action',
    'Access-Control-Max-Age': '86400',
  };
}

export function generateRandomPassword(length = 16) {
  const charsets = [
    "abcdefghijklmnopqrstuvwxyz",
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
    "0123456789",
    "!@#$^*()"
  ];
  let retVal = "";
  charsets.forEach(cs => retVal += cs.charAt(Math.floor(Math.random() * cs.length)));
  const fullCharset = charsets.join("");
  for (let i = retVal.length; i < length; ++i) {
    retVal += fullCharset.charAt(Math.floor(Math.random() * fullCharset.length));
  }
  return retVal.split('').sort(() => 0.5 - Math.random()).join('');
}

export function generateUUID() {
  return `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
}

export function generateSecureToken(length = 32) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let token = '';
  for (let i = 0; i < length; i++) {
    token += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return token;
}

export function maskEmail(email) {
  if (!email) return '';
  const [localPart, domain] = email.split('@');
  const masked = localPart.charAt(0) + '*'.repeat(Math.max(0, localPart.length - 2)) +
    (localPart.length > 1 ? localPart.charAt(localPart.length - 1) : '');
  return `${masked}@${domain}`;
}

export function generateClientId(email) {
  return email.split('@')[0].toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20);
}

export function generateProjectName(useCaseId, fullName, email) {
  const PREFIXES = {
    'personal-cloud': 'pcloud',
    'small-business': 'biz',
    'ai-automation': 'aiauto',
    'privacy-stack': 'priv',
    'remote-work': 'remote',
    'quick-start': 'quick',
  };
  const nameSlug = (fullName || '').toLowerCase().replace(/[^a-z]/g, '').slice(0, 12);
  const hashVal = [...(email || '').toLowerCase()].reduce((a, c) => (a * 31 + c.charCodeAt(0)) & 0xffff, 0);
  const suffix = hashVal.toString(16).padStart(4, '0');
  const prefix = PREFIXES[useCaseId] || 'cloud';
  return `${prefix}-${nameSlug}-${suffix}`;
}

const SERVERLESS_LIST = [
  'adblock', 'cloudflare_zt', 'syncthing', 'tailscale',
  'bitwarden', 'uptimerobot', 'nextdns', 'claude_code', 'opencode',
];

export function validateProvisionRequest(body) {
  const services = body.services || [];
  const needsServer = services.some(s => !SERVERLESS_LIST.includes(s));
  const alwaysRequired = ['email', 'companyName'];
  const serverRequired = ['ociTenancyOcid', 'ociUserOcid', 'ociFingerprint', 'ociPrivateKey'];
  const required = needsServer ? [...alwaysRequired, ...serverRequired] : alwaysRequired;
  for (const f of required) {
    if (!body[f]) return { valid: false, error: `Missing required field: ${f}` };
  }
  if (!body.email.includes('@')) return { valid: false, error: 'Invalid email' };
  if (services.length === 0) return { valid: false, error: 'No services selected' };
  return { valid: true };
}

export const TERRAFORM_RULES = [
  { id: 'hardcoded_secrets', name: 'Hardcoded Secrets', severity: 'critical', pattern: /password\s*=\s*["'][^"'\s]+["']|secret\s*=\s*["'][^"'\s]+["']|api_key\s*=\s*["'][^"'\s]+["']|access_key\s*=\s*["'][^"'\s]+["']/gi, message: 'Hardcoded secret detected. Use a secret manager like AWS Secrets Manager or Vault.', fix: 'Replace hardcoded value with a reference to a secret store (e.g., data.aws_secretsmanager_secret)' },
  { id: 'public_s3_bucket', name: 'Public S3 Bucket', severity: 'critical', pattern: /acl\s*=\s*["']public-read["']|acl\s*=\s*["']public-read-write["']/gi, message: 'S3 bucket has public read/write ACL.', fix: 'Set acl = "private" and use bucket policies for controlled access' },
  { id: 'open_security_group', name: 'Open Security Group', severity: 'critical', pattern: /cidr_blocks\s*=\s*\[?["']0\.0\.0\.0\/0["']\]?/gi, message: 'Security group allows traffic from 0.0.0.0/0 (any IP).', fix: 'Restrict CIDR blocks to specific IP ranges (e.g., ["10.0.0.0/8"])' },
  { id: 'unencrypted_database', name: 'Unencrypted Database', severity: 'high', pattern: /storage_encrypted\s*=\s*false|encrypted\s*=\s*false/i, message: 'Database storage encryption is disabled.', fix: 'Set storage_encrypted = true or enable encryption at rest' },
  { id: 'missing_encryption', name: 'Missing Volume Encryption', severity: 'high', pattern: /resource\s+"aws_ebs_volume|resource\s+"aws_instance[^}]+(?!encrypted)/gi, message: 'EBS volume or instance storage missing encryption.', fix: 'Add encrypted = true to the volume configuration' },
  { id: 'oversized_instance', name: 'Oversized Instance (Cost)', severity: 'medium', pattern: /instance_type\s*=\s*["'](m5\.|m5a\.|c5\.|r5\.)([2-9]|[1-9][0-9])xlarge["']/gi, message: 'Large instance type detected — may be overprovisioned.', fix: 'Right-size based on actual usage. Consider starting with a smaller instance type' },
  { id: 'weak_password_policy', name: 'Weak Password Policy', severity: 'medium', pattern: /minimum_password_length\s*=\s*[0-7]|require_numbers\s*=\s*false|require_symbols\s*=\s*false/i, message: 'Password policy is too weak.', fix: 'Set minimum_password_length >= 8, require_uppercase/lowercase/numbers/symbols = true' },
  { id: 'public_rds_instance', name: 'Public RDS Instance', severity: 'high', pattern: /publicly_accessible\s*=\s*true/i, message: 'RDS instance is publicly accessible.', fix: 'Set publicly_accessible = false and use a VPN or SSH tunnel for access' },
  { id: 'missing_audit_logging', name: 'Missing Audit Logging', severity: 'medium', pattern: /resource\s+"aws_s3_bucket[^}]+(?!logging)/gi, message: 'S3 bucket has no audit logging enabled.', fix: 'Enable S3 access logging or CloudTrail for audit trail' },
  { id: 'missing_backup', name: 'Missing Backup Configuration', severity: 'medium', pattern: /resource\s+"aws_rds_cluster|resource\s+"aws_db_instance[^}]+(?!backup_retention_period)/gi, message: 'Database has no backup retention configured.', fix: 'Set backup_retention_period >= 7 days and preferred_backup_window' }
];

export function terraformParse(content) {
  const resources = [];
  const resourceRegex = /resource\s+"([^"]+)"\s+"([^"]+)"\s*{([^}]*)}/gs;
  let match;
  while ((match = resourceRegex.exec(content)) !== null) {
    resources.push({ type: match[1], name: match[2], block: match[3] });
  }
  const variables = [];
  const variableRegex = /variable\s+"([^"]+)"\s*{([^}]*)}/gs;
  while ((match = variableRegex.exec(content)) !== null) {
    variables.push({ name: match[1], block: match[2] });
  }
  const providers = [];
  const providerRegex = /provider\s+"([^"]+)"\s*{([^}]*)}/gs;
  while ((match = providerRegex.exec(content)) !== null) {
    providers.push({ name: match[1], block: match[2] });
  }
  const outputs = [];
  const outputRegex = /output\s+"([^"]+)"\s*{([^}]*)}/gs;
  while ((match = outputRegex.exec(content)) !== null) {
    outputs.push({ name: match[1], block: match[2] });
  }
  const terraformBlock = content.match(/terraform\s*{([^}]*)}/s);
  const terraformVersion = terraformBlock ? (terraformBlock[1].match(/required_version\s*=\s*["']([^"']+)["']/) || [])[1] : null;
  return { resources, variables, providers, outputs, terraformVersion };
}
