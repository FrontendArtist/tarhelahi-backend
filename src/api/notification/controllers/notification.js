'use strict';

/**
 * notification controller
 */

const { createCoreController } = require('@strapi/strapi').factories;

const NOTIFICATION_UID = 'api::notification.notification';
const ADMIN_ROLE_TYPES = new Set(['admin', 'administrator']);

async function getCallerAccess(ctx, strapi) {
  const strategyName = ctx?.state?.auth?.strategy?.name;
  if (strategyName === 'api-token' || strategyName === 'admin') {
    return { authenticated: true, isPrivileged: true, userId: null };
  }

  const user = ctx?.state?.user;
  if (!user?.id) {
    return { authenticated: false, isPrivileged: false, userId: null };
  }

  let roleType = String(user?.role?.type || user?.role?.name || (typeof user?.role === 'string' ? user.role : ''))
    .trim()
    .toLowerCase();

  if (!roleType && strapi?.db?.query) {
    const dbUser = await strapi.db.query('plugin::users-permissions.user').findOne({
      where: { id: user.id },
      populate: ['role'],
    });
    roleType = String(dbUser?.role?.type || dbUser?.role?.name || '').trim().toLowerCase();
  } else if (!roleType && strapi?.entityService?.findOne) {
    const userWithRole = await strapi.entityService.findOne(
      'plugin::users-permissions.user',
      user.id,
      { populate: ['role'] }
    );
    roleType = String(userWithRole?.role?.type || userWithRole?.role?.name || '').trim().toLowerCase();
  }

  return {
    authenticated: true,
    isPrivileged: ADMIN_ROLE_TYPES.has(roleType),
    userId: user.id,
  };
}

function isOwner(existing, userId) {
  return Boolean(
    existing?.users_permissions_user?.id &&
      userId != null &&
      String(existing.users_permissions_user.id) === String(userId)
  );
}

module.exports = createCoreController(NOTIFICATION_UID, ({ strapi }) => ({
  async find(ctx) {
    const access = await getCallerAccess(ctx, strapi);

    if (!access.authenticated) {
      return { data: [], meta: { pagination: { page: 1, pageSize: 25, pageCount: 0, total: 0 } } };
    }

    if (!access.isPrivileged || (ctx.query?.scope === 'my' && access.userId != null)) {
      const ownerFilter = { users_permissions_user: { id: { $eq: access.userId } } };
      const existingFilters =
        ctx.query?.filters && typeof ctx.query.filters === 'object' ? ctx.query.filters : null;
      ctx.query = {
        ...ctx.query,
        filters:
          existingFilters && Object.keys(existingFilters).length > 0
            ? { $and: [existingFilters, ownerFilter] }
            : ownerFilter,
      };
    }

    return await super.find(ctx);
  },

  async findOne(ctx) {
    const access = await getCallerAccess(ctx, strapi);
    if (!access.authenticated) {
      return ctx.unauthorized('ابتدا وارد حساب کاربری شوید');
    }

    if (!access.isPrivileged) {
      const existing = await strapi.documents(NOTIFICATION_UID).findOne({
        documentId: ctx.params.id,
        populate: ['users_permissions_user'],
      });
      if (!existing) {
        return ctx.notFound('اعلان مورد نظر یافت نشد');
      }
      if (!isOwner(existing, access.userId)) {
        return ctx.forbidden('دسترسی غیرمجاز');
      }
    }

    return await super.findOne(ctx);
  },

  async create(ctx) {
    const access = await getCallerAccess(ctx, strapi);
    if (!access.authenticated) {
      return ctx.unauthorized('ابتدا وارد حساب کاربری شوید');
    }
    if (!access.isPrivileged) {
      return ctx.forbidden('دسترسی غیرمجاز');
    }
    return await super.create(ctx);
  },

  async update(ctx) {
    const access = await getCallerAccess(ctx, strapi);

    if (!access.authenticated) {
      return ctx.unauthorized('ابتدا وارد حساب کاربری شوید');
    }

    if (!access.isPrivileged) {
      const { id } = ctx.params;
      const existing = await strapi.documents(NOTIFICATION_UID).findOne({
        documentId: id,
        populate: ['users_permissions_user'],
      });

      if (!existing) {
        return ctx.notFound('اعلان مورد نظر یافت نشد');
      }

      if (!isOwner(existing, access.userId)) {
        return ctx.forbidden('دسترسی غیرمجاز');
      }

      ctx.request.body = {
        data: {
          isRead: Boolean(ctx.request?.body?.data?.isRead ?? true),
        },
      };
    }

    return await super.update(ctx);
  },

  async delete(ctx) {
    const access = await getCallerAccess(ctx, strapi);
    if (!access.authenticated) {
      return ctx.unauthorized('ابتدا وارد حساب کاربری شوید');
    }

    const existing = await strapi.documents(NOTIFICATION_UID).findOne({
      documentId: ctx.params.id,
      populate: ['users_permissions_user'],
    });
    if (!existing) {
      return ctx.notFound('اعلان مورد نظر یافت نشد');
    }
    if (!access.isPrivileged && !isOwner(existing, access.userId)) {
      return ctx.forbidden('دسترسی غیرمجاز');
    }

    return await super.delete(ctx);
  },
}));
