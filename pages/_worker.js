// services/vishwakarma/worker/index.js
// Cloud Provisioning Worker
//
// SYSTEM: OCI Client Provisioning
//   /api/clients/*     → client CRUD, status, logs
//   /api/provision     → trigger GitHub Actions → Terraform → OCI VM
//   /api/clients/:id/complete  → callback from GitHub Actions
//
// KV namespaces: RESOURCES (provisioning)
// Secrets:       GITHUB_PAT, RESEND_API_KEY


// ═══════════════════════════════════════════════════════════════
// SHARED HELPERS
// ═══════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════
// AES-256-GCM ENCRYPTION for OCI private keys (DPDP Act 2023)
// ═══════════════════════════════════════════════════════════════

async function getEncryptionKey(env) {
  const raw = env.ENCRYPTION_KEY;
  if (!raw) throw new Error('ENCRYPTION_KEY not configured');
  const keyBytes = Uint8Array.from(atob(raw), c => c.charCodeAt(0));
  return crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function encryptValue(plaintext, env) {
  if (!plaintext) return null;
  const key = await getEncryptionKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
  const combined = new Uint8Array(iv.length + encrypted.byteLength);
  combined.set(iv);
  combined.set(new Uint8Array(encrypted), iv.length);
  const tagStart = combined.length - 16;
  const tag = combined.slice(tagStart);
  const ciphertext = combined.slice(0, tagStart);
  return btoa(String.fromCharCode(...ciphertext)) + ':' + btoa(String.fromCharCode(...tag)) + ':' + btoa(String.fromCharCode(...iv));
}

async function decryptValue(encoded, env) {
  if (!encoded) return null;
  const key = await getEncryptionKey(env);
  const parts = encoded.split(':');
  if (parts.length !== 3) return null;
  const ciphertext = Uint8Array.from(atob(parts[0]), c => c.charCodeAt(0));
  const tag = Uint8Array.from(atob(parts[1]), c => c.charCodeAt(0));
  const iv = Uint8Array.from(atob(parts[2]), c => c.charCodeAt(0));
  const combined = new Uint8Array(ciphertext.length + tag.length);
  combined.set(ciphertext);
  combined.set(tag, ciphertext.length);
  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, combined);
  return new TextDecoder().decode(decrypted);
}

async function encryptOciClient(clientData, env) {
  if (clientData.ociPrivateKeyB64) {
    clientData.ociPrivateKeyEnc = await encryptValue(clientData.ociPrivateKeyB64, env);
    delete clientData.ociPrivateKeyB64;
    delete clientData.ociPrivateKey;
  }
  return clientData;
}

async function decryptOciClient(clientData, env) {
  if (clientData.ociPrivateKeyEnc) {
    clientData.ociPrivateKeyB64 = await decryptValue(clientData.ociPrivateKeyEnc, env) || '';
    delete clientData.ociPrivateKeyEnc;
  }
  return clientData;
}

function cors(allowedOrigin) {
  return {
    'Access-Control-Allow-Origin': allowedOrigin || '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS, PATCH',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, CF-Access-Jwt-Assertion, X-Admin-Action',
    'Access-Control-Max-Age': '86400',
  };
}

const securityHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-XSS-Protection': '1; mode=block',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' https:; connect-src 'self' https://api.groq.com https://openrouter.ai https://api.resend.com https://api.anthropic.com;"
};

function json(data, status = 200, corsHeaders = {}) {
  const resp = new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders,
      ...securityHeaders
    },
  });
  return resp;
}

function errorJson(code, message, details = {}, status = 400, extraHeaders = {}) {
  return json({ error: { code, message, details } }, status, extraHeaders);
}

function generateRandomPassword(length = 16) {
  const charsets = [
    "abcdefghijklmnopqrstuvwxyz",
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
    "0123456789",
    "!@#$^*()"
  ];
  let retVal = "";
  // Ensure at least one from each charset for complexity
  charsets.forEach(cs => retVal += cs.charAt(Math.floor(Math.random() * cs.length)));
  const fullCharset = charsets.join("");
  for (let i = retVal.length; i < length; ++i) {
    retVal += fullCharset.charAt(Math.floor(Math.random() * fullCharset.length));
  }
  // Shuffle
  return retVal.split('').sort(() => 0.5 - Math.random()).join('');
}

function generateUUID() {
  return `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
}

function generateSecureToken(length = 32) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let token = '';
  for (let i = 0; i < length; i++) {
    token += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return token;
}

// Metrics collection
const metrics = {
  provisioningTotal: 0,
  vmCount: 0,
  apiCallsTotal: 0,
  provisioningDurations: [],
  startTime: Date.now()
};

// Prometheus metrics endpoint
async function handleMetrics(request, env, corsHeaders) {
  const uptime = Date.now() - metrics.startTime;
  const avgProvisioningTime = metrics.provisioningDurations.length > 0 
    ? (metrics.provisioningDurations.reduce((a, b) => a + b, 0) / metrics.provisioningDurations.length) 
    : 0;
  
  const metricsText = `# HELP vishwakarma_provisioning_total Total number of VM provisioning requests
# TYPE vishwakarma_provisioning_total counter
vishwakarma_provisioning_total ${metrics.provisioningTotal}

# HELP vishwakarma_vm_count Current number of active VMs
# TYPE vishwakarma_vm_count gauge
vishwakarma_vm_count ${metrics.vmCount}

# HELP vishwakarma_api_calls_total Total API calls to the worker
# TYPE vishwakarma_api_calls_total counter
vishwakarma_api_calls_total ${metrics.apiCallsTotal}

# HELP vishwakarma_provisioning_duration_seconds Duration of VM provisioning
# TYPE vishwakarma_provisioning_duration_seconds histogram
vishwakarma_provisioning_duration_seconds_count ${metrics.provisioningDurations.length}
vishwakarma_provisioning_duration_seconds_sum ${metrics.provisioningDurations.reduce((a, b) => a + b, 0)}
vishwakarma_provisioning_duration_seconds_bucket{le="0.1"} 0
vishwakarma_provisioning_duration_seconds_bucket{le="1"} 0
vishwakarma_provisioning_duration_seconds_bucket{le="5"} 0
vishwakarma_provisioning_duration_seconds_bucket{le="10"} 0
vishwakarma_provisioning_duration_seconds_bucket{le="30"} 0
vishwakarma_provisioning_duration_seconds_bucket{le="60"} ${metrics.provisioningDurations.filter(d => d <= 60).length}
vishwakarma_provisioning_duration_seconds_bucket{le="300"} ${metrics.provisioningDurations.filter(d => d <= 300).length}
vishwakarma_provisioning_duration_seconds_bucket{le="600"} ${metrics.provisioningDurations.filter(d => d <= 600).length}
vishwakarma_provisioning_duration_seconds_bucket{le="+Inf"} ${metrics.provisioningDurations.length}

# HELP vishwakarma_uptime_seconds Worker uptime in seconds
# TYPE vishwakarma_uptime_seconds counter
vishwakarma_uptime_seconds ${Math.floor(uptime / 1000)}

# EOF
`;
  
  return new Response(metricsText, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; version=0.0.4',
      ...corsHeaders
    }
  });
}

// ═══════════════════════════════════════════════════════════════
// TERRAFORM SECURITY REVIEW ENGINE
// ═══════════════════════════════════════════════════════════════

const TERRAFORM_RULES = [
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

function terraformParse(content) {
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

function terraformSecurityRules(content, parsed) {
  const issues = [];
  for (const rule of TERRAFORM_RULES) {
    rule.pattern.lastIndex = 0;
    const match = rule.pattern.exec(content);
    if (match) {
      const resourceName = parsed.resources.find(r => r.block && content.indexOf(r.block) >= match.index - (content.indexOf(r.block) || 0))?.name || 'unknown';
      issues.push({
        ruleId: rule.id,
        resourceType: parsed.resources.find(r => r.block && content.indexOf(r.block) >= match.index - (content.indexOf(r.block) || 0))?.type || 'unknown',
        resourceName,
        severity: rule.severity,
        message: rule.message,
        fix: rule.fix,
        line: content.substring(0, match.index).split('\n').length
      });
    }
  }
  return issues;
}

async function callClaudeForTerraform(fileContent, fileName, parsed, issues, env, userApiKey) {
  const apiKey = userApiKey || env.CLAUDE_API_KEY;
  if (!apiKey) return null;

  const resourcesSummary = parsed.resources.map(r => `  - ${r.type}.${r.name}`).join('\n');
  const issuesSummary = issues.map(i => `  - [${i.severity}] ${i.message} (${i.resourceType}.${i.resourceName})`).join('\n');

  const prompt = `You are a Terraform security expert. Analyze this Terraform configuration and provide:
1. Overall security assessment
2. Cost optimization opportunities
3. Best practice recommendations
4. Business impact of each issue

File: ${fileName}

## Resources Detected
${resourcesSummary || '  (none detected)'}

## Issues Found by Rules Engine
${issuesSummary || '  (none detected by automated rules)'}

## Full File Content
\`\`\`hcl
${fileContent}
\`\`\`

Return your analysis as JSON with this structure:
{
  "summary": "Overall assessment paragraph",
  "criticalIssues": <number>,
  "highIssues": <number>,
  "mediumIssues": <number>,
  "warnings": <number>,
  "recommendations": ["rec1", "rec2"],
  "costOptimization": "Cost savings recommendation text",
  "estimatedMonthlySavings": <number>,
  "complianceFlags": ["GDPR", "SOC2", "PCI"] or []
}`;

  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: env.CLAUDE_MODEL || 'claude-opus-4-6',
        max_tokens: 1500,
        temperature: 0.3,
        messages: [{ role: 'user', content: prompt }]
      })
    });
    if (!res.ok) {
      console.error('Claude API error:', res.status, await res.text());
      return null;
    }
    const data = await res.json();
    const text = data.content?.[0]?.text || '';
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    return jsonMatch ? JSON.parse(jsonMatch[0]) : { summary: text, recommendations: [], costOptimization: '' };
  } catch (e) {
    console.error('Claude call failed:', e);
    return null;
  }
}

async function handleTerraformAnalyze(request, env, corsHeaders, j) {
  try {
    const body = await request.json();
    const { fileContent, fileName, claudeApiKey } = body;
    if (!fileContent) return errorJson('VALIDATION_ERROR', 'fileContent is required', {}, 400, corsHeaders);
    if (!fileName) return errorJson('VALIDATION_ERROR', 'fileName is required', {}, 400, corsHeaders);

    const user = await verifyAuth(request, env);
    const userId = user?.id || user?.sub || 'anonymous';

    const parsed = terraformParse(fileContent);
    const issues = terraformSecurityRules(fileContent, parsed);
    const criticalCount = issues.filter(i => i.severity === 'critical').length;
    const highCount = issues.filter(i => i.severity === 'high').length;
    const mediumCount = issues.filter(i => i.severity === 'medium').length;
    const warningCount = issues.filter(i => i.severity === 'warning').length;

    let claudeAnalysis = null;
    if (claudeApiKey || env.CLAUDE_API_KEY) {
      claudeAnalysis = await callClaudeForTerraform(fileContent, fileName, parsed, issues, env, claudeApiKey);
    }

    const estimatedSavings = claudeAnalysis?.estimatedMonthlySavings || null;
    const costImpact = estimatedSavings ? (estimatedSavings > 500 ? 'high' : estimatedSavings > 100 ? 'medium' : 'low') : null;

    const analysisResult = {
      parsed: { resources: parsed.resources.length, variables: parsed.variables.length, providers: parsed.providers.length, outputs: parsed.outputs.length },
      issues,
      claude: claudeAnalysis || null,
      timestamp: new Date().toISOString()
    };

    if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY && userId !== 'anonymous') {
      const reviewResult = await pgQuery(env, 'terraform_reviews', {
        method: 'POST',
        body: {
          user_id: userId,
          file_name: fileName,
          file_content: fileContent,
          analysis_result: analysisResult,
          issues_found: issues.length,
          critical_count: criticalCount,
          high_count: highCount,
          medium_count: mediumCount,
          warning_count: warningCount,
          cost_impact: costImpact,
          estimated_savings: estimatedSavings
        },
        single: true
      });
      if (reviewResult.ok) {
        analysisResult.id = reviewResult.data?.id;
      }
      await pgQuery(env, 'terraform_usage', {
        method: 'POST',
        body: {
          user_id: userId,
          tokens_used: claudeAnalysis ? 1500 : 0,
          cost: claudeAnalysis ? 0.03 : 0
        }
      });
    }

    return j({
      success: true,
      id: analysisResult.id,
      fileName,
      issues,
      summary: claudeAnalysis?.summary || 'Automated rule analysis completed (Claude enhancement not available)',
      criticalIssues: criticalCount,
      highIssues: highCount,
      mediumIssues: mediumCount,
      warnings: warningCount,
      recommendations: claudeAnalysis?.recommendations || issues.map(i => i.fix).filter(Boolean),
      costOptimization: claudeAnalysis?.costOptimization || null,
      estimatedSavings,
      resourcesFound: parsed.resources.length
    });
  } catch (e) {
    console.error('Terraform analyze error:', e);
    return errorJson('INTERNAL_ERROR', 'Analysis failed: ' + e.message, {}, 500, corsHeaders);
  }
}

async function handleTerraformListReviews(request, env, corsHeaders, j) {
  try {
    const user = await verifyAuth(request, env);
    const userId = user?.id || user?.sub;
    if (!userId) return errorJson('UNAUTHORIZED', 'Authentication required', {}, 401, corsHeaders);

    const url = new URL(request.url);
    const page = parseInt(url.searchParams.get('page')) || 1;
    const limit = parseInt(url.searchParams.get('limit')) || 20;
    const offset = (page - 1) * limit;

    const result = await pgQuery(env, 'terraform_reviews', {
      params: {
        'user_id': `eq.${userId}`,
        'order': 'created_at.desc',
        'limit': String(limit),
        'offset': String(offset),
        'select': 'id,file_name,issues_found,critical_count,high_count,medium_count,cost_impact,estimated_savings,created_at'
      }
    });

    const countResult = await pgQuery(env, 'terraform_reviews', {
      params: { 'user_id': `eq.${userId}`, 'select': 'id' }
    });

    const total = countResult.ok && countResult.data && Array.isArray(countResult.data) ? countResult.data.length : 0;

    return j({
      reviews: result.ok ? result.data || [] : [],
      total,
      page,
      limit
    });
  } catch (e) {
    return errorJson('INTERNAL_ERROR', e.message, {}, 500, corsHeaders);
  }
}

async function handleTerraformGetReview(request, env, corsHeaders, j, reviewId) {
  try {
    const user = await verifyAuth(request, env);
    const userId = user?.id || user?.sub;
    if (!userId) return errorJson('UNAUTHORIZED', 'Authentication required', {}, 401, corsHeaders);

    const result = await pgQuery(env, 'terraform_reviews', {
      params: { 'id': `eq.${reviewId}`, 'user_id': `eq.${userId}` },
      single: true
    });

    if (!result.ok || !result.data) {
      return errorJson('NOT_FOUND', 'Review not found', {}, 404, corsHeaders);
    }
    return j({ review: result.data });
  } catch (e) {
    return errorJson('INTERNAL_ERROR', e.message, {}, 500, corsHeaders);
  }
}

