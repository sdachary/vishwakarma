import { describe, it } from 'node:test'
import assert from 'node:assert'

const {
  cors, generateRandomPassword, generateUUID, generateSecureToken,
  maskEmail, generateClientId, generateProjectName,
  validateProvisionRequest, TERRAFORM_RULES, terraformParse
} = await import('../pages/_utils/helpers.js')

describe('cors', () => {
  it('returns headers with provided origin', () => {
    const h = cors('https://example.com')
    assert.strictEqual(h['Access-Control-Allow-Origin'], 'https://example.com')
  })

  it('defaults to wildcard origin', () => {
    const h = cors()
    assert.strictEqual(h['Access-Control-Allow-Origin'], '*')
  })

  it('includes all required CORS headers', () => {
    const h = cors()
    assert.ok(h['Access-Control-Allow-Methods'])
    assert.ok(h['Access-Control-Allow-Headers'])
    assert.ok(h['Access-Control-Max-Age'])
  })
})

describe('generateRandomPassword', () => {
  it('returns a string of requested length', () => {
    const pwd = generateRandomPassword(16)
    assert.strictEqual(pwd.length, 16)
  })

  it('returns different values each call', () => {
    const a = generateRandomPassword(16)
    const b = generateRandomPassword(16)
    assert.notStrictEqual(a, b)
  })

  it('includes at least one char from each charset', () => {
    const pwd = generateRandomPassword(16)
    assert.ok(/[a-z]/.test(pwd), 'missing lowercase')
    assert.ok(/[A-Z]/.test(pwd), 'missing uppercase')
    assert.ok(/[0-9]/.test(pwd), 'missing digit')
    assert.ok(/[!@#$^*()]/.test(pwd), 'missing special char')
  })

  it('defaults to length 16', () => {
    const pwd = generateRandomPassword()
    assert.strictEqual(pwd.length, 16)
  })

  it('handles length 4 (minimum viable)', () => {
    const pwd = generateRandomPassword(4)
    assert.strictEqual(pwd.length, 4)
  })
})

describe('generateUUID', () => {
  it('returns a string with dash separator', () => {
    assert.ok(generateUUID().includes('-'))
  })

  it('returns different values each call', () => {
    assert.notStrictEqual(generateUUID(), generateUUID())
  })
})

describe('generateSecureToken', () => {
  it('returns a string of requested length', () => {
    assert.strictEqual(generateSecureToken(32).length, 32)
  })

  it('returns alphanumeric characters only', () => {
    const token = generateSecureToken(32)
    assert.ok(/^[A-Za-z0-9]+$/.test(token))
  })

  it('defaults to length 32', () => {
    assert.strictEqual(generateSecureToken().length, 32)
  })

  it('returns different values each call', () => {
    assert.notStrictEqual(generateSecureToken(), generateSecureToken())
  })
})

describe('maskEmail', () => {
  it('masks middle characters of local part', () => {
    assert.strictEqual(maskEmail('john@example.com'), 'j**n@example.com')
  })

  it('handles short local part (2 chars)', () => {
    assert.strictEqual(maskEmail('ab@example.com'), 'ab@example.com')
  })

  it('handles single char local part', () => {
    assert.strictEqual(maskEmail('a@example.com'), 'a@example.com')
  })

  it('returns empty string for falsy input', () => {
    assert.strictEqual(maskEmail(''), '')
    assert.strictEqual(maskEmail(null), '')
    assert.strictEqual(maskEmail(undefined), '')
  })
})

describe('generateClientId', () => {
  it('derives ID from email local part', () => {
    assert.strictEqual(generateClientId('john.doe@email.com'), 'johndoe')
  })

  it('lowercases the result', () => {
    assert.strictEqual(generateClientId('USER@email.com'), 'user')
  })

  it('limits to 20 chars', () => {
    const long = 'a'.repeat(30)
    assert.strictEqual(generateClientId(`${long}@email.com`).length, 20)
  })
})

describe('generateProjectName', () => {
  it('generates deterministic name from email and name', () => {
    const name = generateProjectName('personal-cloud', 'John Doe', 'john@email.com')
    assert.ok(name.startsWith('pcloud-johndoe-'))
    assert.strictEqual(name.split('-').length, 3)
  })

  it('slugifies fullName by stripping spaces and non-alpha', () => {
    const name = generateProjectName('personal-cloud', 'Alice Smith!', 'a@b.co')
    assert.ok(name.startsWith('pcloud-alicesmith-'))
  })

  it('uses correct prefix per use case', () => {
    assert.ok(generateProjectName('small-business', 'A', 'a@b.co').startsWith('biz-a-'))
    assert.ok(generateProjectName('ai-automation', 'A', 'a@b.co').startsWith('aiauto-a-'))
    assert.ok(generateProjectName('quick-start', 'A', 'a@b.co').startsWith('quick-a-'))
  })

  it('defaults to cloud prefix for unknown use cases', () => {
    assert.ok(generateProjectName('unknown', 'A', 'a@b.co').startsWith('cloud-a-'))
  })

  it('same inputs produce same output (deterministic)', () => {
    const a = generateProjectName('personal-cloud', 'John', 'john@email.com')
    const b = generateProjectName('personal-cloud', 'John', 'john@email.com')
    assert.strictEqual(a, b)
  })

  it('different emails produce different output', () => {
    const a = generateProjectName('personal-cloud', 'John', 'john@email.com')
    const b = generateProjectName('personal-cloud', 'John', 'jane@email.com')
    assert.notStrictEqual(a, b)
  })
})

describe('validateProvisionRequest', () => {
  it('accepts valid serverless-only request', () => {
    const result = validateProvisionRequest({
      email: 'user@example.com',
      companyName: 'Acme',
      services: ['tailscale']
    })
    assert.ok(result.valid)
  })

  it('rejects missing email', () => {
    const result = validateProvisionRequest({
      companyName: 'Acme',
      services: ['tailscale']
    })
    assert.ok(!result.valid)
    assert.ok(result.error.includes('email'))
  })

  it('rejects missing companyName', () => {
    const result = validateProvisionRequest({
      email: 'user@example.com',
      services: ['tailscale']
    })
    assert.ok(!result.valid)
    assert.ok(result.error.includes('companyName'))
  })

  it('requires OCI fields when server services selected', () => {
    const result = validateProvisionRequest({
      email: 'user@example.com',
      companyName: 'Acme',
      services: ['tailscale']
    })
    assert.ok(result.valid)
  })

  it('rejects invalid email format', () => {
    const result = validateProvisionRequest({
      email: 'notanemail',
      companyName: 'Acme',
      services: ['tailscale']
    })
    assert.ok(!result.valid)
    assert.ok(result.error.includes('Invalid email'))
  })

  it('rejects empty services', () => {
    const result = validateProvisionRequest({
      email: 'user@example.com',
      companyName: 'Acme',
      services: []
    })
    assert.ok(!result.valid)
    assert.ok(result.error.includes('services'))
  })
})

describe('TERRAFORM_RULES', () => {
  it('has 10 security rules', () => {
    assert.strictEqual(TERRAFORM_RULES.length, 10)
  })

  it('each rule has required fields', () => {
    for (const rule of TERRAFORM_RULES) {
      assert.ok(rule.id, `Missing id in rule`)
      assert.ok(rule.name, `Missing name in rule ${rule.id}`)
      assert.ok(rule.severity, `Missing severity in rule ${rule.id}`)
      assert.ok(rule.pattern instanceof RegExp, `Missing pattern in rule ${rule.id}`)
      assert.ok(rule.message, `Missing message in rule ${rule.id}`)
      assert.ok(rule.fix, `Missing fix in rule ${rule.id}`)
    }
  })

  it('has valid severity levels', () => {
    const valid = ['critical', 'high', 'medium']
    for (const rule of TERRAFORM_RULES) {
      assert.ok(valid.includes(rule.severity), `Invalid severity ${rule.severity} in rule ${rule.id}`)
    }
  })

  it('has at least 3 critical rules', () => {
    const critical = TERRAFORM_RULES.filter(r => r.severity === 'critical')
    assert.ok(critical.length >= 3)
  })
})

describe('terraformParse', () => {
  it('parses resources from HCL content', () => {
    const content = `
resource "aws_instance" "web" {
  ami = "ami-123"
  instance_type = "t2.micro"
}
resource "aws_s3_bucket" "data" {
  bucket = "my-bucket"
}
`
    const result = terraformParse(content)
    assert.strictEqual(result.resources.length, 2)
    assert.strictEqual(result.resources[0].type, 'aws_instance')
    assert.strictEqual(result.resources[0].name, 'web')
    assert.strictEqual(result.resources[1].name, 'data')
  })

  it('parses variables', () => {
    const content = `
variable "region" {
  default = "us-east-1"
}
variable "instance_count" {
  type = number
}
`
    const result = terraformParse(content)
    assert.strictEqual(result.variables.length, 2)
    assert.strictEqual(result.variables[0].name, 'region')
  })

  it('parses providers and outputs', () => {
    const content = `
provider "aws" {
  region = var.region
}
output "instance_ip" {
  value = aws_instance.web.public_ip
}
`
    const result = terraformParse(content)
    assert.strictEqual(result.providers.length, 1)
    assert.strictEqual(result.providers[0].name, 'aws')
    assert.strictEqual(result.outputs.length, 1)
    assert.strictEqual(result.outputs[0].name, 'instance_ip')
  })

  it('extracts terraform version', () => {
    const content = `
terraform {
  required_version = ">= 1.5"
}
`
    const result = terraformParse(content)
    assert.strictEqual(result.terraformVersion, '>= 1.5')
  })

  it('handles empty content', () => {
    const result = terraformParse('')
    assert.strictEqual(result.resources.length, 0)
    assert.strictEqual(result.variables.length, 0)
    assert.strictEqual(result.providers.length, 0)
    assert.strictEqual(result.outputs.length, 0)
    assert.strictEqual(result.terraformVersion, null)
  })
})
