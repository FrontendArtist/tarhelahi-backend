'use strict';

/**
 * mentor-form-setting controller
 * Strapi v5 — Single Type
 */

const { createCoreController } = require('@strapi/strapi').factories;

const ALLOWED_ROLE_TYPES = new Set(['administrator', 'admin', 'mentor']);
const ALLOWED_ROLE_NAMES = new Set(['administrator', 'admin', 'mentor', 'استاد']);

async function requireMentorOrAdmin(ctx, strapi) {
  const strategyName = ctx?.state?.auth?.strategy?.name;
  if (strategyName === 'api-token' || strategyName === 'admin') {
    return true;
  }

  const user = ctx?.state?.user;
  if (!user?.id) {
    ctx.unauthorized('ابتدا وارد حساب کاربری شوید');
    return false;
  }

  let roleType = String(user?.role?.type || (typeof user?.role === 'string' ? user.role : ''))
    .trim()
    .toLowerCase();
  let roleName = String(user?.role?.name || '').trim().toLowerCase();

  if (!roleType && !roleName && strapi?.db?.query) {
    const dbUser = await strapi.db.query('plugin::users-permissions.user').findOne({
      where: { id: user.id },
      populate: ['role'],
    });
    roleType = String(dbUser?.role?.type || '').trim().toLowerCase();
    roleName = String(dbUser?.role?.name || '').trim().toLowerCase();
  }

  if (ALLOWED_ROLE_TYPES.has(roleType) || ALLOWED_ROLE_NAMES.has(roleName)) {
    return true;
  }

  ctx.forbidden('دسترسی فقط برای مدیر یا استاد مجاز است.');
  return false;
}

module.exports = createCoreController('api::mentor-form-setting.mentor-form-setting', ({ strapi }) => ({
  async update(ctx) {
    if (!(await requireMentorOrAdmin(ctx, strapi))) {
      return;
    }
    return await super.update(ctx);
  },

  async delete(ctx) {
    if (!(await requireMentorOrAdmin(ctx, strapi))) {
      return;
    }
    return await super.delete(ctx);
  },
}));