async function handleTerraformDeleteReview(request, env, corsHeaders, j, reviewId) {
  try {
    const user = await verifyAuth(request, env);
    const userId = user?.id || user?.sub;
    if (!userId) return errorJson('UNAUTHORIZED', 'Authentication required', {}, 401, corsHeaders);

    const result = await pgQuery(env, 'terraform_reviews', {
      method: 'DELETE',
      params: { 'id': `eq.${reviewId}`, 'user_id': `eq.${userId}` }
    });
    return j({ success: true, message: 'Review deleted' });
  } catch (e) {
    return errorJson('INTERNAL_ERROR', e.message, {}, 500, corsHeaders);
  }
}

async function handleTerraformUsage(request, env, corsHeaders, j) {
  try {
    const user = await verifyAuth(request, env);
    const userId = user?.id || user?.sub;
    if (!userId) return errorJson('UNAUTHORIZED', 'Authentication required', {}, 401, corsHeaders);

    const thisMonth = new Date().toISOString().slice(0, 7);
    const result = await pgQuery(env, 'terraform_reviews', {
      params: {
        'user_id': `eq.${userId}`,
        'created_at': `gte.${thisMonth}-01`,
        'select': 'id'
      }
    });

    const freeLimit = 5;
    const used = result.ok && Array.isArray(result.data) ? result.data.length : 0;
    const resetDate = new Date();
    resetDate.setMonth(resetDate.getMonth() + 1, 1);
    resetDate.setHours(0, 0, 0, 0);

    return j({
      used,
      limit: freeLimit,
      remaining: Math.max(0, freeLimit - used),
      resetDate: resetDate.toISOString(),
      percentage: Math.round((used / freeLimit) * 100)
    });
  } catch (e) {
    return errorJson('INTERNAL_ERROR', e.message, {}, 500, corsHeaders);
  }
}

function maskEmail(email) {
  if (!email) return '';
  const [localPart, domain] = email.split('@');
  const masked = localPart.charAt(0) + '*'.repeat(Math.max(0, localPart.length - 2)) +
    (localPart.length > 1 ? localPart.charAt(localPart.length - 1) : '');
  return `${masked}@${domain}`;
}

const RATE_LIMIT_WINDOW = 60;
const RATE_LIMIT_MAX = {
  '/api/recovery': 5,
  '/api/provision': 10
};

async function checkRateLimit(env, path, identifier, j, corsHeaders) {
  const key = `ratelimit:${path}:${identifier}`;
  const count = await env.RESOURCES.get(key, 'number') || 0;
  const limit = RATE_LIMIT_MAX[path] || 10;
  
  if (count >= limit) {
    return { allowed: false, remaining: 0, resetIn: RATE_LIMIT_WINDOW };
  }
  
  const ttl = RATE_LIMIT_WINDOW;
  if (count === 0 || count >= limit - 3 || count % 10 === 0) {
    await env.RESOURCES.put(key, count + 1, { expirationTtl: ttl });
  }
  
  return { allowed: true, remaining: limit - count - 1, resetIn: ttl };
}

// ════════════════════════════════════════════════════════════════
// BACKUP & RESTORE HANDLERS (R2)
// ════════════════════════════════════════════════════════════════

async function handleListBackups(clientId, env, corsHeaders, j) {
  if (!env.R2_BACKUP) {
    return errorJson('INTERNAL_ERROR', 'Backup storage not configured', {}, 503, corsHeaders);
  }

  try {
    const client = await env.RESOURCES.get(`client:${clientId}`, 'json');
    if (!client) return errorJson('NOT_FOUND', 'Client not found', {}, 404, corsHeaders);

    const prefix = `backups/${clientId}/`;
    const listed = await env.R2_BACKUP.list({ prefix });
    const objects = listed.objects || [];

    const formattedBackups = objects
      .filter(obj => obj.key.endsWith('.tar.gz') || obj.key.endsWith('.zip'))
      .map(obj => {
        const keyParts = obj.key.split('/');
        const fileName = keyParts[keyParts.length - 1];
        const dateMatch = fileName.match(/(\d{4}-\d{2}-\d{2}[T_]\d{6})/);
        const dateStr = dateMatch ? dateMatch[1].replace(/_/g, 'T') : obj.uploaded;

        return {
          id: obj.key,
          name: fileName,
          size: obj.size,
          createdAt: dateStr || obj.uploaded,
          key: obj.key
        };
      })
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    return j({ clientId, backups: formattedBackups }, 200, corsHeaders);
  } catch (error) {
    console.error('List backups error:', error);
    return errorJson('INTERNAL_ERROR', 'Failed to list backups', { details: error.message }, 500, corsHeaders);
  }
}

async function handleRestoreBackup(clientId, backupId, env, ctx, corsHeaders, j) {
  if (!env.R2_BACKUP) {
    return errorJson('INTERNAL_ERROR', 'Backup storage not configured', {}, 503, corsHeaders);
  }

  try {
    const client = await env.RESOURCES.get(`client:${clientId}`, 'json');
    if (!client) return errorJson('NOT_FOUND', 'Client not found', {}, 404, corsHeaders);

    if (!backupId) return errorJson('VALIDATION_ERROR', 'Backup ID required', {}, 400, corsHeaders);

    const objects = await env.R2_BACKUP.list({ prefix: backupId });
    if (!objects.objects || objects.objects.length === 0) {
      throw new Error('Backup file not found');
    }

    await logCredentialEvent({
      type: 'restore_initiated',
      clientId,
      backupId
    }, env);

    ctx.waitUntil((async () => {
      try {
        if (client.vmPublicIp && client.ociTenancyOcid) {
          await decryptOciClient(client, env);
          await triggerGitHubAction('restore-client', {
            clientId,
            backupKey: backupId,
            ociTenancyOcid: client.ociTenancyOcid,
            ociUserOcid: client.ociUserOcid,
            ociFingerprint: client.ociFingerprint,
            ociPrivateKey: client.ociPrivateKeyB64,
            region: client.region,
          }, env);

          await logCredentialEvent({
            type: 'restore_completed',
            clientId,
            backupId
          }, env);
        }
      } catch (e) {
        console.error('Background restore error:', e);
        await logCredentialEvent({
          type: 'restore_failed',
          clientId,
          backupId,
          error: e.message
        }, env);
      }
    })());

    return j({ message: 'Restore initiated', clientId, backupId }, 200, corsHeaders);
  } catch (error) {
    console.error('Restore error:', error);
    return errorJson('INTERNAL_ERROR', 'Failed to initiate restore', { details: error.message }, 500, corsHeaders);
  }
}

async function logCredentialEvent(event, env) {
  const auditLog = {
    id: generateUUID(),
    ...event,
    timestamp: new Date().toISOString()
  };
  await env.RESOURCES.put(`audit:${auditLog.id}`, JSON.stringify(auditLog), {
    expirationTtl: 31536000
  });
}

/**
 * Secure hashing using Web Crypto API.
 * Returns hex string of the SHA-256 hash.
 */
async function hashString(str) {
  const msgUint8 = new TextEncoder().encode(str);
  const hashBuffer = await crypto.subtle.digest('SHA-256', msgUint8);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

// ════════════════════════════════════════════════════════════════════════
// BRAHMA AI BRAIN (integrated from AGI service)
// ════════════════════════════════════════════════════════════════════════

const FALLBACK_KNOWLEDGE = `
# Vishwakarma Cloud — Brahma Guide

## Your Private Cloud Services

### ☁️ Nextcloud (Your Private Storage)
- Access at the URL in your welcome email
- Login: username is "admin", password is in your welcome email
- Upload files by dragging and dropping
- To share a file: right-click → Share → copy the link

### 🛡️ Pi-hole (Ad Blocker)
- Blocks ads on ALL devices on your network automatically
- Pi-hole admin panel: http://YOUR_SERVER_IP/admin

### 🔒 Tailscale (Remote Access)
- Access your cloud from anywhere in the world
- Install Tailscale on your device: tailscale.com/download
`.trim();

async function getKnowledgeBase(env) {
  const CACHE_KEY = 'cache:brahma-guide';
  const CACHE_TTL = 900; 
  try {
    if (env.KV_AGENT_MEMORY) {
      const cached = await env.KV_AGENT_MEMORY.get(CACHE_KEY);
      if (cached) return cached;
    }
  } catch (_) { /* ignore cache miss */ }
  const guideUrl = env.GITHUB_GUIDE_URL || 'https://raw.githubusercontent.com/sdachary/vishwakarma/main/docs/CLIENT_GUIDE.md';
  try {
    const res = await fetch(guideUrl, { headers: { 'User-Agent': 'brahma-ai/1.0' } });
    if (res.ok) {
      const text = await res.text();
      const combined = text + '\n\n' + FALLBACK_KNOWLEDGE;
      if (env.KV_AGENT_MEMORY) await env.KV_AGENT_MEMORY.put(CACHE_KEY, combined, { expirationTtl: CACHE_TTL });
      return combined;
    }
  } catch (_) { /* ignore fetch failure */ }
  return FALLBACK_KNOWLEDGE;
}

async function fetchWithRetry(url, options, retries = 3, backoff = 800) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, options);
      if (res.status === 429 && i < retries - 1) {
        await new Promise(r => setTimeout(r, backoff * Math.pow(2, i)));
        continue;
      }
      return res;
    } catch (e) {
      if (i === retries - 1) throw e;
      await new Promise(r => setTimeout(r, backoff * Math.pow(2, i)));
    }
  }
}

async function runBrahmaChat(message, sessionId, env, ctx, reqContext) {
  let embedding = null;
  try {
    if (env.AI) {
      const embedRes = await env.AI.run('@cf/baai/bge-small-en-v1.5', { text: [message] });
      embedding = embedRes?.data?.[0] || null;
    }
  } catch (e) { console.warn('Embedding failed:', e.message); }

  let memoryContext = '';
  let userPreferences = {};
  
  if (env.QDRANT_URL && env.QDRANT_API_KEY) {
    try {
      const searchRes = await fetchWithRetry(`${env.QDRANT_URL}/collections/agi_memory/points/search`, {
        method: 'POST',
        headers: { 'api-key': env.QDRANT_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ vector: embedding, limit: 5, with_payload: true })
      });
      const data = await searchRes.json();
      if (data.result?.length > 0) {
        const conversationPairs = data.result.map(r => r.payload?.text || '').join('\n---\n');
        memoryContext = conversationPairs;
      }
    } catch (e) { console.warn('Memory recall failed:', e.message); }
  }

  if (env.KV_AGENT_MEMORY) {
    try {
      const prefData = await env.KV_AGENT_MEMORY.get(`preferences:${sessionId}`, 'json');
      if (prefData) userPreferences = prefData;
    } catch (e) { console.warn('Preference fetch failed:', e.message); }
  }

  const preferredServices = userPreferences.preferred_services ? userPreferences.preferred_services.join(', ') : 'not specified';
  const userTimezone = userPreferences.timezone || 'not set';

  const knowledge = await getKnowledgeBase(env);
  const systemPrompt = `You are Brahma, the supreme architect and guiding intelligence of the Vishwakarma Platform.

Your role is to help clients understand available services and guide them to select the right options based on their requirements.

## AVAILABLE SERVICES:

### Cloud Storage & Collaboration
1. **Nextcloud** - Private cloud storage (like Google Drive/Dropbox self-hosted)
   - File storage, sync, sharing
   - Calendar, contacts, notes
   - Ideal for: Personal cloud, file backup, team collaboration
   
2. **Syncthing** - P2P file sync between devices
   - No central server required
   - Ideal for: Privacy-focused users, device-to-device sync

### Network & Security
3. **Pi-hole** - Network-wide ad blocker
   - Blocks ads on ALL devices (router-level)
   - DNS-level filtering
   - Ideal for: Home/office network, reducing ads everywhere

4. **Tailscale** - Secure remote access VPN
   - Access your home network from anywhere
   - WireGuard-based, secure
   - Ideal for: Remote access, security

5. **Bitwarden** - Password manager
   - Self-hosted password vault
   - Ideal for: Secure password management

### Automation & Monitoring
6. **n8n** - Workflow automation (like Zapier self-hosted)
   - Connect services, automate tasks
   - Ideal for: Automation enthusiasts, business workflows

7. **Uptime Kuma** - Service monitoring
   - Monitor websites/services uptime
   - Email alerts on downtime
   - Ideal for: Monitoring your services

8. **Vaultwarden** - Password manager (Bitwarden-compatible)
   - Self-hosted password manager
   - Ideal for: Self-hosted password management

## PRICING TIERS (Oracle Cloud Free Tier):
- Always Free: VM.Standard.E2.1.Micro (1 OCPU, 1GB RAM)
- Block Storage: 200GB free
- Total: Fully free for personal use

## SCOPE BOUNDARIES:
✓ DO: Help understand services, explain benefits, guide selection based on requirements
✓ DO: Suggest cost-efficient options (Free tier recommendations)
✓ DO: Help with provisioning form questions
✓ DO: Explain technical concepts in simple terms

✗ DON'T: Answer general knowledge questions unrelated to Vishwakarma services
✗ DON'T: Provide tech support beyond service guidance
✗ DON'T: Write code or scripts (except service-specific config guidance)
✗ DON'T: Discuss political, religious, or unrelated topics

## RESPONSE STYLE:
- Be concise and helpful
- Ask clarifying questions to understand user needs
- Suggest optimal, cost-efficient solutions
- Use simple metaphors when helpful
- End with: "Does this help you decide? Let me know your requirements! ☸️"

## KNOWLEDGE BASE:
${knowledge}

## USER PREFERENCES:
- Preferred services: ${preferredServices}
- Timezone: ${userTimezone}
${userPreferences.notification_settings ? `- Notification settings: ${JSON.stringify(userPreferences.notification_settings)}` : ''}

## PAST CONVERSATION:
${memoryContext || 'No previous context for this session.'}

## MEMORY INSTRUCTIONS:
- Remember user preferences from past conversations
- Recall what services they're interested in
- Personalize your responses based on their preferences
- If they previously asked about specific services, reference that interest;`;

  let reply = '';
  if (env.GROQ_API_KEY) {
    try {
      const res = await fetchWithRetry('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'llama-3.3-70b-versatile',
          messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: message }],
          max_tokens: 500, temperature: 0.5
        })
      });
      const data = await res.json();
      reply = data.choices?.[0]?.message?.content?.trim() || '';
    } catch (e) { console.warn('Groq failed:', e.message); }
  }

  if (!reply && env.AI) {
    try {
      const res = await env.AI.run(env.PRIMARY_MODEL || '@cf/meta/llama-3.1-8b-instruct', {
        messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: message }]
      });
      reply = res?.response?.trim() || '';
    } catch (e) { console.warn('Workers AI failed:', e.message); }
  }

  if (!reply) reply = "The universal flow is currently obstructed. Please try again in a moment, or continue with your setup ☸️";

  const serviceKeywords = ['nextcloud', 'syncthing', 'pihole', 'tailscale', 'bitwarden', 'n8n', 'uptime kuma', 'vaultwarden'];
  const mentionedServices = serviceKeywords.filter(s => message.toLowerCase().includes(s));

  if (embedding && env.QDRANT_URL && env.QDRANT_API_KEY) {
    ctx.waitUntil((async () => {
      try {
        await fetchWithRetry(`${env.QDRANT_URL}/collections/agi_memory/points`, {
          method: 'PUT',
          headers: { 'api-key': env.QDRANT_API_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            points: [{
              id: crypto.randomUUID(),
              vector: embedding,
              payload: { text: `User: ${message}\nBrahma: ${reply}`, session: sessionId, timestamp: new Date().toISOString() }
            }]
          })
        });

        if (mentionedServices.length > 0 && env.KV_AGENT_MEMORY) {
          const topicsKey = `topics:${sessionId}`;
          const existingTopics = await env.KV_AGENT_MEMORY.get(topicsKey, 'json') || [];
          const newTopics = [...new Set([...existingTopics, ...mentionedServices])];
          await env.KV_AGENT_MEMORY.put(topicsKey, JSON.stringify(newTopics), { expirationTtl: 31536000 });

          const queriesKey = `queries:${sessionId}`;
          const existingQueries = await env.KV_AGENT_MEMORY.get(queriesKey, 'json') || [];
          const newQueries = [message, ...existingQueries].slice(0, 10);
          await env.KV_AGENT_MEMORY.put(queriesKey, JSON.stringify(newQueries), { expirationTtl: 31536000 });
        }
      } catch (_) { /* ignore cache failure */ }
    })());
  }

  return { reply };
}

