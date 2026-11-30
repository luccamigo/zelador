import {
  ALL_HOSTS,
  ROLE_PERMISSIONS,
  ROLE_RANK,
  type Permission,
  type Role,
  type RoleBinding,
} from '@capataz/shared'

/** Maior papel do usuário naquele servidor (binding específico ou `*`), limitado pelo teto do token. */
export function effectiveRole(bindings: RoleBinding[], hostId: string, roleCap?: Role): Role | null {
  let best: Role | null = null
  for (const b of bindings) {
    if (b.hostId !== hostId && b.hostId !== ALL_HOSTS) continue
    if (!best || ROLE_RANK[b.role] > ROLE_RANK[best]) best = b.role
  }
  if (best && roleCap && ROLE_RANK[roleCap] < ROLE_RANK[best]) best = roleCap
  return best
}

export function permissionsFor(bindings: RoleBinding[], hostId: string, roleCap?: Role): Permission[] {
  const role = effectiveRole(bindings, hostId, roleCap)
  return role ? [...ROLE_PERMISSIONS[role]] : []
}
