'use strict';

/**
 * comment controller
 */

const { createCoreController } = require('@strapi/strapi').factories;

const COMMENT_UID = 'api::comment.comment';
const ADMIN_ROLE_TYPES = new Set(['admin', 'administrator']);

function maskPhoneUsername(value) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return value;

  if (/^(?:\+98|0098|98|0)?9\d{9}$/.test(trimmed)) {
    const normalized = trimmed.replace(/^(?:\+98|0098|98)/, '');
    const local = normalized.startsWith('0') ? normalized : `0${normalized}`;
    return `${local.slice(0, 4)}***${local.slice(-4)}`;
  }

  if (/^\+?\d{10,15}$/.test(trimmed)) {
    return `${trimmed.slice(0, 4)}***${trimmed.slice(-3)}`;
  }

  return value;
}

function sanitizeUserObject(user) {
  if (!user || typeof user !== 'object') return user;
  const sanitized = { ...user };
  if (typeof sanitized.username === 'string') {
    sanitized.username = maskPhoneUsername(sanitized.username);
  }
  delete sanitized.phoneNumber;
  delete sanitized.email;
  return sanitized;
}

function sanitizeCommentFields(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const next = { ...obj };

  if (next.user && typeof next.user === 'object') {
    if (next.user.data && typeof next.user.data === 'object') {
      const dataNode = next.user.data;
      next.user = {
        ...next.user,
        data: dataNode.attributes
          ? { ...dataNode, attributes: sanitizeUserObject(dataNode.attributes) }
          : sanitizeUserObject(dataNode),
      };
    } else {
      next.user = sanitizeUserObject(next.user);
    }
  }

  if (Array.isArray(next.comment_replies)) {
    next.comment_replies = next.comment_replies.map(sanitizeCommentNode);
  } else if (Array.isArray(next.comment_replies?.data)) {
    next.comment_replies = {
      ...next.comment_replies,
      data: next.comment_replies.data.map(sanitizeCommentNode),
    };
  }

  return next;
}

function sanitizeCommentNode(node) {
  if (!node || typeof node !== 'object') return node;
  if (node.attributes && typeof node.attributes === 'object') {
    return {
      ...node,
      attributes: sanitizeCommentFields(node.attributes),
    };
  }
  return sanitizeCommentFields(node);
}

async function isPrivilegedCaller(ctx, strapi) {
  const strategyName = ctx?.state?.auth?.strategy?.name;
  if (strategyName === 'api-token' || strategyName === 'admin') {
    return true;
  }

  const user = ctx?.state?.user;
  if (!user?.id) {
    return false;
  }

  let roleStr = String(user?.role?.type || user?.role?.name || (typeof user?.role === 'string' ? user.role : ''))
    .trim()
    .toLowerCase();

  if (!roleStr && strapi?.db?.query) {
    const dbUser = await strapi.db.query('plugin::users-permissions.user').findOne({
      where: { id: user.id },
      populate: ['role'],
    });
    roleStr = String(dbUser?.role?.type || dbUser?.role?.name || '').trim().toLowerCase();
  }

  return ADMIN_ROLE_TYPES.has(roleStr);
}

module.exports = createCoreController(COMMENT_UID, ({ strapi }) => ({
  async find(ctx) {
    const privileged = await isPrivilegedCaller(ctx, strapi);
    if (!privileged) {
      const approvedFilter = { isApproved: { $eq: true } };
      const existingFilters =
        ctx.query?.filters && typeof ctx.query.filters === 'object' ? ctx.query.filters : null;
      ctx.query = {
        ...ctx.query,
        filters:
          existingFilters && Object.keys(existingFilters).length > 0
            ? { $and: [existingFilters, approvedFilter] }
            : approvedFilter,
      };
    }

    const response = await super.find(ctx);
    if (!privileged && response?.data) {
      response.data = Array.isArray(response.data)
        ? response.data.map(sanitizeCommentNode)
        : sanitizeCommentNode(response.data);
    }
    return response;
  },

  async findOne(ctx) {
    const privileged = await isPrivilegedCaller(ctx, strapi);
    const response = await super.findOne(ctx);

    if (!privileged && response?.data) {
      const isApproved =
        response.data.isApproved ?? response.data.attributes?.isApproved;
      if (isApproved !== true) {
        return ctx.notFound('نظر مورد نظر یافت نشد');
      }
      response.data = sanitizeCommentNode(response.data);
    }
    return response;
  },
}));