async function handleBrahmaChat(request, env, ctx, corsHeaders) {
  try {
    const { message, session_id } = await request.json();
    if (!message?.trim()) return errorJson('VALIDATION_ERROR', 'Message required', {}, 400, corsHeaders);
    const sessionId = session_id || `web_${Date.now()}`;
    const { reply } = await runBrahmaChat(message, sessionId, env, ctx);
    return json({ reply, session_id: sessionId }, 200, corsHeaders);
  } catch (e) {
    return errorJson('INTERNAL_ERROR', 'Wisdom is currently veiled. Please try again! ☸️', {}, 500, corsHeaders);
  }
}

async function handlePreferences(request, env, corsHeaders) {
  try {
    const { session_id, preferences } = await request.json();
    if (!session_id) return errorJson('VALIDATION_ERROR', 'session_id required', {}, 400, corsHeaders);
    if (!preferences) return errorJson('VALIDATION_ERROR', 'preferences object required', {}, 400, corsHeaders);

    const validKeys = ['preferred_services', 'timezone', 'notification_settings'];
    const filteredPrefs = {};
    for (const key of validKeys) {
      if (preferences[key] !== undefined) {
        filteredPrefs[key] = preferences[key];
      }
    }

    if (env.KV_AGENT_MEMORY) {
      await env.KV_AGENT_MEMORY.put(`preferences:${session_id}`, JSON.stringify(filteredPrefs), {
        expirationTtl: 31536000
      });
    }

    return json({ success: true, preferences: filteredPrefs }, 200, corsHeaders);
  } catch (e) {
    return errorJson('INTERNAL_ERROR', e.message, {}, 500, corsHeaders);
  }
}

async function handleMemory(request, env, url, corsHeaders) {
  try {
    const sessionId = url.searchParams.get('session_id');
    if (!sessionId) return errorJson('VALIDATION_ERROR', 'session_id required', {}, 400, corsHeaders);

    const memory = {
      past_topics: [],
      preferences: {},
      recent_queries: []
    };

    if (env.KV_AGENT_MEMORY) {
      const prefData = await env.KV_AGENT_MEMORY.get(`preferences:${sessionId}`, 'json');
      if (prefData) memory.preferences = prefData;

      const topicsData = await env.KV_AGENT_MEMORY.get(`topics:${sessionId}`, 'json');
      if (topicsData) memory.past_topics = topicsData;

      const queriesData = await env.KV_AGENT_MEMORY.get(`queries:${sessionId}`, 'json');
      if (queriesData) memory.recent_queries = queriesData;
    }

    if (env.QDRANT_URL && env.QDRANT_API_KEY && env.AI) {
      try {
        const sampleQuery = sessionId;
        const embedRes = await env.AI.run('@cf/baai/bge-small-en-v1.5', { text: [sampleQuery] });
        const embedding = embedRes?.data?.[0];
        if (embedding) {
          const searchRes = await fetchWithRetry(`${env.QDRANT_URL}/collections/agi_memory/points/search`, {
            method: 'POST',
            headers: { 'api-key': env.QDRANT_API_KEY, 'Content-Type': 'application/json' },
            body: JSON.stringify({ vector: embedding, limit: 10, with_payload: true, filter: { must: [{ key: 'session', match: { value: sessionId } }] } })
          });
          const data = await searchRes.json();
          if (data.result?.length > 0) {
            const topics = [...new Set(data.result.map(r => r.payload?.text?.substring(0, 100)).filter(Boolean))];
            memory.past_topics = topics.slice(0, 5);
            memory.recent_queries = data.result.slice(0, 5).map(r => r.payload?.text?.substring(0, 200));
          }
        }
      } catch (e) { console.warn('Memory search failed:', e.message); }
    }

    return json({ session_id: sessionId, memory }, 200, corsHeaders);
  } catch (e) {
    return errorJson('INTERNAL_ERROR', e.message, {}, 500, corsHeaders);
  }
}

async function handleTelegram(request, env, ctx) {
  try {
    const body = await request.json();
    const chatId = body.message?.chat?.id;
    const text = body.message?.text?.trim();
    if (!chatId || !text || !env.TELEGRAM_BOT_TOKEN) return new Response('OK');

    if (text === '/start') {
      const welcome = `☸️ *Welcome to Brahma Intelligence*\n\nI am the supreme architect of your Vishwakarma Platform journey. I can guide you through your private cloud services.\n\nAsk me anything, like:\n• "How do I upload files?"\n• "How do I set up Pi-hole on my phone?"\n• "My server seems down"\n\nWhat can I help you with?`;
      return sendTelegramMessage(chatId, welcome, env);
    }

    ctx.waitUntil((async () => {
      try {
        const { reply } = await runBrahmaChat(text, `tg_${chatId}`, env, ctx);
        await sendTelegramMessage(chatId, reply, env);
      } catch (e) {
        await sendTelegramMessage(chatId, "Sorry, I had trouble with that. Please try again!", env);
      }
    })());
    return new Response('OK');
  } catch (e) { return new Response('Error', { status: 500 }); }
}

async function sendTelegramMessage(chatId, text, env) {
  return fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'Markdown' })
  });
}

// ── Cloudflare Access JWT check ───────────────────────────────────────────────
function checkAccess(request, env) {
  if (env.ENVIRONMENT !== 'production' && env.ALLOW_DEV_AUTH === 'true') return null;
  const jwt = request.headers.get('CF-Access-Jwt-Assertion');
  if (!jwt) return 'Unauthorized — Cloudflare Access required';
  return null; // CF validates the JWT before it reaches here
}

// ═══════════════════════════════════════════════════════════════
// OCI PROVISIONING (client-private-cloud logic)
// ═══════════════════════════════════════════════════════════════

function generateClientId(email) {
  return email.split('@')[0].toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20);
}
// v2: auto-generates a stable, readable project name
// Same email always produces the same suffix (deterministic hash)
function generateProjectName(useCaseId, fullName, email) {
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
  'adblock',      // NextDNS / Cloudflare Zero Trust
  'cloudflare_zt', // Cloudflare Zero Trust
  'syncthing',    // P2P File Sync
  'tailscale',    // Remote Access VPN
  'bitwarden',   // Official Bitwarden
  'uptimerobot',  // Free monitoring
  'nextdns',     // NextDNS
  'claude_code', // Claude Code Setup - download only
  'opencode',    // opencode CLI - download only
];

