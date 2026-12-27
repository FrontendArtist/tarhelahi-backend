'use strict';

/**
 * message controller
 */

const { createCoreController } = require('@strapi/strapi').factories;

const MESSAGE_UID = 'api::message.message';
const PRIVILEGED_ROLE_TYPES = new Set(['admin', 'administrator', 'mentor']);
const PRIVILEGED_ROLE_NAMES = new Set(['admin', 'administrator', 'mentor', 'استاد']);

async function getCallerAccess(ctx, strapi) {
    const strategyName = ctx?.state?.auth?.strategy?.name;
    if (strategyName === 'api-token' || strategyName === 'admin') {
        return { authenticated: true, isPrivileged: true, userId: null };
    }

    const user = ctx?.state?.user;
    if (!user?.id) {
        return { authenticated: false, isPrivileged: false, userId: null };
    }

    let roleType = String(user?.role?.type || (typeof user?.role === 'string' ? user.role : '')).trim().toLowerCase();
    let roleName = String(user?.role?.name || '').trim().toLowerCase();

    if (!roleType && !roleName && strapi?.db?.query) {
        const dbUser = await strapi.db.query('plugin::users-permissions.user').findOne({
            where: { id: user.id },
            populate: ['role'],
        });
        roleType = String(dbUser?.role?.type || '').trim().toLowerCase();
        roleName = String(dbUser?.role?.name || '').trim().toLowerCase();
    } else if (!roleType && !roleName && strapi?.entityService?.findOne) {
        const userWithRole = await strapi.entityService.findOne('plugin::users-permissions.user', user.id, {
            populate: ['role'],
        });
        roleType = String(userWithRole?.role?.type || '').trim().toLowerCase();
        roleName = String(userWithRole?.role?.name || '').trim().toLowerCase();
    }

    const isPrivileged =
        PRIVILEGED_ROLE_TYPES.has(roleType) || PRIVILEGED_ROLE_NAMES.has(roleName);

    return { authenticated: true, isPrivileged, userId: user.id };
}

function isOwner(existing, userId) {
    return Boolean(existing?.user?.id && userId != null && String(existing.user.id) === String(userId));
}

module.exports = createCoreController(MESSAGE_UID, ({ strapi }) => ({

    /**
     * Override find:
     * - Support front-end users listing only their own messages.
     * - Admins/instructors see all messages.
     */
    async find(ctx) {
        const access = await getCallerAccess(ctx, strapi);

        // If no user is authenticated, do not return private messages
        if (!access.authenticated) {
            return { data: [], meta: { pagination: { page: 1, pageSize: 25, pageCount: 0, total: 0 } } };
        }

        // Check if explicitly requesting personal messages (scope=my) or if normal user
        const isMyScope = !access.isPrivileged || (ctx.query?.scope === 'my' && access.userId != null);

        if (isMyScope) {
            const ownerFilter = { user: { id: { $eq: access.userId } } };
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

        const { data, meta } = await super.find(ctx);
        return { data, meta };
    },

    /**
     * Override findOne:
     * - Always verify ownership from DB (independent of client populate query).
     */
    async findOne(ctx) {
        const access = await getCallerAccess(ctx, strapi);
        if (!access.authenticated) {
            return ctx.unauthorized('ابتدا وارد حساب کاربری شوید');
        }

        if (!access.isPrivileged) {
            const existing = await strapi.documents(MESSAGE_UID).findOne({
                documentId: ctx.params.id,
                populate: ['user'],
            });

            if (!existing) {
                return ctx.notFound('پیام مورد نظر یافت نشد');
            }

            if (!isOwner(existing, access.userId)) {
                return ctx.forbidden('دسترسی غیرمجاز');
            }
        }

        return await super.findOne(ctx);
    },

    /**
     * Override create:
     * - Link message to the logged-in user if authenticated.
     */
    async create(ctx) {
        const user = ctx.state.user;

        if (typeof ctx.request.body === 'string') {
            try {
                ctx.request.body = JSON.parse(ctx.request.body);
            } catch (e) {
                console.error('Failed to parse request body in message create controller:', e);
            }
        }

        if (!ctx.request.body) {
            ctx.request.body = {};
        }
        if (!ctx.request.body.data) {
            ctx.request.body.data = {};
        }

        if (user) {
            ctx.request.body.data.user = user.id;
        }

        ctx.request.body.data.status = ctx.request.body.data.status || 'open';
        ctx.request.body.data.messageType = ctx.request.body.data.messageType || 'instructor';
        ctx.request.body.data.replies = ctx.request.body.data.replies || [];

        const { data, meta } = await super.create(ctx);
        return { data, meta };
    },

    /**
     * Override update:
     * - Verify ownership before updating.
     * - Make sure users can update replies and status.
     */
    async update(ctx) {
        const access = await getCallerAccess(ctx, strapi);
        if (!access.authenticated) {
            return ctx.unauthorized('ابتدا وارد حساب کاربری شوید');
        }

        if (typeof ctx.request.body === 'string') {
            try {
                ctx.request.body = JSON.parse(ctx.request.body);
            } catch (e) {
                console.error('Failed to parse request body in message update controller:', e);
            }
        }

        if (!ctx.request.body || !ctx.request.body.data) {
            return ctx.badRequest('درخواست نامعتبر است');
        }

        const { id } = ctx.params;

        const existing = await strapi.documents(MESSAGE_UID).findOne({
            documentId: id,
            populate: ['user'],
        });

        if (!existing) {
            return ctx.notFound('پیام مورد نظر یافت نشد');
        }

        if (!access.isPrivileged) {
            if (!isOwner(existing, access.userId)) {
                return ctx.forbidden('دسترسی غیرمجاز');
            }

            const allowedPayload = {};
            if (ctx.request.body.data.replies !== undefined) {
                allowedPayload.replies = ctx.request.body.data.replies;
            }
            if (ctx.request.body.data.status !== undefined) {
                allowedPayload.status = ctx.request.body.data.status;
            }
            ctx.request.body.data = allowedPayload;
        }

        const { data, meta } = await super.update(ctx);
        return { data, meta };
    },

    /**
     * Override delete:
     * - Only owner or admin/mentor/api-token can delete a message.
     */
    async delete(ctx) {
        const access = await getCallerAccess(ctx, strapi);
        if (!access.authenticated) {
            return ctx.unauthorized('ابتدا وارد حساب کاربری شوید');
        }

        const existing = await strapi.documents(MESSAGE_UID).findOne({
            documentId: ctx.params.id,
            populate: ['user'],
        });

        if (!existing) {
            return ctx.notFound('پیام مورد نظر یافت نشد');
        }

        if (!access.isPrivileged && !isOwner(existing, access.userId)) {
            return ctx.forbidden('دسترسی غیرمجاز');
        }

        return await super.delete(ctx);
    },
}));
