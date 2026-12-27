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

const REQUIRED_PUBLIC_ACTIONS = [
  // Storefront product queries populate shippingOrigin (originId, displayName) for both guests and logged-in users.
  'api::shipping-origin.shipping-origin.find',
  'api::shipping-origin.shipping-origin.findOne',
];

const ADMIN_ROLE_TYPES = ['administrator', 'admin'];

const REQUIRED_ADMIN_ACTIONS = [
  // Custom admin routes use `auth: { scope: [] }` or explicit scopes (e.g. `api::order.order.update`
  // on `recover-delivery`) + `global::is-admin-or-api-token`, so Strapi's users-permissions strategy
  // requires explicit DB permission entries on admin roles.
  'api::visitor-stat.visitor-stat.stats',
  'api::order.order.revenueStats',
  'api::order.order.bulkSettle',
  'api::order.order.update',
  'api::product.product.reorder',
  'api::shipping-origin.shipping-origin.find',
  'api::shipping-origin.shipping-origin.findOne',
  'api::salek-guide.salek-guide.find',
  'api::salek-guide.salek-guide.update',
  'api::salek-guide.salek-guide.delete',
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

async function grantMissingPermissionsForRoleTypes(strapi, roleWhere, actions, logLabel) {
  if (!strapi?.db?.query || !Array.isArray(actions) || actions.length === 0) {
    return { added: 0 };
  }

  const roles = await strapi.db.query('plugin::users-permissions.role').findMany({
    where: roleWhere,
    select: ['id', 'type'],
  });

  if (!Array.isArray(roles) || roles.length === 0) {
    return { added: 0 };
  }

  const roleIds = roles.map((r) => r.id).filter(Boolean);
  if (roleIds.length === 0) {
    return { added: 0 };
  }

  const existing = await strapi.db.query('plugin::users-permissions.permission').findMany({
    where: {
      role: { id: { $in: roleIds } },
      action: { $in: actions },
    },
    populate: ['role'],
    select: ['id', 'action'],
  });

  const existingByRole = new Set(
    (existing || []).map((p) => `${p.role?.id ?? p.role}:${p.action}`),
  );
  let added = 0;

  for (const roleId of roleIds) {
    for (const action of actions) {
      if (existingByRole.has(`${roleId}:${action}`)) continue;
      await strapi.db.query('plugin::users-permissions.permission').create({
        data: { action, role: roleId },
      });
      added += 1;
    }
  }

  if (added > 0) {
    strapi.log?.info?.(
      `[SecurityPermissions] Granted ${added} ${logLabel}.`,
    );
  }

  return { added };
}

/**
 * Ensures all non-public roles (e.g. `authenticated`, `administrator`) have the non-sensitive
 * read permissions required by Strapi's relation input validator (e.g. `api::city.city.find` for `address.cityLink`).
 */
async function ensureAuthenticatedPermissions(strapi) {
  return grantMissingPermissionsForRoleTypes(
    strapi,
    { type: { $ne: 'public' } },
    REQUIRED_AUTHENTICATED_ACTIONS,
    'required permission(s) to non-public role(s)',
  );
}

/**
 * Ensures public and authenticated roles can read shipping origins (`originId`, `displayName`)
 * when populated on public product queries.
 */
async function ensurePublicPermissions(strapi) {
  return grantMissingPermissionsForRoleTypes(
    strapi,
    { type: { $in: NON_ADMIN_ROLE_TYPES } },
    REQUIRED_PUBLIC_ACTIONS,
    'public read permission(s) to public/authenticated role(s)',
  );
}

/**
 * Ensures admin roles (`administrator`, `admin`) have DB permission entries for custom admin routes
 * guarded by `global::is-admin-or-api-token` (e.g. `/api/visitor-stat/stats`).
 */
async function ensureAdminPermissions(strapi) {
  return grantMissingPermissionsForRoleTypes(
    strapi,
    { type: { $in: ADMIN_ROLE_TYPES } },
    REQUIRED_ADMIN_ACTIONS,
    'admin permission(s) to admin role(s)',
  );
}

module.exports = {
  RESTRICTED_ACTIONS,
  NON_ADMIN_ROLE_TYPES,
  REQUIRED_AUTHENTICATED_ACTIONS,
  REQUIRED_PUBLIC_ACTIONS,
  ADMIN_ROLE_TYPES,
  REQUIRED_ADMIN_ACTIONS,
  revokeSensitivePublicPermissions,
  ensureAuthenticatedPermissions,
  ensurePublicPermissions,
  ensureAdminPermissions,
};