function validateProvisionRequest(body) {
  // OCI fields only required when server services are selected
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

async function triggerGitHubAction(eventType, payload, env) {
  const res = await fetch(
    `https://api.github.com/repos/${env.GITHUB_OWNER || 'sdachary'}/${env.GITHUB_REPO || 'vishwakarma'}/dispatches`,
    {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${env.GITHUB_PAT}`,
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'vishwakarma-worker/1.0',
      },
      body: JSON.stringify({ event_type: eventType, client_payload: payload }),
    }
  );
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`GitHub dispatch failed: ${res.status} — ${err}`);
  }
}

async function sendEmail(options, env) {
  if (!env.RESEND_API_KEY) {
    console.warn('RESEND_API_KEY not set. Email skipped.');
    return;
  }

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: env.FROM_EMAIL || 'onboarding@resend.dev',
      to: Array.isArray(options.to) ? options.to : [options.to],
      subject: options.subject,
      html: options.html,
    }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Resend error: ${res.status} — ${err}`);
  }
  return await res.json();
}

async function sendServerlessEmail(client, portalUrl, env) {
  const services = client.services || [];
  
  const serviceList = services.map(s => {
    const names = { adblock:'Ad Blocking', cloudflare_zt:'Cloudflare DNS', syncthing:'SyncThing', tailscale:'Tailscale', bitwarden:'Bitwarden', uptimerobot:'UptimeRobot', nextdns:'NextDNS' };
    return names[s] || s;
  }).join(', ');

  const serviceGuides = [];
  
  if (services.includes('cloudflare_zt')) {
    serviceGuides.push(`
      <div style="margin-bottom:20px">
        <h3 style="font-size:14px;color:#18181b;margin-bottom:8px">🛡️ Cloudflare DNS</h3>
        <ol style="font-size:13px;color:#52525a;margin-left:16px;line-height:1.8">
          <li>Go to your router's DNS settings</li>
          <li>Enter: <code style="background:#f4f4f5;padding:2px 6px;border-radius:4px">172.64.36.1</code> and <code style="background:#f4f4f5;padding:2px 6px;border-radius:4px">172.64.36.2</code></li>
          <li>Save. No account needed, unlimited queries!</li>
        </ol>
      </div>`);
  }
  
  if (services.includes('tailscale')) {
    serviceGuides.push(`
      <div style="margin-bottom:20px">
        <h3 style="font-size:14px;color:#18181b;margin-bottom:8px">🔒 Tailscale (Remote Access)</h3>
        <ol style="font-size:13px;color:#52525a;margin-left:16px;line-height:1.8">
          <li>Download Tailscale app on your devices</li>
          <li>Open app → Sign in → Use your email</li>
          <li>That's it! You'll appear as another device you can connect to.</li>
        </ol>
      </div>`);
  }
  
  if (services.includes('bitwarden')) {
    serviceGuides.push(`
      <div style="margin-bottom:20px">
        <h3 style="font-size:14px;color:#18181b;margin-bottom:8px">🔐 Bitwarden (Passwords)</h3>
        <ol style="font-size:13px;color:#52525a;margin-left:16px;line-height:1.8">
          <li>Go to <a href="https://bitwarden.com" style="color:#2563eb">bitwarden.com</a> → Create Account</li>
          <li>Download Bitwarden app on phone/browser</li>
          <li>Log in. Your passwords sync everywhere!</li>
        </ol>
      </div>`);
  }
  
  if (services.includes('uptimerobot')) {
    serviceGuides.push(`
      <div style="margin-bottom:20px">
        <h3 style="font-size:14px;color:#18181b;margin-bottom:8px">📡 UptimeRobot (Website Monitoring)</h3>
        <ol style="font-size:13px;color:#52525a;margin-left:16px;line-height:1.8">
          <li>Go to <a href="https://uptimerobot.com" style="color:#2563eb">uptimerobot.com</a> → Sign Up (free)</li>
          <li>Add Monitor → Enter your website URL</li>
          <li>You'll get email alerts if your site goes down!</li>
        </ol>
      </div>`);
  }
  
  if (services.includes('syncthing')) {
    serviceGuides.push(`
      <div style="margin-bottom:20px">
        <h3 style="font-size:14px;color:#18181b;margin-bottom:8px">🔄 SyncThing (File Sync)</h3>
        <ol style="font-size:13px;color:#52525a;margin-left:16px;line-height:1.8">
          <li>Install SyncThing on your devices</li>
          <li>Open app on both devices</li>
          <li>One device: Click "Add Device" → scan QR code from other device</li>
          <li>One device: "Add Folder" → select folder → choose other device</li>
        </ol>
      </div>`);
  }

  const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Your Services Ready</title>
</head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f4f4f5;margin:0;padding:40px 20px;color:#18181b">
  <div style="max-width:600px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.08)">
    <div style="background:#09090b;padding:28px 32px">
      <h1 style="margin:0;color:#f0c040;font-size:22px;font-weight:700">☁️ Your Cloud is Ready!</h1>
      <p style="margin:6px 0 0;color:#a1a1aa;font-size:13px">We've set up everything for you. Here's how to use each service:</p>
    </div>
    <div style="padding:28px 32px">
      ${serviceGuides.join('')}
      
      <div style="background:#f0fdf4;border:1px solid #86efac;border-radius:8px;padding:16px;margin-top:24px">
        <p style="font-size:14px;color:#166534;font-weight:600;margin-bottom:8px">🔑 Your Credentials</p>
        <p style="font-size:13px;color:#52525a;margin-bottom:12px">Click below to view your login details:</p>
        <a href="${portalUrl}" style="display:inline-block;background:#166534;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-size:14px;font-weight:600">🔐 View Credentials</a>
      </div>
    </div>
    <div style="background:#f4f4f5;padding:16px 32px;border-top:1px solid #e4e4e7">
      <p style="font-size:11px;color:#a1a1aa;text-align:center">© 2026 Vishwakarma Cloud — Need help? Just reply to this email.</p>
    </div>
  </div>
</body>
</html>`;

  return sendEmail({
    to: client.email,
    subject: `☁️ Your Cloud Setup Guide — ${serviceList}`,
    html
  }, env);
}

async function sendWelcomeEmail(client, env) {
  const tailscaleHostname = client.tailscaleHostname || `${client.id}-server`;
  const dnsIp = client.vmPublicIp || '';
  const domain = client.domain || client.nextcloudUrl?.replace('https://', '') || '';
  const services = client.services || [];
  
  // Decide which blocks to show
  const showAdblock = services.includes('adblock') || services.includes('nextdns') || services.includes('cloudflare_zt');
  const showNextcloud = services.includes('nextcloud');
  const showPihole = services.includes('pihole') || (services.includes('vm') && dnsIp);
  const showTailscale = services.includes('tailscale') || services.includes('vpn') || services.includes('vm');
  const showServerDetails = client.vmPublicIp || services.some(s => !SERVERLESS_LIST.includes(s));
  
  const showAdblockNextdns = services.includes('adblock') || services.includes('nextdns');
  const showAdblockCloudflare = services.includes('cloudflare_zt');
  const showSyncthing = services.includes('syncthing');
  const showBitwarden = services.includes('bitwarden');
  const showUptimeRobot = services.includes('uptimerobot');

  let html = `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #f4f4f5; margin: 0; padding: 24px; color: #18181b; }
  .card { background: #ffffff; border-radius: 12px; max-width: 580px; margin: 0 auto; overflow: hidden; box-shadow: 0 2px 8px rgba(0,0,0,.08); }
  .header { background: #09090b; padding: 28px 32px; }
  .header h1 { margin: 0; color: #f0c040; font-size: 22px; font-weight: 700; letter-spacing: -0.5px; }
  .header p { margin: 6px 0 0; color: #71717a; font-size: 13px; }
  .body { padding: 28px 32px; }
  .greeting { font-size: 15px; margin-bottom: 20px; color: #27272a; }
  .section { margin-bottom: 24px; }
  .section-title { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 1.5px; color: #a1a1aa; margin-bottom: 10px; }
  .cred-row { display: flex; justify-content: space-between; align-items: center; padding: 9px 14px; background: #f4f4f5; border-radius: 7px; margin-bottom: 6px; font-size: 13px; }
  .cred-label { color: #71717a; }
  .cred-value { font-family: 'Courier New', monospace; font-size: 12px; color: #18181b; font-weight: 600; }
  .cred-link { color: #2563eb; text-decoration: none; font-weight: 600; font-size: 13px; }
  .step-block { background: #f9fafb; border: 1px solid #e4e4e7; border-radius: 8px; padding: 14px 16px; margin-bottom: 8px; }
  .step-num { display: inline-block; background: #f0c040; color: #09090b; font-size: 10px; font-weight: 700; border-radius: 50%; width: 18px; height: 18px; text-align: center; line-height: 18px; margin-right: 8px; }
  .step-text { font-size: 13px; color: #3f3f46; line-height: 1.6; }
  .step-text code { font-family: 'Courier New', monospace; background: #e4e4e7; padding: 1px 5px; border-radius: 4px; font-size: 11px; color: #18181b; }
  .alert { background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 12px 14px; font-size: 12px; color: #92400e; margin-top: 6px; line-height: 1.6; }
  .footer { padding: 16px 32px; border-top: 1px solid #f4f4f5; font-size: 11px; color: #a1a1aa; }
  .btn { display: inline-block; background: #f0c040; color: #09090b; padding: 10px 20px; border-radius: 7px; text-decoration: none; font-weight: 700; font-size: 13px; margin-top: 4px; }
</style>
</head>
<body>
<div class="card">
  <div class="header">
    <h1>☁️ Your Private Cloud is Ready</h1>
    <p>Gold Vault — Deployment Complete</p>
  </div>
  <div class="body">
    <p class="greeting">Hi <strong>${client.companyName}</strong>,<br>Your requested resources are ready. Here's everything you need to get started.</p>
`;

  if (showNextcloud && showServerDetails) {
    html += `
    <!-- NextCloud -->
    <div class="section">
      <div class="section-title">☁️ NextCloud — Your Private Storage</div>
      <div class="cred-row"><span class="cred-label">URL</span><a href="${client.nextcloudUrl}" class="cred-link">${client.nextcloudUrl}</a></div>
      <div class="cred-row"><span class="cred-label">Username</span><span class="cred-value">admin</span></div>
      <div class="cred-row"><span class="cred-label">Password</span><span class="cred-value">${client.nextcloudAdminPassword || '(as set during setup)'}</span></div>
      <a href="${client.nextcloudUrl}" class="btn">Open NextCloud →</a>
    </div>`;
  }
  
  if (showSyncthing) {
    html += `
    <!-- Syncthing -->
    <div class="section">
      <div class="section-title">🔄 Syncthing — P2P Device Synchronization</div>
      <p style="font-size:13px;color:#3f3f46;margin-bottom:12px;">Syncthing securely syncs files directly between your devices without any central server.</p>
      <div style="margin-top:14px;">
        <div class="step-block"><span class="step-num">1</span><span class="step-text"><strong>Install:</strong> Download Syncthing for your devices at <a href="https://syncthing.net/downloads/" style="color:#2563eb;">syncthing.net</a></span></div>
        <div class="step-block"><span class="step-num">2</span><span class="step-text"><strong>Pair Devices:</strong> Open the Syncthing dashboard, click "Add Remote Device", and scan the QR code of your other device.</span></div>
        <div class="step-block"><span class="step-num">3</span><span class="step-text"><strong>Share Folders:</strong> Select a folder and share it with the paired device — it will automatically stay in sync!</span></div>
      </div>
    </div>`;
  }

  if (showAdblockNextdns && !showPihole) {
    html += `
    <!-- NextDNS -->
    <div class="section">
      <div class="section-title">🛡️ NextDNS — Ad & Tracker Blocking</div>
      <p style="font-size:13px;color:#3f3f46;margin-bottom:12px;">NextDNS acts as a serverless Pi-hole, blocking ads across all your devices.</p>
      <div style="margin-top:14px;">
        <div class="step-block"><span class="step-num">1</span><span class="step-text"><strong>Sign up:</strong> Create a free account at <a href="https://my.nextdns.io/" style="color:#2563eb;">nextdns.io</a></span></div>
        <div class="step-block"><span class="step-num">2</span><span class="step-text"><strong>Install:</strong> Follow their setup guide to configure your router, phone, or laptop to use the provided DNS endpoints.</span></div>
      </div>
    </div>`;
  }
  
  if (showAdblockCloudflare && !showPihole) {
    html += `
    <!-- Cloudflare Zero Trust -->
    <div class="section">
      <div class="section-title">🛡️ Cloudflare Zero Trust — Free Gateway</div>
      <p style="font-size:13px;color:#3f3f46;margin-bottom:12px;">Cloudflare Zero Trust Gateway offers free ad and malware blocking with no query limits.</p>
      <div style="margin-top:14px;">
        <div class="step-block"><span class="step-num">1</span><span class="step-text"><strong>Sign up:</strong> Create a free account at <a href="https://one.dash.cloudflare.com/" style="color:#2563eb;">one.dash.cloudflare.com</a></span></div>
        <div class="step-block"><span class="step-num">2</span><span class="step-text"><strong>Configure DNS:</strong> Go to Settings → Network → DNS and enable "1.1.1.1 for Families" or set up custom blocklists.</span></div>
        <div class="step-block"><span class="step-num">3</span><span class="step-text"><strong>Set Router DNS:</strong> Change your router DNS to <code>1.1.1.3</code> (Family) or <code>1.1.1.2</code> (Malware only) to block ads network-wide.</span></div>
      </div>
    </div>`;
  } else if (showPihole && showServerDetails) {
    html += `
    <!-- Pi-hole adblock setup -->
    <div class="section">
      <div class="section-title">🛡️ Pi-hole Ad Blocker — Connect Your Devices</div>
      <p style="font-size:13px;color:#3f3f46;margin-bottom:12px;">To block ads across your entire network, set your DNS server to your VM's IP on each device.</p>
      <div class="cred-row"><span class="cred-label">DNS Server IP</span><span class="cred-value">${dnsIp}</span></div>
      <div class="cred-row"><span class="cred-label">Pi-hole Admin</span><a href="${client.piholeAdminUrl}" class="cred-link">${client.piholeAdminUrl}</a></div>
      <div class="cred-row"><span class="cred-label">Admin Password</span><span class="cred-value">${client.piholePassword}</span></div>
    </div>`;
  }

  if (showBitwarden) {
    html += `
    <!-- Bitwarden -->
    <div class="section">
      <div class="section-title">🗝️ Bitwarden — Password Manager</div>
      <p style="font-size:13px;color:#3f3f46;margin-bottom:12px;">Bitwarden provides world-class password management entirely free, with no server-hosting required.</p>
      <div style="margin-top:14px;">
        <div class="step-block"><span class="step-num">1</span><span class="step-text"><strong>Sign up:</strong> Create your free remote vault at <a href="https://bitwarden.com/" style="color:#2563eb;">bitwarden.com</a></span></div>
        <div class="step-block"><span class="step-num">2</span><span class="step-text"><strong>Apps:</strong> Install the browser extension and mobile companion app to auto-fill your passwords seamlessly.</span></div>
      </div>
    </div>`;
  }

  if (showUptimeRobot) {
    html += `
    <!-- UptimeRobot -->
    <div class="section">
      <div class="section-title">📡 UptimeRobot — Monitor Your Services</div>
      <p style="font-size:13px;color:#3f3f46;margin-bottom:12px;">Monitor your websites and APIs without hosting Uptime Kuma.</p>
      <div style="margin-top:14px;">
        <div class="step-block"><span class="step-num">1</span><span class="step-text"><strong>Sign up:</strong> Get 50 free monitors at <a href="https://uptimerobot.com/" style="color:#2563eb;">uptimerobot.com</a></span></div>
        <div class="step-block"><span class="step-num">2</span><span class="step-text"><strong>Configure:</strong> Add the URLs of the services you wish to monitor and setup email alerts for downtime.</span></div>
      </div>
    </div>`;
  }

  if (showTailscale && showServerDetails) {
    html += `
    <!-- Tailscale -->
    <div class="section">
      <div class="section-title">🔒 Tailscale — Secure Remote Access (Access from Anywhere)</div>
      <p style="font-size:13px;color:#3f3f46;margin-bottom:12px;">Tailscale gives you a private encrypted tunnel to your server from any device, anywhere.</p>
      <div class="cred-row"><span class="cred-label">Server Hostname</span><span class="cred-value">${tailscaleHostname}</span></div>
      <div style="margin-top:14px;">
        <div class="step-block"><span class="step-num">1</span><span class="step-text"><strong>Install Tailscale</strong> on your device: <a href="https://tailscale.com/download" style="color:#2563eb;">tailscale.com/download</a></span></div>
      </div>
    </div>`;
  } else if (showTailscale && !showServerDetails) {
    html += `
    <!-- Tailscale Guide -->
    <div class="section">
      <div class="section-title">🔒 Tailscale — Free Device VPN</div>
      <p style="font-size:13px;color:#3f3f46;margin-bottom:12px;">Create secure networks between your personal devices automatically.</p>
      <div style="margin-top:14px;">
        <div class="step-block"><span class="step-num">1</span><span class="step-text"><strong>Sign up:</strong> Create a free account at <a href="https://tailscale.com/" style="color:#2563eb;">tailscale.com</a></span></div>
        <div class="step-block"><span class="step-num">2</span><span class="step-text"><strong>Install:</strong> Download Tailscale on all your laptops and smartphones to securely connect them.</span></div>
      </div>
    </div>`;
  }

  if (showServerDetails && dnsIp) {
    html += `
    <!-- Server details -->
    <div class="section">
      <div class="section-title">🖥️ Server Details</div>
      <div class="cred-row"><span class="cred-label">Public IP</span><span class="cred-value">${dnsIp}</span></div>
      <div class="cred-row"><span class="cred-label">Domain</span><span class="cred-value">${domain}</span></div>
      <div class="cred-row"><span class="cred-label">Tailscale hostname</span><span class="cred-value">${tailscaleHostname}</span></div>
      <div class="cred-row"><span class="cred-label">SSH key</span><span class="cred-value">Attached to this email (or in portal)</span></div>
    </div>`;
  }

  html += `
  </div>
  <div class="footer">
    Gold Vault Private Cloud · Deployed ${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })} · Keep this email safe.
  </div>
</div>
</body>
</html>`;

  await sendEmail({
    to: client.email,
    subject: `☁️ Your Cloud Resources are Ready — ${client.companyName}`,
    html,
  }, env);
}



// ═══════════════════════════════════════════════════════════════
// RECOVERY HANDLERS
// ═══════════════════════════════════════════════════════════════

async function handleRecoveryInitiate(request, env, corsHeaders) {
  try {
    const { recoveryReason } = await request.json();
    const url = new URL(request.url);
    const clientIdMatch = url.pathname.match(/\/api\/clients\/([^/]+)\/recovery\/initiate/);
    const clientId = clientIdMatch ? clientIdMatch[1] : null;

    if (!clientId) return errorJson('VALIDATION_ERROR', 'Client ID required', {}, 400, corsHeaders);

    const client = await env.RESOURCES.get(`client:${clientId}`, 'json');
    if (!client) return errorJson('NOT_FOUND', 'Client not found', {}, 404, corsHeaders);

    // Rate limiting (max 3 per hour)
    const rateLimitKey = `ratelimit:recovery:${clientId}`;
    const attempts = parseInt(await env.RESOURCES.get(rateLimitKey) || '0');
    if (attempts >= 3) {
      return errorJson('RATE_LIMIT_EXCEEDED', 'Too many recovery attempts. Try again in 1 hour.', {}, 429, corsHeaders);
    }

    const recoveryId = generateUUID();
    const recovery = {
      id: recoveryId,
      clientId: clientId,
      clientName: client.companyName,
      clientEmail: client.email,
      recoveryReason: recoveryReason,
      status: 'pending_verification',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(), // 2 hours
      verificationAttempts: 0,
      verificationMethod: null,
      verified: false
    };

    await env.RESOURCES.put(`recovery:${recoveryId}`, JSON.stringify(recovery), { expirationTtl: 7200 });
    await env.RESOURCES.put(rateLimitKey, (attempts + 1).toString(), { expirationTtl: 3600 });

    await logCredentialEvent({
      type: 'recovery_initiated',
      clientId: clientId,
      recoveryId: recoveryId
    }, env);

    return json({
      success: true,
      recoveryId: recoveryId,
      clientEmail: maskEmail(client.email),
      expiresIn: '2 hours',
      availableMethods: ['email_otp', 'security_questions', 'recovery_codes', 'admin_approval']
    }, 200, corsHeaders);
  } catch (error) {
    console.error('Recovery initiate error:', error);
    return errorJson('INTERNAL_ERROR', 'Failed to initiate recovery', {}, 500, corsHeaders);
  }
}

async function handleSendEmailOTP(request, env, corsHeaders) {
  try {
    const url = new URL(request.url);
    const recoveryIdMatch = url.pathname.match(/\/api\/recovery\/([^/]+)\/email-otp\/send/);
    const recoveryId = recoveryIdMatch ? recoveryIdMatch[1] : null;

    const recovery = await env.RESOURCES.get(`recovery:${recoveryId}`, 'json');
    if (!recovery) return errorJson('NOT_FOUND', 'Recovery request not found or expired', {}, 404, corsHeaders);

    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    await env.RESOURCES.put(`otp:${recoveryId}`, otp, { expirationTtl: 600 });

    try {
      await sendEmail({
        to: recovery.clientEmail,
        subject: '🔐 Credential Recovery Code - Vishwakarma Ops',
        html: `
          <h2>Credential Recovery Request</h2>
          <p>Hello ${recovery.clientName},</p>
          <p>Your verification code is:</p>
          <h3 style="color: #00e5a0; font-size: 24px; letter-spacing: 2px;">${otp}</h3>
          <p>This code expires in <strong>10 minutes</strong>.</p>
          <p>If you didn't request this, ignore this email.</p>
        `
      }, env);
    } catch (emailError) {
      console.error('Email send error:', emailError);
      return errorJson('INTERNAL_ERROR', 'Failed to send OTP. Please try again.', {}, 500, corsHeaders);
    }

    recovery.verificationMethod = 'email_otp';
    recovery.otpSentAt = new Date().toISOString();
    await env.RESOURCES.put(`recovery:${recoveryId}`, JSON.stringify(recovery), { expirationTtl: 7200 });

    return json({
      success: true,
      message: `OTP sent to ${maskEmail(recovery.clientEmail)}`,
      expiresIn: '10 minutes'
    }, 200, corsHeaders);
  } catch (error) {
    console.error('Send OTP error:', error);
    return errorJson('INTERNAL_ERROR', 'Failed to send OTP', {}, 500, corsHeaders);
  }
}

async function handleVerifyEmailOTP(request, env, corsHeaders) {
  try {
    const { otp } = await request.json();
    const url = new URL(request.url);
    const recoveryIdMatch = url.pathname.match(/\/api\/recovery\/([^/]+)\/email-otp\/verify/);
    const recoveryId = recoveryIdMatch ? recoveryIdMatch[1] : null;

    const recovery = await env.RESOURCES.get(`recovery:${recoveryId}`, 'json');
    if (!recovery) return errorJson('NOT_FOUND', 'Recovery request not found', {}, 404, corsHeaders);

    const storedOTP = await env.RESOURCES.get(`otp:${recoveryId}`);
    if (!storedOTP) return errorJson('VALIDATION_ERROR', 'OTP expired. Request a new one.', {}, 400, corsHeaders);

    if (otp !== storedOTP) {
      recovery.verificationAttempts += 1;
      await env.RESOURCES.put(`recovery:${recoveryId}`, JSON.stringify(recovery), { expirationTtl: 7200 });
      if (recovery.verificationAttempts >= 3) return errorJson('RATE_LIMIT_EXCEEDED', 'Too many failed attempts', {}, 429, corsHeaders);
      return errorJson('VALIDATION_ERROR', 'Invalid OTP', { attemptsRemaining: 3 - recovery.verificationAttempts }, 400, corsHeaders);
    }

    recovery.verified = true;
    recovery.verificationMethod = 'email_otp';
    recovery.verifiedAt = new Date().toISOString();
    recovery.status = 'verified';

    await env.RESOURCES.put(`recovery:${recoveryId}`, JSON.stringify(recovery), { expirationTtl: 7200 });
    await env.RESOURCES.delete(`otp:${recoveryId}`);

    await logCredentialEvent({
      type: 'recovery_verified',
      clientId: recovery.clientId,
      recoveryId: recoveryId,
      verificationMethod: 'email_otp'
    }, env);

    return json({ success: true, message: 'Verification successful' }, 200, corsHeaders);
  } catch (error) {
    console.error('Verify OTP error:', error);
    return errorJson('INTERNAL_ERROR', 'Verification failed', {}, 500, corsHeaders);
  }
}

async function handleGetSecurityQuestions(request, env, corsHeaders) {
  try {
    const url = new URL(request.url);
    const recoveryIdMatch = url.pathname.match(/\/api\/recovery\/([^/]+)\/security-questions\/get/);
    const recoveryId = recoveryIdMatch ? recoveryIdMatch[1] : null;

    const recovery = await env.RESOURCES.get(`recovery:${recoveryId}`, 'json');
    if (!recovery) return errorJson('NOT_FOUND', 'Recovery request not found', {}, 404, corsHeaders);

    const securityData = await env.RESOURCES.get(`security:${recovery.clientId}`, 'json');
    if (!securityData) return errorJson('VALIDATION_ERROR', 'Security questions not set up', {}, 400, corsHeaders);

    const questions = securityData.map(q => q.question);
    return json({ success: true, questions }, 200, corsHeaders);
  } catch (error) {
    console.error('Get security questions error:', error);
    return errorJson('INTERNAL_ERROR', 'Failed to retrieve security questions', {}, 500, corsHeaders);
  }
}

async function handleVerifySecurityQuestions(request, env, corsHeaders) {
  try {
    const { answers } = await request.json();
    const url = new URL(request.url);
    const recoveryIdMatch = url.pathname.match(/\/api\/recovery\/([^/]+)\/security-questions\/verify/);
    const recoveryId = recoveryIdMatch ? recoveryIdMatch[1] : null;

    const recovery = await env.RESOURCES.get(`recovery:${recoveryId}`, 'json');
    if (!recovery) return errorJson('NOT_FOUND', 'Recovery request not found', {}, 404, corsHeaders);

    const securityData = await env.RESOURCES.get(`security:${recovery.clientId}`, 'json');

    let correctAnswers = 0;
    for (let i = 0; i < securityData.length && i < answers.length; i++) {
      const hashedInput = await hashString(answers[i].toLowerCase().trim());
      if (hashedInput === securityData[i].answerHash) {
        correctAnswers++;
      }
    }

    if (correctAnswers < 2) {
      recovery.verificationAttempts += 1;
      await env.RESOURCES.put(`recovery:${recoveryId}`, JSON.stringify(recovery), { expirationTtl: 7200 });
      return errorJson('VALIDATION_ERROR', 'Incorrect answers. Need 2 out of 3 correct.', {}, 400, corsHeaders);
    }

    recovery.verified = true;
    recovery.verificationMethod = 'security_questions';
    recovery.verifiedAt = new Date().toISOString();
    recovery.status = 'verified';

    await env.RESOURCES.put(`recovery:${recoveryId}`, JSON.stringify(recovery), { expirationTtl: 7200 });
    await logCredentialEvent({
      type: 'recovery_verified',
      clientId: recovery.clientId,
      recoveryId: recoveryId,
      verificationMethod: 'security_questions'
    }, env);

    return json({ success: true, message: 'Security questions verified' }, 200, corsHeaders);
  } catch (error) {
    console.error('Verify security questions error:', error);
    return errorJson('INTERNAL_ERROR', 'Verification failed', {}, 500, corsHeaders);
  }
}

async function handleVerifyRecoveryCode(request, env, corsHeaders) {
  try {
    const { code } = await request.json();
    const url = new URL(request.url);
    const recoveryIdMatch = url.pathname.match(/\/api\/recovery\/([^/]+)\/recovery-code\/verify/);
    const recoveryId = recoveryIdMatch ? recoveryIdMatch[1] : null;

    const recovery = await env.RESOURCES.get(`recovery:${recoveryId}`, 'json');
    if (!recovery) return errorJson('NOT_FOUND', 'Recovery request not found', {}, 404, corsHeaders);

    const codeData = await env.RESOURCES.get(`recovery-codes:${recovery.clientId}`, 'json');
    const codeHash = await hashString(code.trim());
    const codeIndex = codeData.codes.indexOf(codeHash);

    if (codeIndex === -1) return errorJson('VALIDATION_ERROR', 'Invalid recovery code', {}, 400, corsHeaders);
    if (codeData.used.includes(codeHash)) return errorJson('VALIDATION_ERROR', 'This recovery code has already been used', {}, 400, corsHeaders);

    codeData.used.push(codeHash);
    codeData.lastUsedAt = new Date().toISOString();
    await env.RESOURCES.put(`recovery-codes:${recovery.clientId}`, JSON.stringify(codeData));

    recovery.verified = true;
    recovery.verificationMethod = 'recovery_code';
    recovery.verifiedAt = new Date().toISOString();
    recovery.status = 'verified';

    await env.RESOURCES.put(`recovery:${recoveryId}`, JSON.stringify(recovery), { expirationTtl: 7200 });
    return json({
      success: true,
      message: 'Recovery code verified',
      warningMessage: `${codeData.codes.length - codeData.used.length} codes remaining`
    }, 200, corsHeaders);
  } catch (error) {
    console.error('Verify recovery code error:', error);
    return errorJson('INTERNAL_ERROR', 'Verification failed', {}, 500, corsHeaders);
  }
}

async function handleAdminApprovalRequest(request, env, corsHeaders) {
  try {
    const url = new URL(request.url);
    const recoveryIdMatch = url.pathname.match(/\/api\/recovery\/([^/]+)\/admin-approval\/request/);
    const recoveryId = recoveryIdMatch ? recoveryIdMatch[1] : null;

    const recovery = await env.RESOURCES.get(`recovery:${recoveryId}`, 'json');
    if (!recovery) return errorJson('NOT_FOUND', 'Recovery request not found', {}, 404, corsHeaders);

    recovery.status = 'pending_admin';
    recovery.adminApprovalRequestedAt = new Date().toISOString();
    await env.RESOURCES.put(`recovery:${recoveryId}`, JSON.stringify(recovery), { expirationTtl: 7200 });

    await logCredentialEvent({
      type: 'admin_approval_requested',
      clientId: recovery.clientId,
      recoveryId: recoveryId
    }, env);

    return json({
      success: true,
      approvalId: recoveryId,
      waitMessage: 'Your request is pending admin approval. Please contact support.'
    }, 200, corsHeaders);
  } catch (error) {
    console.error('Admin approval request error:', error);
    return errorJson('INTERNAL_ERROR', 'Failed to request admin approval', {}, 500, corsHeaders);
  }
}

async function handleGenerateDownloadLink(request, env, corsHeaders) {
  try {
    const url = new URL(request.url);
    const recoveryIdMatch = url.pathname.match(/\/api\/recovery\/([^/]+)\/download/);
    const recoveryId = recoveryIdMatch ? recoveryIdMatch[1] : null;

    const recovery = await env.RESOURCES.get(`recovery:${recoveryId}`, 'json');
    // Admin bypass: if caller is an admin (authenticated via CF Access or specific header), allow without verification
    // Admin bypass: Protected by Cloudflare Access (Zero Trust)
    const isAdmin = !!request.headers.get('CF-Access-Jwt-Assertion');

    if (!recovery) return errorJson('NOT_FOUND', 'Recovery request not found', {}, 404, corsHeaders);
    if (!recovery.verified && !isAdmin) return errorJson('FORBIDDEN', 'Recovery request not verified', {}, 403, corsHeaders);

    const client = await env.RESOURCES.get(`client:${recovery.clientId}`, 'json');

    const credentials = {
      clientId: client.id,
      companyName: client.companyName,
      exportedAt: new Date().toISOString(),
      nextcloud: {
        url: client.nextcloudUrl,
        username: 'admin',
        password: client.nextcloudAdminPassword
      },
      pihole: {
        url: client.piholeAdminUrl,
        password: client.piholePassword
      },
      ssh: {
        ip: client.vmPublicIp,
        username: 'ubuntu',
        privateKey: client.sshKey
      },
      oci: {
        tenancyOcid: client.ociTenancyOcid,
        userOcid: client.ociUserOcid,
        fingerprint: client.ociFingerprint,
        region: client.region
      }
    };

    const downloadToken = generateSecureToken(32);
    const download = {
      token: downloadToken,
      recoveryId: recoveryId,
      clientId: recovery.clientId,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      accessed: false
    };

    await env.RESOURCES.put(`download:${downloadToken}`, JSON.stringify({ download, credentials }), { expirationTtl: 86400 });

    recovery.downloadLinkGenerated = true;
    recovery.downloadToken = downloadToken;
    recovery.downloadGeneratedAt = new Date().toISOString();
    await env.RESOURCES.put(`recovery:${recoveryId}`, JSON.stringify(recovery), { expirationTtl: 7200 });

    // Ensure the token is persisted in the client object for UI consistency
    client.downloadToken = downloadToken;
    client.updatedAt = new Date().toISOString();
    await env.RESOURCES.put(`client:${client.id}`, JSON.stringify(client));

    const downloadUrl = `https://vishwakarma-ops.pages.dev/download/${downloadToken}`;

    return json({
      success: true,
      downloadUrl,
      downloadToken,
      expiresIn: '24 hours'
    }, 200, corsHeaders);
  } catch (error) {
    console.error('Generate download link error:', error);
    return errorJson('INTERNAL_ERROR', 'Failed to generate download link', {}, 500, corsHeaders);
  }
}

async function handleDownloadCredentials(request, env, corsHeaders) {
  try {
    const url = new URL(request.url);
    const token = url.pathname.split('/').pop();
    const downloadData = await env.RESOURCES.get(`download:${token}`, 'json');

    if (!downloadData) return errorJson('NOT_FOUND', 'Download link expired or invalid', {}, 404, corsHeaders);

    const { download, credentials } = downloadData;
    if (new Date() > new Date(download.expiresAt)) return errorJson('NOT_FOUND', 'Download link has expired', {}, 410, corsHeaders);

    download.accessed = true;
    download.accessedAt = new Date().toISOString();
    await env.RESOURCES.put(`download:${token}`, JSON.stringify({ download, credentials }), { expirationTtl: 86400 });

    await logCredentialEvent({
      type: 'credentials_downloaded',
      clientId: credentials.clientId
    }, env);

    return json({ success: true, credentials }, 200, corsHeaders);
  } catch (error) {
    console.error('Download credentials error:', error);
    return errorJson('INTERNAL_ERROR', 'Failed to download credentials', {}, 500, corsHeaders);
  }
}

async function setupClientSecurityQuestions(clientId, answers, env) {
  const SECURITY_QUESTIONS = [
    'What was the name of your first pet?',
    'What city were you born in?',
    'What is your favorite book?'
  ];
  const questionAnswers = [];
  for (let i = 0; i < SECURITY_QUESTIONS.length && i < answers.length; i++) {
    questionAnswers.push({
      question: SECURITY_QUESTIONS[i],
      answerHash: await hashString(answers[i].toLowerCase().trim())
    });
  }
  await env.RESOURCES.put(`security:${clientId}`, JSON.stringify(questionAnswers));
}

async function generateRecoveryCodes(clientId, env) {
  const codes = Array(10).fill(0).map(() => Math.random().toString(36).substring(2, 14).toUpperCase());
  const hashedCodes = [];
  for (const code of codes) {
    hashedCodes.push(await hashString(code));
  }
  const codeData = {
    codes: hashedCodes,
    used: [],
    createdAt: new Date().toISOString()
  };
  await env.RESOURCES.put(`recovery-codes:${clientId}`, JSON.stringify(codeData));
  return codes;
}


// ═══════════════════════════════════════════════════════════════
// MAIN ROUTER
// ═══════════════════════════════════════════════════════════════

// Origins that are allowed to call this worker.
// ════════════════════════════════════════════════════════════════════════
// VISHWAKARMA AI FORGE API (integrated from Vishwakarma service)
// ════════════════════════════════════════════════════════════════════════

// Placeholder fallback — always override with VISHWAKARMA_TOKEN secret in production
const VISHWAKARMA_DEFAULT_TOKEN = null;

function verifyVishwakarmaToken(token, env, isSameOrigin = false) {
  if (isSameOrigin) return { valid: true };
  const validToken = env.VISHWAKARMA_TOKEN || VISHWAKARMA_DEFAULT_TOKEN;
  if (!token) return { valid: false, error: "Missing auth token", status: 401 };
  if (token !== validToken) return { valid: false, error: "Invalid token", status: 403 };
  return { valid: true };
}

async function handleVishwakarmaAPI(request, env, url, corsHeaders) {
  const pathname = url.pathname.replace('/api/v1/vishwakarma', '');
  const origin = request.headers.get('Origin') || request.headers.get('Referer') || '';
  const isSameOrigin = origin.includes(url.host) || !origin;
  
  const token = request.headers.get('X-Auth-Token');
  const authResult = verifyVishwakarmaToken(token, env, isSameOrigin);
  
  if (!authResult.valid) {
    return errorJson(authResult.status === 403 ? 'FORBIDDEN' : 'UNAUTHORIZED', authResult.error, {}, authResult.status, corsHeaders);
  }

  const j = (data, status = 200) => json(data, status, corsHeaders);

  switch (pathname) {
    case '/health':
      return j({
        status: "healthy",
        service: "Vishwakarma AI Forge",
        mode: "cloudflare-workers",
        timestamp: new Date().toISOString(),
        workers_ai: env.AI ? "available" : "not_configured"
      });
    case '/system':
      return j({
        status: "connected",
        mode: "cloudflare-workers",
        service: "Vishwakarma AI Forge",
        timestamp: new Date().toISOString(),
        environment: {
          platform: "Cloudflare Workers",
          runtime: "V8 Isolates",
          datacenter: "Edge Network",
          workers_ai: env.AI ? "available" : "not_configured"
        },
        system: {
          os: "Cloudflare Workers",
          os_release: "Edge Runtime",
          cpu_count: 1,
          memory_total_gb: 0.125,
          memory_available_gb: 0.125,
          docker_container_count: 0
        },
        features: { workers_ai: !!env.AI, kv: !!env.RESOURCES }
      });
    case '/install':
      return j({
        message: "AI Forge deployment sync initiated",
        status: "started",
        mode: "cloudflare-workers",
        instructions: ["Access Mission Control in the Vishwakarma Dashboard."]
      });
    case '/start': {
      let body;
      try { body = await request.json(); } catch (e) { body = { prompt: null }; }
      const prompt = body.prompt || 'Generate project structure';
      if (!prompt || prompt.length < 3 || prompt.length > 500) {
        return errorJson('VALIDATION_ERROR', 'Prompt must be between 3 and 500 characters', {}, 400, corsHeaders);
      }
      if (env.AI) {
        try {
          const aiResponse = await env.AI.run('@cf/meta/llama-3-8b-instruct', {
            messages: [
              { role: 'system', content: 'You are Vishwakarma, the divine architect. Provide concise, high-grade responses for infrastructure and AI dev missions.' },
              { role: 'user', content: prompt }
            ],
            max_tokens: 1024, temperature: 0.7
          });
          return j({ message: "Mission sequence completed", status: "success", prompt, response: aiResponse.response, workers_ai: true });
        } catch (e) {
          return errorJson('INTERNAL_ERROR', 'AI processing failed: ' + e.message, {}, 500, corsHeaders);
        }
      }
      return j({ message: "Workers AI not available", status: "unavailable", prompt });
    }
    default:
      return errorJson('NOT_FOUND', 'Endpoint not found', {}, 404, corsHeaders);
  }
}

// ════════════════════════════════════════════════════════════════
// DPDP COMPLIANCE HELPERS
// ════════════════════════════════════════════════════════════════

function getClientIP(request) {
  return request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || '127.0.0.1';
}

async function verifyAuth(request, env) {
  const auth = request.headers.get('Authorization');
  if (!auth?.startsWith('Bearer ')) return null;
  const token = auth.slice(7);
  try {
    const resp = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
      headers: { 'Authorization': `Bearer ${token}`, 'apikey': env.SUPABASE_ANON_KEY }
    });
    if (!resp.ok) return null;
    return await resp.json();
  } catch { return null; }
}

async function pgQuery(env, table, options = {}) {
  const { method = 'GET', body, params, single, schema = 'vishwakarma' } = options;
  let url = `${env.SUPABASE_URL}/rest/v1/${table}`;
  if (params) url += '?' + new URLSearchParams(params).toString();
  const headers = {
    'Content-Type': 'application/json',
    'apikey': env.SUPABASE_SERVICE_ROLE_KEY,
    'Authorization': `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    'Accept': 'application/json',
    'Accept-Profile': schema,
    'Content-Profile': schema,
  };
  if (single && method === 'GET') headers['Accept'] = 'application/vnd.pgrst.object+json';
  if (single && (method === 'POST' || method === 'PATCH')) headers['Prefer'] = 'return=representation';
  const resp = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await resp.text();
  try { return { data: text ? JSON.parse(text) : null, status: resp.status, ok: resp.ok }; }
  catch { return { data: text, status: resp.status, ok: resp.ok }; }
}

async function logPIIAudit(env, userId, action, entityType, entityId, request) {
  return pgQuery(env, 'pii_audit_log', {
    method: 'POST',
    body: {
      user_id: userId,
      action,
      entity_type: entityType,
      entity_id: entityId,
      ip_address: getClientIP(request),
      user_agent: request.headers.get('user-agent') || '',
      metadata: {}
    }
  });
}

// ════════════════════════════════════════════════════════════════
// DPDP ROUTE HANDLERS
// ════════════════════════════════════════════════════════════════

async function handleDPDPErasure(request, env, corsHeaders, j) {
  const user = await verifyAuth(request, env);
  if (!user) return errorJson('UNAUTHORIZED', 'Authentication required', {}, 401, corsHeaders);
  const userId = user.id || user.sub;

  const existing = await pgQuery(env, 'deletion_requests', {
    params: { 'user_id': `eq.${userId}`, 'status': 'in.(pending,exporting,exported,deleting)', 'order': 'requested_at.desc', 'limit': '1' }
  });
  if (existing.ok && existing.data?.length > 0) {
    return errorJson('CONFLICT', 'A deletion request is already in progress', { existing: existing.data[0] }, 409, corsHeaders);
  }

  const now = new Date();
  const scheduled = new Date(now.getTime() + 48 * 60 * 60 * 1000).toISOString();
  const result = await pgQuery(env, 'deletion_requests', {
    method: 'POST',
    body: {
      user_id: userId,
      scheduled_for: scheduled,
      export_data: true,
      metadata: { requested_via: 'api', ip: getClientIP(request) }
    },
    single: true
  });

  if (!result.ok) return errorJson('INTERNAL_ERROR', 'Failed to create deletion request', {}, 500, corsHeaders);
  await logPIIAudit(env, userId, 'deletion_requested', 'deletion_requests', result.data?.id, request);

  return j({
    success: true,
    cancel_token: result.data.cancel_token,
    scheduled_for: result.data.scheduled_for,
    message: 'Deletion scheduled in 48 hours. Use cancel_token to cancel within that window.'
  });
}

async function handleDPDPCancelDeletion(request, env, corsHeaders, j) {
  const body = await request.json().catch(() => ({}));
  const { cancel_token } = body;
  if (!cancel_token) return errorJson('VALIDATION_ERROR', 'cancel_token required', {}, 400, corsHeaders);

  const match = await pgQuery(env, 'deletion_requests', {
    params: { 'cancel_token': `eq.${cancel_token}`, 'status': 'eq.pending' }
  });
  if (!match.ok || !match.data?.length) {
    return errorJson('NOT_FOUND', 'No pending deletion request found for this token', {}, 404, corsHeaders);
  }

  const req = match.data[0];
  const result = await pgQuery(env, 'deletion_requests', {
    method: 'PATCH',
    body: { status: 'cancelled', metadata: { ...req.metadata, cancelled_at: new Date().toISOString() } },
    params: { 'id': `eq.${req.id}` }
  });

  if (!result.ok) return errorJson('INTERNAL_ERROR', 'Failed to cancel deletion request', {}, 500, corsHeaders);
  await logPIIAudit(env, req.user_id, 'deletion_cancelled', 'deletion_requests', req.id, request);

  return j({ success: true, message: 'Deletion request cancelled' });
}

async function handleDPDPGetConsent(request, env, corsHeaders, j) {
  const user = await verifyAuth(request, env);
  if (!user) return errorJson('UNAUTHORIZED', 'Authentication required', {}, 401, corsHeaders);
  const userId = user.id || user.sub;

  const [versionRes, consentRes] = await Promise.all([
    pgQuery(env, 'consent_versions', { params: { 'superseded_at': 'is.null', 'order': 'version.desc', 'limit': '1' }, single: true }),
    pgQuery(env, 'consent_records', {
      params: { 'user_id': `eq.${userId}`, 'order': 'feature.asc,granted_at.desc' }
    })
  ]);

  const latestConsents = {};
  if (consentRes.ok && consentRes.data) {
    for (const row of consentRes.data) {
      if (!latestConsents[row.feature]) latestConsents[row.feature] = row;
    }
  }

  return j({
    version: versionRes.ok ? versionRes.data : null,
    consents: Object.values(latestConsents)
  });
}

async function handleDPDPPostConsent(request, env, corsHeaders, j) {
  const user = await verifyAuth(request, env);
  if (!user) return errorJson('UNAUTHORIZED', 'Authentication required', {}, 401, corsHeaders);
  const userId = user.id || user.sub;

  const body = await request.json().catch(() => ({}));
  const { feature, granted } = body;
  const validFeatures = ['credential_storage', 'provisioning', 'email_updates', 'marketing'];
  if (!feature || !validFeatures.includes(feature)) {
    return errorJson('VALIDATION_ERROR', `feature must be one of: ${validFeatures.join(', ')}`, {}, 400, corsHeaders);
  }
  if (typeof granted !== 'boolean') {
    return errorJson('VALIDATION_ERROR', 'granted must be a boolean', {}, 400, corsHeaders);
  }

  const versionRes = await pgQuery(env, 'consent_versions', {
    params: { 'superseded_at': 'is.null', 'order': 'version.desc', 'limit': '1' }
  });
  const consentVersionId = versionRes.ok && versionRes.data?.length > 0 ? versionRes.data[0].id : null;

  const result = await pgQuery(env, 'consent_records', {
    method: 'POST',
    body: {
      user_id: userId,
      feature,
      granted,
      consent_version_id: consentVersionId,
      ip_address: getClientIP(request),
      user_agent: request.headers.get('user-agent') || ''
    },
    single: true
  });

  if (!result.ok) {
    const detail = result.data?.message || result.data?.details || JSON.stringify(result.data);
    return errorJson('INTERNAL_ERROR', 'Failed to record consent', { detail }, 500, corsHeaders);
  }
  await logPIIAudit(env, userId, granted ? 'consent_granted' : 'consent_revoked', 'consent_records', result.data?.id, request);

  return j({ success: true, consent: result.data });
}

async function handleDPDPGrievance(request, env, corsHeaders, j) {
  const body = await request.json().catch(() => ({}));
  const { name, email, phone, type, description } = body;
  const validTypes = ['access', 'correction', 'erasure', 'consent', 'breach', 'marketing', 'other'];

  if (!name?.trim()) return errorJson('VALIDATION_ERROR', 'name is required', {}, 400, corsHeaders);
  if (!email?.trim()) return errorJson('VALIDATION_ERROR', 'email is required', {}, 400, corsHeaders);
  if (!type || !validTypes.includes(type)) {
    return errorJson('VALIDATION_ERROR', `type must be one of: ${validTypes.join(', ')}`, {}, 400, corsHeaders);
  }
  if (!description?.trim()) return errorJson('VALIDATION_ERROR', 'description is required', {}, 400, corsHeaders);

  const result = await pgQuery(env, 'grievances', {
    method: 'POST',
    body: { name: name.trim(), email: email.trim(), phone: phone?.trim() || null, type, description: description.trim() },
    single: true
  });

  if (!result.ok) return errorJson('INTERNAL_ERROR', 'Failed to submit grievance', {}, 500, corsHeaders);
  await logPIIAudit(env, null, 'grievance_submitted', 'grievances', result.data?.id, request);

  return j({ success: true, reference_number: result.data.reference_number, message: 'Grievance submitted. Reference number: ' + result.data.reference_number });
}

const ALLOWED_ORIGINS = [
  'https://vishwakarma.pages.dev',
  'https://vishwakarma-ops.pages.dev',
  'https://vishwakarma.pages.dev',
  'https://vishwakarma.pages.dev',
];


export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    const origin = request.headers.get('Origin') || '';

    // Handle same-origin (missing Origin header) or trusted origins
    const ALLOWED_ORIGIN = ALLOWED_ORIGINS.includes(origin) || origin === '' || !origin
      ? (origin || '*')
      : (env.ALLOWED_ORIGIN || ALLOWED_ORIGINS[0]);

    const corsHeaders = cors(ALLOWED_ORIGIN);

    if (method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });

    // Cloudflare Access check on all /api/* routes
    if (path.startsWith('/api/')) {
      const authErr = checkAccess(request, env);
      if (authErr) return errorJson('UNAUTHORIZED', authErr, {}, 401, corsHeaders);
    }

    const j = (data, status = 200) => json(data, status, corsHeaders);

    // Authentication Helpers
    const isAdmin = (req) => {
      // Cloudflare Access: Respect JWT Assertion
      const cfAccessJwt = req.headers.get('CF-Access-Jwt-Assertion');
      if (cfAccessJwt) return true; // In production, we assume Access has verified this if it reaches here

      const authHeader = req.headers.get('Authorization');
      const secret = req.headers.get('X-Admin-Secret') || req.headers.get('X-Admin-Action');
      if (env.ADMIN_PASSWORD && secret === env.ADMIN_PASSWORD) return true;
      if (authHeader) {
        const [type, credentials] = authHeader.split(' ');
        if (type === 'Basic' && credentials) {
          try {
            const [username, password] = atob(credentials).split(':');
            if (env.ADMIN_PASSWORD && password === env.ADMIN_PASSWORD) return true;
          } catch (e) { return false; }
        }
      }
      return false;
    };

    const isOwner = (req) => {
      const authHeader = req.headers.get('Authorization');
      if (authHeader) {
        const [type, credentials] = authHeader.split(' ');
        if (type === 'Basic' && credentials) {
          try {
            const [username] = atob(credentials).split(':');
            if (env.ADMIN_EMAIL && username === env.ADMIN_EMAIL) return true;
          } catch (e) { return false; }
        }
      }
      return false;
    };

    const canAccess = (req) => isAdmin(req) || isOwner(req);

    try {

      // ── Vishwakarma AI Forge ───────────────────────────────────────────────
      if (path.startsWith('/api/v1/vishwakarma')) {
        return handleVishwakarmaAPI(request, env, url, corsHeaders);
      }

      // ── Brahma AI ──────────────────────────────────────────────────────────
      if (path === '/api/helper' && method === 'POST') {
        return handleBrahmaChat(request, env, ctx, corsHeaders);
      }

      if (path === '/api/agi/preferences' && method === 'POST') {
        return handlePreferences(request, env, corsHeaders);
      }

      if (path === '/api/agi/memory' && method === 'GET') {
        return handleMemory(request, env, url, corsHeaders);
      }

      if (path === '/api/telegram-webhook' && method === 'POST') {
        return handleTelegram(request, env, ctx);
      }

       // ── Health ──────────────────────────────────────────────────────────────
       if (method === 'GET' && (path === '/api/health' || path === '/health')) {
         let kvStatus = 'unknown';
         try {
           if (env.RESOURCES) {
             await env.RESOURCES.get('health_check');
             kvStatus = 'ok';
           }
         } catch (e) { kvStatus = 'error'; }

         return j({
           service: 'vishwakarma',
           status: 'ok',
           timestamp: new Date().toISOString(),
           checks: { kv: kvStatus }
         });
       }

       // ── Metrics ──────────────────────────────────────────────────────────────
       if (method === 'GET' && path === '/metrics') {
         const metricsText = `
# HELP vishwakarma_provisioning_total Total number of provisioning requests
# TYPE vishwakarma_provisioning_total counter
vishwakarma_provisioning_total ${metrics.provisioningTotal}
# HELP vishwakarma_vm_count Number of active VMs
# TYPE vishwakarma_vm_count gauge
vishwakarma_vm_count ${metrics.vmCount}
# HELP vishwakarma_api_calls_total Total number of API calls
# TYPE vishwakarma_api_calls_total counter
vishwakarma_api_calls_total ${metrics.apiCallsTotal}
# HELP vishwakarma_provisioning_duration_seconds Duration of provisioning in seconds
# TYPE vishwakarma_provisioning_duration_seconds histogram
vishwakarma_provisioning_duration_seconds_count ${metrics.provisioningDurations.length}
vishwakarma_provisioning_duration_seconds_sum ${metrics.provisioningDurations.reduce((sum, val) => sum + val, 0)}
`.trim();
         return new Response(metricsText, {
           headers: {
             'Content-Type': 'text/plain; version=0.0.4',
             ...corsHeaders
           }
         });
       }

      // ── Terraform Security Review API ──────────────────────────────────
      if (path === '/api/terraform/analyze' && method === 'POST') {
        return handleTerraformAnalyze(request, env, corsHeaders, j);
      }

      if (path === '/api/terraform/reviews' && method === 'GET') {
        return handleTerraformListReviews(request, env, corsHeaders, j);
      }

      if (method === 'GET' && path.match(/^\/api\/terraform\/reviews\/[^/]+$/)) {
        const reviewId = path.split('/')[4];
        return handleTerraformGetReview(request, env, corsHeaders, j, reviewId);
      }

      if (method === 'DELETE' && path.match(/^\/api\/terraform\/reviews\/[^/]+$/)) {
        const reviewId = path.split('/')[4];
        return handleTerraformDeleteReview(request, env, corsHeaders, j, reviewId);
      }

      if (path === '/api/terraform/usage' && method === 'GET') {
        return handleTerraformUsage(request, env, corsHeaders, j);
      }

      // ── DPDP Compliance API ────────────────────────────────────────────
      if (path === '/api/dpdp/consent' && method === 'GET') {
         return handleDPDPGetConsent(request, env, corsHeaders, j);
       }

       if (path === '/api/dpdp/consent' && method === 'POST') {
         return handleDPDPPostConsent(request, env, corsHeaders, j);
       }

       if (path === '/api/dpdp/erasure' && method === 'POST') {
         return handleDPDPErasure(request, env, corsHeaders, j);
       }

       if (path === '/api/dpdp/cancel-deletion' && method === 'POST') {
         return handleDPDPCancelDeletion(request, env, corsHeaders, j);
       }

       if (path === '/api/dpdp/grievance' && method === 'POST') {
         return handleDPDPGrievance(request, env, corsHeaders, j);
       }

       // ── Swarm Orchestration API ──────────────────────────────────────────
       if (path === '/api/swarm/status' && method === 'GET') {
        const { getSwarmStatus } = await import('./services/swarm.js');
        return j(getSwarmStatus());
      }

      if (path === '/api/swarm/execute' && method === 'POST') {
        const { executeSwarmTask } = await import('./services/swarm.js');
        const body = await request.json().catch(() => ({}));
        const result = await executeSwarmTask(env, body.task, body.options);
        return j(result);
      }

      if (path === '/api/swarm/workflow' && method === 'POST') {
        const { executeMultiAgentWorkflow } = await import('./services/swarm.js');
        const body = await request.json().catch(() => ({}));
        const result = await executeMultiAgentWorkflow(env, body.workflow);
        return j(result);
      }

      // ── Deployment Agents API ─────────────────────────────────────────────
      if (path === '/api/agents' && method === 'GET') {
        const { getAllAgents } = await import('./config/agents.js');
        return j({ agents: getAllAgents() });
      }

      if (path === '/api/agents/:agentId' && method === 'GET') {
        const url = new URL(request.url);
        const agentId = url.pathname.split('/api/agents/')[1];
        const { getAgent } = await import('./config/agents.js');
        const agent = getAgent(agentId);
        return agent ? j(agent) : errorJson('NOT_FOUND', 'Agent not found', {}, 404, corsHeaders);
      }

      // ── MLE-STAR Workflow API ───────────────────────────────────────────
      if (path === '/api/mle-star/run' && method === 'POST') {
        const { runMLEStarWorkflow } = await import('./services/mle-star.js');
        const body = await request.json().catch(() => ({}));
        const result = await runMLEStarWorkflow(env, body.config, body.options);
        return j(result);
      }

      if (path === '/api/auto-agent/run' && method === 'POST') {
        const { runAutoAgentWorkflow } = await import('./services/mle-star.js');
        const body = await request.json().catch(() => ({}));
        const result = await runAutoAgentWorkflow(env, body.complexity, body.options);
        return j(result);
      }

      if (path === '/api/workflow/run' && method === 'POST') {
        const { runWorkflowAutomation } = await import('./services/mle-star.js');
        const body = await request.json().catch(() => ({}));
        const result = await runWorkflowAutomation(env, body.workflow, body.options);
        return j(result);
      }

      // ── RBAC API ──────────────────────────────────────────────────────────
      if (path === '/api/rbac/roles' && method === 'GET') {
        const { getAllRoles } = await import('./services/rbac.js');
        return j({ roles: getAllRoles() });
      }

      if (path === '/api/rbac/check' && method === 'POST') {
        const { checkPermission } = await import('./services/rbac.js');
        const body = await request.json().catch(() => ({}));
        const result = checkPermission(body.role, body.permission);
        return j({ allowed: result });
      }

      if (path === '/api/auth/session' && method === 'POST') {
        const { createSession } = await import('./services/rbac.js');
        const body = await request.json().catch(() => ({}));
        const result = await createSession(env, body.userId, body.role, body.expiresIn);
        return j(result);
      }

      if (path === '/api/auth/session' && method === 'DELETE') {
        const { revokeSession } = await import('./services/rbac.js');
        const body = await request.json().catch(() => ({}));
        const result = await revokeSession(env, body.token);
        return j(result);
      }

      if (path === '/api/sso/setup' && method === 'POST') {
        const { setupSSO } = await import('./services/rbac.js');
        const body = await request.json().catch(() => ({}));
        const result = await setupSSO(env, body);
        return j(result);
      }

      if (path === '/api/sso/login' && method === 'POST') {
        const { handleSSOLogin } = await import('./services/rbac.js');
        const body = await request.json().catch(() => ({}));
        if (!body.provider || !body.code) return j({ error: 'provider and code required' });
        const result = await handleSSOLogin(env, body.provider, body.code);
        return j(result);
      }

      // ── Whitelabel API ───────────────────────────────────────────────────
      if (path === '/api/whitelabel/config' && method === 'GET') {
        const { getDefaultTheme } = await import('./services/whitelabel.js');
        return j({ theme: getDefaultTheme() });
      }

      if (path === '/api/whitelabel/client/:clientId' && method === 'GET') {
        const url = new URL(request.url);
        const clientId = url.pathname.split('/api/whitelabel/client/')[1];
        const { getClientWhitelabel } = await import('./services/whitelabel.js');
        const result = await getClientWhitelabel(env, clientId);
        return j(result);
      }

      if (path === '/api/whitelabel/client/:clientId' && method === 'POST') {
        const url = new URL(request.url);
        const clientId = url.pathname.split('/api/whitelabel/client/')[1];
        const body = await request.json().catch(() => ({}));
        const { setClientWhitelabel } = await import('./services/whitelabel.js');
        const result = await setClientWhitelabel(env, clientId, body);
        return j(result);
      }

      // ── DEBUG: KV Check (Temporary) ──────────────────────────────────────────
      if (method === 'GET' && path === '/api/debug/kv') {
        try {
          const list = await env.RESOURCES.list({ limit: 50 });
          const index = await env.RESOURCES.get('clients_index', 'json');
          return j({
            binding: 'RESOURCES',
            keys_found: list.keys.length,
            keys: list.keys.map(k => k.name),
            clients_index: index,
            timestamp: new Date().toISOString()
          });
        } catch (e) {
          return errorJson('INTERNAL_ERROR', 'KV Access Failed', { message: e.message }, 500, corsHeaders);
        }
      }


      // ════════════════════════════════════════════════════════════════════════
      // OCI PROVISIONING ROUTES
      // ════════════════════════════════════════════════════════════════════════

      // GET /api/clients (admin or owner only)
      if (path === '/api/clients' && method === 'GET') {
        if (!canAccess(request)) return errorJson('UNAUTHORIZED', 'Admin access required', {}, 401, corsHeaders);
        const clientsData = [];
        let index = await env.RESOURCES.get('clients_index', 'json') || [];

        // Fallback: If index is missing or empty, list clients by prefix
        if (index.length === 0) {
          const list = await env.RESOURCES.list({ prefix: 'client:' });
          index = list.keys.map(k => k.name.replace('client:', '')).filter(Boolean);
        }

        for (const clientId of index) {
          const d = await env.RESOURCES.get(`client:${clientId}`, 'json');
          if (d) clientsData.push(d);
        }
        return j({ clients: clientsData });
      }

      // GET /api/clients/portal (via token)
      if (method === 'GET' && path === '/api/clients/portal') {
        const token = url.searchParams.get('token') || url.searchParams.get('key') || request.headers.get('Authorization')?.replace('Bearer ', '');
        if (!token) return errorJson('VALIDATION_ERROR', 'Token required', {}, 400, corsHeaders);

        const tokenData = await env.RESOURCES.get(`portal-token:${token}`, 'json');
        if (!tokenData) return errorJson('FORBIDDEN', 'Invalid or expired token', {}, 403, corsHeaders);

        const client = await env.RESOURCES.get(`client:${tokenData.clientId}`, 'json');
        if (!client) return errorJson('NOT_FOUND', 'Client not found', {}, 404, corsHeaders);

        // Security: Remove internal OCI keys before serving to client portal
        const { ociPrivateKeyB64, ociPrivateKey, ociPrivateKeyEnc, ...safeClient } = client;
        return j(safeClient);
      }

      // GET /api/clients/:id
      if (method === 'GET' && path.match(/^\/api\/clients\/[^/]+$/)) {
        const clientId = path.split('/')[3];

        // Authorization check
        const authHeader = request.headers.get('Authorization');
        const token = authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : url.searchParams.get('token') || url.searchParams.get('key');

        const client = await env.RESOURCES.get(`client:${clientId}`, 'json');
        if (!client) return errorJson('NOT_FOUND', 'Client not found', {}, 404, corsHeaders);

        if (token) {
          const tokenData = await env.RESOURCES.get(`portal-token:${token}`, 'json');
          if (tokenData && tokenData.clientId === clientId) {
            const { ociPrivateKeyB64, ociPrivateKey, ociPrivateKeyEnc, ...safeClient } = client;
            // Add existing portal token to the response so the UI knows it exists
            safeClient.portalToken = token;
            return j(safeClient);
          }
        }

        // Default: If no token, allow if requested from vishwakarma-ops.pages.dev (admin)
        // or if it's been handled by Cloudflare Access (which we disabled for now)
        return j(client);
      }

      // POST /api/clients/:id/portal-link
      if (method === 'POST' && path.match(/^\/api\/clients\/[^/]+\/portal-link$/)) {
        const clientId = path.split('/')[3];
        const client = await env.RESOURCES.get(`client:${clientId}`, 'json');
        if (!client) return errorJson('NOT_FOUND', 'Client not found', {}, 404, corsHeaders);

        const portalToken = crypto.randomUUID();
        await env.RESOURCES.put(
          `portal-token:${portalToken}`,
          JSON.stringify({ clientId, createdAt: new Date().toISOString() }),
          { expirationTtl: 604800 } // 7 days
        );

        // Update client with the new token for display in the dashboard
        const updatedClient = {
          ...client,
          portalToken, // store for dashboard
          updatedAt: new Date().toISOString()
        };
        await env.RESOURCES.put(`client:${clientId}`, JSON.stringify(updatedClient));

        return j({ token: portalToken, url: `${url.origin}/?token=${portalToken}` });
      }

      // GET /api/clients/:id/logs
      if (method === 'GET' && path.endsWith('/logs')) {
        const clientId = path.split('/')[3];
        const client = await env.RESOURCES.get(`client:${clientId}`, 'json');
        if (!client) return errorJson('NOT_FOUND', 'Client not found', {}, 404, corsHeaders);
        return j({ status: client.status, logs: client.deploymentLogs || [] });
      }

      // POST /api/test-connection — test SSH connectivity to a VM
      if (path === '/api/test-connection' && method === 'POST') {
        if (!isAdmin(request)) return errorJson('UNAUTHORIZED', 'Unauthorized', {}, 401, corsHeaders);
        
        const body = await request.json();
        const { ip, user, port } = body;
        
        if (!ip) return errorJson('VALIDATION_ERROR', 'IP address required', {}, 400, corsHeaders);
        
        const sshUser = user || 'ubuntu';
        const sshPort = parseInt(port) || 22;
        
        try {
          const start = Date.now();
          
          // Use Cloudflare connect() API for raw TCP check (SSH port 22)
          // Note: If connect() is not available in the environment, fallback to error
          if (typeof connect === 'undefined') {
              throw new Error('TCP connect() API not supported in this runtime. Connection check limited to HTTP/S ports only.');
          }

          const socket = connect({ hostname: ip, port: sshPort });
          
          // Wait for connection or timeout
          const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('Connection timed out')), 5000));
          const connectPromise = socket.opened.then(() => true);
          
          await Promise.race([connectPromise, timeoutPromise]);
          
          const latency = Date.now() - start;
          
          // Close immediately after check
          await socket.close().catch(() => {});
          
          return j({ 
            success: true, 
            ip, 
            port: sshPort,
            latency: latency + 'ms',
            status: 'reachable'
          });
        } catch (err) {
          return j({ 
            success: false, 
            ip, 
            port: sshPort,
            status: 'unreachable',
            error: err.message || 'Connection failed'
          });
        }
      }

      // PATCH /api/clients/:id/logs — called by GitHub Actions to stream logs
      if (method === 'PATCH' && path.endsWith('/logs')) {
        const clientId = path.split('/')[3];
        const body = await request.json();
        const client = await env.RESOURCES.get(`client:${clientId}`, 'json');
        if (!client) return errorJson('NOT_FOUND', 'Client not found', {}, 404, corsHeaders);
        const logs = client.deploymentLogs || [];
        logs.push({ timestamp: new Date().toISOString(), level: body.level || 'info', message: body.message });
        await env.RESOURCES.put(`client:${clientId}`, JSON.stringify({ ...client, deploymentLogs: logs, updatedAt: new Date().toISOString() }));
        return j({ success: true });
      }

// POST /api/provision — start a new OCI provisioning
if (path === '/api/provision' && method === 'POST') {
  metrics.provisioningTotal++;
  
  const rateLimit = await checkRateLimit(env, path, request.headers.get('CF-Connecting-IP') || 'unknown', j, corsHeaders);
  if (!rateLimit.allowed) return errorJson('RATE_LIMIT_EXCEEDED', 'Rate limit exceeded', { remaining: rateLimit.remaining, resetIn: rateLimit.resetIn }, 429, corsHeaders);
  
  const body = await request.json();
        const validation = validateProvisionRequest(body);
        if (!validation.valid) return errorJson('VALIDATION_ERROR', validation.error, {}, 400, corsHeaders);

        const adminPassword = body.adminPassword || generateRandomPassword();
        const clientId = generateClientId(body.email);
        const existing = await env.RESOURCES.get(`client:${clientId}`, 'json');
        if (existing) return errorJson('BAD_REQUEST', `Client "${body.email}" already exists`, {}, 409, corsHeaders);

        // Base64-encode the PEM before sending through JSON dispatch payload.
        // Raw PEM newlines get corrupted by JSON.stringify → GITHUB_ENV → shell.
        // The workflow always receives base64 and runs `base64 -d` to restore it.
        const pemRaw = body.ociPrivateKey || '';
        const pemB64 = btoa(pemRaw);

        // v2: generate stable project name from use case + name + email
        const useCaseId = body.useCaseId || 'personal-cloud';
        const projectName = body.projectName || generateProjectName(useCaseId, body.companyName, body.email);
        const services = body.services || ['vm', 'nextcloud'];

        const clientData = {
          id: clientId,
          companyName: body.companyName,
          email: body.email,
          adminPassword,
          storageSize: body.storageSize || 150,
          region: body.region || 'ap-hyderabad-1',
          ociTenancyOcid: body.ociTenancyOcid,
          ociUserOcid: body.ociUserOcid,
          ociFingerprint: body.ociFingerprint,
          ociPrivateKeyB64: pemB64,
          // v2 fields
          useCaseId,
          projectName,
          services,
          status: 'provisioning',
          deploymentLogs: [{ timestamp: new Date().toISOString(), level: 'info', message: `📦 Provisioning started — ${useCaseId} stack (${services.length} services)` }],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };

        await encryptOciClient(clientData, env);
        await env.RESOURCES.put(`client:${clientId}`, JSON.stringify(clientData));
        const index = await env.RESOURCES.get('clients_index', 'json') || [];
        if (!index.includes(clientId)) {
          index.push(clientId);
          await env.RESOURCES.put('clients_index', JSON.stringify(index));
        }

        const needsServerNow = services.some(s => !SERVERLESS_LIST.includes(s));

        if (needsServerNow) {
          // Trigger GitHub Actions → Terraform → OCI
         await triggerGitHubAction('provision-client', {
             clientId,
             email: body.email,
             companyName: body.companyName,
             storageSize: body.storageSize || 150,
             region: body.region || 'ap-hyderabad-1',
             adminPassword,
             ociTenancyOcid: body.ociTenancyOcid,
             ociUserOcid: body.ociUserOcid,
             ociFingerprint: body.ociFingerprint,
             ociPrivateKey: pemB64,
             // v2 additions
             useCaseId,
             projectName,
             services: JSON.stringify(services),
           }, env);
           
           // Increment provisioning counter
           metrics.provisioningTotal++;
           
           return j({ success: true, clientId, status: 'provisioning' });
        } else {
          // Serverless only! Skip Terraform. Generate portal link for credentials.
          const portalToken = crypto.randomUUID();
          await env.RESOURCES.put(
            `portal-token:${portalToken}`,
            JSON.stringify({ clientId, createdAt: new Date().toISOString() }),
            { expirationTtl: 604800 } // 7 days
          );
          
          clientData.portalToken = portalToken;
          clientData.status = 'deployed';
          clientData.updatedAt = new Date().toISOString();
          clientData.deploymentLogs.push({ timestamp: new Date().toISOString(), level: 'success', message: '✅ Serverless services ready. Credentials sent via portal.' });
          await env.RESOURCES.put(`client:${clientId}`, JSON.stringify(clientData));
          
          // Send simplified serverless email with portal URL
          const portalUrl = `https://vishwakarma.pages.dev/?token=${portalToken}`;
          ctx.waitUntil(sendServerlessEmail(clientData, portalUrl, env).catch(() => {}));
          return j({ success: true, clientId, status: 'deployed', portalUrl });
        }
      }

      // POST /api/clients/:id/complete — callback from GitHub Actions after Terraform
      if (method === 'POST' && path.endsWith('/complete')) {
        const clientId = path.split('/')[3];
        const body = await request.json();
        const client = await env.RESOURCES.get(`client:${clientId}`, 'json');
        if (!client) return errorJson('NOT_FOUND', 'Client not found', {}, 404, corsHeaders);

        // Initialize security questions and recovery codes if not set
        const securityExist = await env.RESOURCES.get(`security:${clientId}`);
        if (!securityExist) {
          // Default answers for initial setup (client should change these later)
          // For now, we use a placeholder or wait for client but the guide says "During provisioning, add"
          // If body contains securityAnswers, use them.
          if (body.securityAnswers) {
            await setupClientSecurityQuestions(clientId, body.securityAnswers, env);
          } else {
            // Fallback or empty setup
            await setupClientSecurityQuestions(clientId, ['pet', 'city', 'book'], env);
          }
        }

        const codesExist = await env.RESOURCES.get(`recovery-codes:${clientId}`);
        let initialCodes = null;
        if (!codesExist) {
          initialCodes = await generateRecoveryCodes(clientId, env);
        }

        const updated = {
          ...client,
          status: body.status,
          vmPublicIp: body.vmPublicIp,
          domain: body.domain,
          nextcloudUrl: body.nextcloudUrl,
          piholeAdminUrl: body.vmPublicIp ? `http://${body.vmPublicIp}/admin` : null,
          piholePassword: body.piholePassword,
          nextcloudAdminPassword: body.nextcloudAdminPassword,
          tailscaleHostname: body.tailscaleHostname,
          sshKey: body.sshKey,
          recoveryCodesGenerated: !!initialCodes,
          updatedAt: new Date().toISOString(),
        };

        await env.RESOURCES.put(`client:${clientId}`, JSON.stringify(updated));

if (body.status === 'deployed') {
      // Try sending welcome email as backup
      await sendWelcomeEmail(updated, env).catch(() => { });
      
    }
    
    return j({ success: true, initialCodes });
      }

      // POST /api/clients/:id/destroy — trigger terraform destroy (admin only)
      if (method === 'POST' && path.endsWith('/destroy')) {
        if (!canAccess(request)) return errorJson('UNAUTHORIZED', 'Admin access required', {}, 401, corsHeaders);
        const clientId = path.split('/')[3];
        const client = await env.RESOURCES.get(`client:${clientId}`, 'json');
        if (!client) return errorJson('NOT_FOUND', 'Client not found', {}, 404, corsHeaders);

        if (!client.ociTenancyOcid) {
           // Skip Terraform entirely for serverless clients
           await env.RESOURCES.put(`client:${clientId}`, JSON.stringify({ ...client, status: 'destroyed', updatedAt: new Date().toISOString() }));
           return j({ success: true, status: 'destroyed' });
        }

        await decryptOciClient(client, env);
        await env.RESOURCES.put(`client:${clientId}`, JSON.stringify({ ...client, status: 'destroying', updatedAt: new Date().toISOString() }));
        await triggerGitHubAction('destroy-client', {
          clientId,
          ociTenancyOcid: client.ociTenancyOcid,
          ociUserOcid: client.ociUserOcid,
          ociFingerprint: client.ociFingerprint,
          ociPrivateKey: client.ociPrivateKeyB64,
          region: client.region,
          storageSize: client.storageSize || 150,  // must match provisioned size
        }, env);

        return j({ success: true, status: 'destroying' });
      }


      // POST /api/clients/:id/resend-email
      if (method === 'POST' && path.endsWith('/resend-email')) {
        const clientId = path.split('/')[3];
        const client = await env.RESOURCES.get(`client:${clientId}`, 'json');
        if (!client) return errorJson('NOT_FOUND', 'Client not found', {}, 404, corsHeaders);
        await sendWelcomeEmail(client, env);
        return j({ success: true });
      }

      // DELETE /api/clients/:id — DPDP deletion (?dpdp=true) or admin immediate delete
      if (method === 'DELETE' && path.match(/^\/api\/clients\/[^/]+$/)) {
        const clientId = path.split('/')[3];

        if (url.searchParams.get('dpdp') === 'true') {
          const user = await verifyAuth(request, env);
          if (!user) return errorJson('UNAUTHORIZED', 'Authentication required', {}, 401, corsHeaders);
          const userId = user.id || user.sub;

          const existing = await pgQuery(env, 'deletion_requests', {
            params: { 'user_id': `eq.${userId}`, 'status': 'in.(pending,exporting,exported,deleting)', 'order': 'requested_at.desc', 'limit': '1' }
          });
          if (existing.ok && existing.data?.length > 0) {
            return errorJson('CONFLICT', 'A deletion request is already in progress', {}, 409, corsHeaders);
          }

          const now = new Date();
          const scheduled = new Date(now.getTime() + 48 * 60 * 60 * 1000).toISOString();
          const result = await pgQuery(env, 'deletion_requests', {
            method: 'POST',
            body: {
              user_id: userId,
              scheduled_for: scheduled,
              export_data: true,
              metadata: { client_id: clientId, requested_via: 'delete_client_dpdp', ip: getClientIP(request) }
            },
            single: true
          });

          if (!result.ok) return errorJson('INTERNAL_ERROR', 'Failed to create deletion request', {}, 500, corsHeaders);
          await logPIIAudit(env, userId, 'client_deletion_requested', 'client', clientId, request);

          return j({
            success: true,
            cancel_token: result.data.cancel_token,
            scheduled_for: result.data.scheduled_for,
            message: 'Deletion scheduled in 48 hours. Use cancel_token to cancel within that window.'
          });
        }

        if (!canAccess(request)) return errorJson('UNAUTHORIZED', 'Admin access required', {}, 401, corsHeaders);
        await env.RESOURCES.delete(`client:${clientId}`);
        const index = (await env.RESOURCES.get('clients_index', 'json') || []).filter(id => id !== clientId);
        await env.RESOURCES.put('clients_index', JSON.stringify(index));
        await logPIIAudit(env, null, 'client_deleted', 'client', clientId, request);
        return j({ success: true });
      }

      // ════════════════════════════════════════════════════════════════════════
      // BACKUP & RESTORE ROUTES (R2) — Admin only
      // ════════════════════════════════════════════════════════════════════════

      if (path.startsWith('/api/backups/') && method === 'GET') {
        if (!canAccess(request)) return errorJson('UNAUTHORIZED', 'Admin access required', {}, 401, corsHeaders);
        const clientIdMatch = path.match(/^\/api\/backups\/([^/]+)$/);
        if (!clientIdMatch) return errorJson('VALIDATION_ERROR', 'Client ID required', {}, 400, corsHeaders);
        const clientId = clientIdMatch[1];
        return handleListBackups(clientId, env, corsHeaders, j);
      }

      if (path.startsWith('/api/restore/') && method === 'POST') {
        if (!canAccess(request)) return errorJson('UNAUTHORIZED', 'Admin access required', {}, 401, corsHeaders);
        const clientIdMatch = path.match(/^\/api\/restore\/([^/]+)$/);
        if (!clientIdMatch) return errorJson('VALIDATION_ERROR', 'Client ID required', {}, 400, corsHeaders);
        const clientId = clientIdMatch[1];
        const body = await request.json().catch(() => ({}));
        return handleRestoreBackup(clientId, body.backupId, env, ctx, corsHeaders, j);
      }

      if (path.match(/\/email-otp\/send$/)) {
          return handleSendEmailOTP(request, env, corsHeaders);
        }
        if (path.match(/\/email-otp\/verify$/)) {
          return handleVerifyEmailOTP(request, env, corsHeaders);
        }
        if (path.match(/\/security-questions\/get$/)) {
          return handleGetSecurityQuestions(request, env, corsHeaders);
        }
        if (path.match(/\/security-questions\/verify$/)) {
          return handleVerifySecurityQuestions(request, env, corsHeaders);
        }
        if (path.match(/\/recovery-code\/verify$/)) {
          return handleVerifyRecoveryCode(request, env, corsHeaders);
        }
        if (path.match(/\/admin-approval\/request$/)) {
          return handleAdminApprovalRequest(request, env, corsHeaders);
        }
        // /api/download → removed (unused API endpoint)
        // if (path.match(/\/download$/)) {
        //   return handleGenerateDownloadLink(request, env, corsHeaders);
        // }

      // /api/download/* → removed (unused API endpoint)
      // if (method === 'GET') {
      //   if (path.startsWith('/api/download/')) {
      //     return handleDownloadCredentials(request, env, corsHeaders);
      //   }
      // }

      // ── Golden Path Bootstrap ──────────────────────────────────────────
      if (path === '/golden' && method === 'GET') {
        /* eslint-disable no-useless-escape */
        const bootstrap = `#!/bin/bash
# ==============================================================================
# NISHA — GOLDEN PATH BOOTSTRAP
# ==============================================================================
# Transforms a fresh Ubuntu install into a high-grade AI workstation.
# Auto-clones orchestration logic and launches interactive selector.

set -e

# Visual polish
COL_GREEN='\\033[0;32m'
COL_CYAN='\\033[0;36m'
COL_NC='\\033[0m'

echo -e "\${COL_CYAN}🚀 Vishwakarma Neural Core: Initializing Golden Path...\${COL_NC}"

# Dependency check
for cmd in git curl sudo; do
  if ! command -v \$cmd &> /dev/null; then
    echo -e "\${COL_GREEN}Installing \$cmd...\${COL_NC}"
    sudo apt-get update && sudo apt-get install -y \$cmd
  fi
done

# Provisioning workspace
WS_DIR="/tmp/vishwakarma-golden-\$RANDOM"
mkdir -p "\$WS_DIR"
echo -e "\${COL_CYAN}📡 Synchronizing orchestration logic...\${COL_NC}"
git clone https://github.com/sdachary/vishwakarma.git "\$WS_DIR" --depth 1

cd "\$WS_DIR/services/vishwakarma/goldenpath"

# Launch 
echo -e "\${COL_GREEN}🏗️ Launching Golden Path Selector...\${COL_NC}"
sudo bash golden-path.sh
`;
        return new Response(bootstrap, {
          headers: {
            'Content-Type': 'text/x-shellscript',
            ...corsHeaders
          }
        });
      }

      // ── ROUTING ─────────────────────────────────────────────────────────────
      // /            → provision.html  (client self-serve form, public)
      // /?token=xxx  → credential-portal.html  (client credential download)
      // /admin       → index.html  (operator dashboard, internal use)
      // /admin/*     → index.html  (SPA sub-routes for operator)
      // /golden      → already handled above (shell bootstrap)
      // /assets/*    → static files pass-through
      // ─────────────────────────────────────────────────────────────────────────
      if (method === 'GET' && !path.startsWith('/api/') && !path.startsWith('/assets/')) {

        // login.html - PUBLIC
        if (path === '/login' || path === '/login.html') {
          return env.ASSETS.fetch(new Request(new URL('/login', request.url), request));
        }

        // register.html - PUBLIC
        if (path === '/register' || path === '/register.html') {
          return env.ASSETS.fetch(new Request(new URL('/register', request.url), request));
        }

        // /provision.html - PUBLIC (for clients to provision VMs)
        if (path === '/provision' || path === '/provision.html' || path.startsWith('/provision/')) {
          return env.ASSETS.fetch(new Request(new URL('/provision', request.url), request));
        }

        // /admin* → only admin/owner
        if (path === '/admin' || path.startsWith('/admin/') || path === '/admin/') {
          if (!canAccess(request)) {
            return new Response('Unauthorized', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="Admin"' } });
          }
          return env.ASSETS.fetch(new Request(new URL('/', request.url), request));
        }

        // / (root) → provision page (PUBLIC)
        if (path === '/' || path === '') {
          return env.ASSETS.fetch(new Request(new URL('/provision', request.url), request));
        }

         // Metrics endpoint for Prometheus
         if (path === '/metrics' && method === 'GET') {
           return await handleMetrics(request, env, corsHeaders);
         }

         // Everything else → pass through to CF Pages asset server
         return env.ASSETS.fetch(request);
       }

      return env.ASSETS.fetch(request);

    } catch (err) {
      console.error('Worker error:', err);
      return errorJson('INTERNAL_ERROR', err.message || 'Internal Worker Error', {}, 500, corsHeaders);
    }
  }
};
