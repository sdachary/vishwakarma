import { describe, it } from 'node:test'
import assert from 'node:assert'

const { checkPermission, getRolePermissions, getAllRoles, validateRole } = await import('../pages/services/rbac.js')

describe('checkPermission', () => {
  it('admin has all permissions (wildcard)', () => {
    assert.ok(checkPermission('admin', 'provision'))
    assert.ok(checkPermission('admin', 'view'))
    assert.ok(checkPermission('admin', 'nonexistent'))
  })

  it('operator has provision permission', () => {
    assert.ok(checkPermission('operator', 'provision'))
  })

  it('operator has monitor permission', () => {
    assert.ok(checkPermission('operator', 'monitor'))
  })

  it('operator lacks view permission', () => {
    assert.ok(!checkPermission('operator', 'view'))
  })

  it('viewer has view permission', () => {
    assert.ok(checkPermission('viewer', 'view'))
  })

  it('viewer lacks provision permission', () => {
    assert.ok(!checkPermission('viewer', 'provision'))
  })

  it('client has self_service permission', () => {
    assert.ok(checkPermission('client', 'self_service'))
  })

  it('client lacks provision permission', () => {
    assert.ok(!checkPermission('client', 'provision'))
  })

  it('returns false for unknown role', () => {
    assert.ok(!checkPermission('superadmin', 'view'))
  })

  it('returns false for empty permission string', () => {
    assert.ok(!checkPermission('viewer', ''))
  })
})

describe('getRolePermissions', () => {
  it('returns admin permissions including wildcard', () => {
    const perms = getRolePermissions('admin')
    assert.deepStrictEqual(perms, ['*'])
  })

  it('returns operator permissions', () => {
    const perms = getRolePermissions('operator')
    assert.ok(perms.includes('provision'))
    assert.ok(perms.includes('monitor'))
  })

  it('returns empty array for unknown role', () => {
    assert.deepStrictEqual(getRolePermissions('unknown'), [])
  })
})

describe('getAllRoles', () => {
  it('returns all defined roles', () => {
    const roles = getAllRoles()
    assert.ok(roles.admin)
    assert.ok(roles.operator)
    assert.ok(roles.viewer)
    assert.ok(roles.client)
  })

  it('each role has required fields', () => {
    const roles = getAllRoles()
    for (const [key, role] of Object.entries(roles)) {
      assert.ok(role.name, `Missing name for role ${key}`)
      assert.ok(Array.isArray(role.permissions), `Missing permissions for role ${key}`)
      assert.ok(role.description, `Missing description for role ${key}`)
    }
  })
})

describe('validateRole', () => {
  it('returns true for valid roles', () => {
    assert.ok(validateRole('admin'))
    assert.ok(validateRole('operator'))
    assert.ok(validateRole('viewer'))
    assert.ok(validateRole('client'))
  })

  it('returns false for invalid roles', () => {
    assert.ok(!validateRole('superadmin'))
    assert.ok(!validateRole(''))
    assert.ok(!validateRole(null))
  })
})
