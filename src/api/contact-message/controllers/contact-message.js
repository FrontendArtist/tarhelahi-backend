'use strict';

const { createCoreController } = require('@strapi/strapi').factories;

const CONTACT_MESSAGE_UID = 'api::contact-message.contact-message';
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
        const userWithRole = await strapi.entityService.findOne('plugin::users-permissions.user', user.id, {
            populate: ['role'],
        });
        roleType = String(userWithRole?.role?.type || userWithRole?.role?.name || '').trim().toLowerCase();
    }

    return {
        authenticated: true,
        isPrivileged: ADMIN_ROLE_TYPES.has(roleType),
        userId: user.id,
    };
}

function isOwner(existing, userId) {
    return Boolean(existing?.user?.id && userId != null && String(existing.user.id) === String(userId));
}

module.exports = createCoreController(CONTACT_MESSAGE_UID, ({ strapi }) => ({

    /**
     * Override find:
     * - Support front-end users listing only their own messages.
     * - Admins see all messages.
     */
    async find(ctx) {
        const access = await getCallerAccess(ctx, strapi);

        // If not logged in, do not return private contact messages to public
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
            const existing = await strapi.documents(CONTACT_MESSAGE_UID).findOne({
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

        // Safely parse body if it arrives as a string
        if (typeof ctx.request.body === 'string') {
            try {
                ctx.request.body = JSON.parse(ctx.request.body);
            } catch (e) {
                console.error('Failed to parse request body in contact-message create controller:', e);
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

        ctx.request.body.data.status = 'open';
        ctx.request.body.data.replies = ctx.request.body.data.replies || [];

        const { data, meta } = await super.create(ctx);
        return { data, meta };
    },

    /**
     * Override update:
     * - Verify ownership before updating.
     * - Make sure users can only update replies and status, not sender info or other fields.
     */
    async update(ctx) {
        const access = await getCallerAccess(ctx, strapi);
        if (!access.authenticated) {
            return ctx.unauthorized('ابتدا وارد حساب کاربری شوید');
        }

        // Safely parse body if it arrives as a string
        if (typeof ctx.request.body === 'string') {
            try {
                ctx.request.body = JSON.parse(ctx.request.body);
            } catch (e) {
                console.error('Failed to parse request body in contact-message update controller:', e);
            }
        }

        if (!ctx.request.body || !ctx.request.body.data) {
            return ctx.badRequest('درخواست نامعتبر است');
        }

        // Check if message exists and who owns it
        const { id } = ctx.params;

        // Strapi v5: load document using Document Service by documentId (string)
        const existing = await strapi.documents(CONTACT_MESSAGE_UID).findOne({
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

            // A normal user can only update 'replies' and 'status' (e.g. they can re-open a message if closed)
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
     * - Only administrators or API tokens may delete contact messages.
     */
    async delete(ctx) {
        const access = await getCallerAccess(ctx, strapi);
        if (!access.authenticated) {
            return ctx.unauthorized('ابتدا وارد حساب کاربری شوید');
        }
        if (!access.isPrivileged) {
            return ctx.forbidden('دسترسی غیرمجاز');
        }

        return await super.delete(ctx);
    },
}));
