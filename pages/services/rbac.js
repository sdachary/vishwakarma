const RBAC_CONFIG = {
  roles: {
    admin: {
      name: 'Administrator',
      permissions: ['*'],
      description: 'Full system access'
    },
    operator: {
      name: 'Operator',
      permissions: ['provision', 'monitor', 'backup', 'restore'],
      description: 'Can manage deployments'
    },
    viewer: {
      name: 'Viewer',
      permissions: ['view'],
      description: 'Read-only access'
    },
    client: {
      name: 'Client',
      permissions: ['self_service', 'view'],
      description: 'Client self-service access'
    }
  },
  defaultRole: 'client'
};

export function checkPermission(userRole, permission) {
  const role = RBAC_CONFIG.roles[userRole];
  if (!role) return false;
  if (role.permissions.includes('*')) return true;
  return role.permissions.includes(permission);
}

export function getRolePermissions(role) {
  return RBAC_CONFIG.roles[role]?.permissions || [];
}

export function getAllRoles() {
  return RBAC_CONFIG.roles;
}

export function validateRole(role) {
  return RBAC_CONFIG.roles[role] ? true : false;
}

export async function authorizeRequest(request, env, requiredPermission) {
  const jwt = request.headers.get('CF-Access-Jwt-Assertion');
  const authHeader = request.headers.get('Authorization');
  
  if (env.ENVIRONMENT === 'dev') {
    return { authorized: true, role: 'admin', userId: 'dev' };
  }
  
  if (jwt) {
    try {
      const parts = jwt.split('.');
      if (parts.length !== 3) {
        return { authorized: false, error: 'Invalid JWT format' };
      }
      
      const payload = JSON.parse(atob(parts[1]));
      const role = payload.role || RBAC_CONFIG.defaultRole;
      
      if (!checkPermission(role, requiredPermission)) {
        return { authorized: false, error: 'Insufficient permissions' };
      }
      
      return {
        authorized: true,
        role,
        userId: payload.sub,
        email: payload.email
      };
    } catch (e) {
      return { authorized: false, error: 'Invalid JWT' };
    }
  }
  
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.substring(7);
    const userData = await env.RESOURCES.get(`token:${token}`, 'json');
    
    if (!userData) {
      return { authorized: false, error: 'Invalid token' };
    }
    
    if (!checkPermission(userData.role, requiredPermission)) {
      return { authorized: false, error: 'Insufficient permissions' };
    }
    
    return {
      authorized: true,
      role: userData.role,
      userId: userData.userId
    };
  }
  
  return { authorized: false, error: 'Authentication required' };
}

export async function createSession(env, userId, role, expiresIn = 86400) {
  const token = generateSecureToken(32);
  const session = {
    userId,
    role,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString()
  };
  
  await env.RESOURCES.put(`token:${token}`, JSON.stringify(session), {
    expirationTtl: expiresIn
  });
  
  return { token, expiresIn };
}

export async function validateSession(env, token) {
  const session = await env.RESOURCES.get(`token:${token}`, 'json');
  
  if (!session) {
    return { valid: false, error: 'Session not found' };
  }
  
  if (new Date(session.expiresAt) < new Date()) {
    return { valid: false, error: 'Session expired' };
  }
  
  return { valid: true, session };
}

export async function revokeSession(env, token) {
  await env.RESOURCES.delete(`token:${token}`);
  return { success: true };
}

function generateSecureToken(length = 32) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let token = '';
  for (let i = 0; i < length; i++) {
    token += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return token;
}

export async function setupSSO(env, config) {
  const ssoConfig = {
    provider: config.provider,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    authorizedDomains: config.authorizedDomains || [],
    roleMapping: config.roleMapping || {},
    enabled: true,
    createdAt: new Date().toISOString()
  };
  
  await env.RESOURCES.put('sso:config', JSON.stringify(ssoConfig));
  
  return { success: true, provider: config.provider };
}

export async function handleSSOLogin(env, provider, code) {
  let userInfo;
  
  switch (provider) {
    case 'google':
      userInfo = await handleGoogleSSO(code, env);
      break;
    case 'oidc':
      userInfo = await handleOIDCSSO(code, env);
      break;
    default:
      return { error: 'Unknown SSO provider' };
  }
  
  if (!userInfo) {
    return { error: 'SSO authentication failed' };
  }
  
  const role = RBAC_CONFIG.defaultRole;
  const session = await createSession(env, userInfo.email, role);
  
  return {
    success: true,
    session,
    user: {
      email: userInfo.email,
      name: userInfo.name,
      role
    }
  };
}

async function handleGoogleSSO(code, env) {
  // TODO: Implement OAuth 2.0 flow for Google:
  // 1. Exchange `code` for access token via https://oauth2.googleapis.com/token
  // 2. Call https://www.googleapis.com/oauth2/v2/userinfo with access token
  // 3. Optionally verify domain allowlist via config.authorizedDomains
  // 4. Map role from config.roleMapping based on email domain
  return { email: 'user@gmail.com', name: 'Google User' };
}

async function handleOIDCSSO(code, env) {
  // TODO: Implement OIDC Authorization Code flow:
  // 1. Exchange `code` for tokens via config.oidcTokenEndpoint
  // 2. Use access token to fetch userinfo from config.oidcUserinfoEndpoint
  // 3. Validate JWT claims if id_token returned
  // 4. Apply role mapping from config.roleMapping based on claims
  return { email: 'user@oidc.com', name: 'OIDC User' };
}
