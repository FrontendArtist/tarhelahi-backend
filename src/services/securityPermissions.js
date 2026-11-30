'use strict';

const RESTRICTED_ACTIONS = [
  'api::order.order.find',
  'api::order.order.findOne',
  'api::order.order.create',
  'api::order.order.update',
  'api::order.order.delete',
  'api::coupon.coupon.find',
  'api::coupon.coupon.findOne',
  'api::coupon.coupon.create',
  'api::coupon.coupon.update',
  'api::coupon.coupon.delete',
];

const NON_ADMIN_ROLE_TYPES = ['public', 'authenticated'];

const REQUIRED_AUTHENTICATED_ACTIONS = [
  // Strapi validateInput rejects relation keys like cityLink unless the caller has `find` on the target.
  'api::city.city.find',
];

/**
 * Revokes sensitive order and coupon permissions from Public and Authenticated roles
 * so Strapi's users-permissions DB state stays aligned with route policies.
 */
async function revokeSensitivePublicPermissions(strapi) {
  if (!strapi?.db?.query) {
    return { removed: 0 };
  }

  const roles = await strapi.db.query('plugin::users-permissions.role').findMany({
    where: { type: { $in: NON_ADMIN_ROLE_TYPES } },
    select: ['id', 'type'],
  });

  if (!Array.isArray(roles) || roles.length === 0) {
    return { removed: 0 };
  }

  const roleIds = roles.map((role) => role.id).filter(Boolean);
  if (roleIds.length === 0) {
    return { removed: 0 };
  }

  const stalePermissions = await strapi.db.query('plugin::users-permissions.permission').findMany({
    where: {
      role: { id: { $in: roleIds } },
      action: { $in: RESTRICTED_ACTIONS },
    },
    select: ['id', 'action'],
  });

  if (!Array.isArray(stalePermissions) || stalePermissions.length === 0) {
    return { removed: 0 };
  }

  for (const permission of stalePermissions) {
    await strapi.db.query('plugin::users-permissions.permission').delete({
      where: { id: permission.id },
    });
  }

  strapi.log?.info?.(
    `[SecurityPermissions] Revoked ${stalePermissions.length} sensitive order/coupon permission(s) from public/authenticated roles.`,
  );

  return { removed: stalePermissions.length };
}

/**
 * Ensures the Authenticated role has the non-sensitive read permissions required by Strapi's
 * relation input validator (e.g. `api::city.city.find` for `address.cityLink`).
 */
async function ensureAuthenticatedPermissions(strapi) {
  if (!strapi?.db?.query) {
    return { added: 0 };
  }

  const authenticatedRole = await strapi.db.query('plugin::users-permissions.role').findOne({
    where: { type: 'authenticated' },
    select: ['id', 'type'],
  });

  if (!authenticatedRole?.id) {
    return { added: 0 };
  }

  const existing = await strapi.db.query('plugin::users-permissions.permission').findMany({
    where: {
      role: { id: authenticatedRole.id },
      action: { $in: REQUIRED_AUTHENTICATED_ACTIONS },
    },
    select: ['id', 'action'],
  });

  const existingActions = new Set((existing || []).map((p) => p.action));
  let added = 0;

  for (const action of REQUIRED_AUTHENTICATED_ACTIONS) {
    if (existingActions.has(action)) continue;
    await strapi.db.query('plugin::users-permissions.permission').create({
      data: { action, role: authenticatedRole.id },
    });
    added += 1;
  }

  if (added > 0) {
    strapi.log?.info?.(
      `[SecurityPermissions] Granted ${added} required permission(s) to authenticated role.`,
    );
  }

  return { added };
}

module.exports = {
  RESTRICTED_ACTIONS,
  NON_ADMIN_ROLE_TYPES,
  REQUIRED_AUTHENTICATED_ACTIONS,
  revokeSensitivePublicPermissions,
  ensureAuthenticatedPermissions,
};
