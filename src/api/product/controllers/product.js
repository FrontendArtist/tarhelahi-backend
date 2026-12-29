'use strict';

/**
 * product controller
 */

const { createCoreController } = require('@strapi/strapi').factories;
const productViewCounter = require('../../../services/productViewCounter');

const ADMIN_ROLE_TYPES = new Set(['administrator', 'admin']);
const PRODUCT_UID = 'api::product.product';

function formatAdminActorName(user) {
    if (!user || typeof user !== 'object') return null;
    const fullName = [user.firstName, user.lastName].filter(Boolean).join(' ').trim();
    return fullName || user.username || user.email || (user.id != null ? String(user.id) : null);
}

function stripPrivateSupplyCost(data) {
    if (!data || typeof data !== 'object') return { publicData: data, supplyCost: null };
    const { purchasePrice, purchasePriceCurrency, ...rest } = data;
    const variantCosts = Array.isArray(rest.variants)
        ? rest.variants.map((v) => {
            if (!v || typeof v !== 'object') return null;
            return {
                hasId: Object.prototype.hasOwnProperty.call(v, 'id'),
                id: v.id,
                hasCost: Object.prototype.hasOwnProperty.call(v, 'purchasePrice'),
                purchasePrice: v.purchasePrice,
                hasCurrency: Object.prototype.hasOwnProperty.call(v, 'purchasePriceCurrency'),
                purchasePriceCurrency: v.purchasePriceCurrency,
            };
        })
        : null;

    if (Array.isArray(rest.variants)) {
        rest.variants = rest.variants.map((v) => {
            if (!v || typeof v !== 'object') return v;
            const { id: _vid, purchasePrice: _vp, purchasePriceCurrency: _vc, ...vRest } = v;
            return vRest;
        });
    }

    return {
        publicData: rest,
        supplyCost: {
            hasCost: Object.prototype.hasOwnProperty.call(data, 'purchasePrice'),
            purchasePrice,
            hasCurrency: Object.prototype.hasOwnProperty.call(data, 'purchasePriceCurrency'),
            purchasePriceCurrency,
            variantCosts,
        },
    };
}

function restorePrivateSupplyCost(sanitizedData, supplyCost) {
    if (!sanitizedData || typeof sanitizedData !== 'object' || !supplyCost) return sanitizedData;
    const restored = { ...sanitizedData };
    if (supplyCost.hasCost) restored.purchasePrice = supplyCost.purchasePrice;
    if (supplyCost.hasCurrency) restored.purchasePriceCurrency = supplyCost.purchasePriceCurrency;
    if (Array.isArray(restored.variants) && Array.isArray(supplyCost.variantCosts)) {
        restored.variants = restored.variants.map((v, idx) => {
            const vc = supplyCost.variantCosts[idx];
            if (!v || typeof v !== 'object' || !vc) return v;
            return {
                ...v,
                ...(!v.integrationId && vc.hasId && vc.id != null ? { id: vc.id } : {}),
                ...(vc.hasCost ? { purchasePrice: vc.purchasePrice } : {}),
                ...(vc.hasCurrency ? { purchasePriceCurrency: vc.purchasePriceCurrency } : {}),
            };
        });
    }
    return restored;
}

module.exports = createCoreController(PRODUCT_UID, ({ strapi }) => ({
    async create(ctx) {
        const roleType = ctx.state?.user?.role?.type;
        if (!ADMIN_ROLE_TYPES.has(roleType)) {
            return await super.create(ctx);
        }

        const body = ctx.request.body || {};
        const rawData = body.data;
        if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
            return await super.create(ctx);
        }

        await this.validateQuery(ctx);
        const sanitizedQuery = await this.sanitizeQuery(ctx);
        const { publicData, supplyCost } = stripPrivateSupplyCost(rawData);
        await this.validateInput(publicData, ctx);
        const sanitizedInput = await this.sanitizeInput(publicData, ctx);
        const dataWithCost = restorePrivateSupplyCost(sanitizedInput, supplyCost);

        const { publishedAt: _strippedPub, ...createData } = dataWithCost;
        const editorName = formatAdminActorName(ctx.state?.user);
        let entry = await strapi.documents(PRODUCT_UID).create({
            ...sanitizedQuery,
            data: {
                ...createData,
                ...(editorName ? { lastEditedBy: editorName } : {}),
            },
        });

        if (rawData.publishedAt) {
            const published = await strapi.documents(PRODUCT_UID).publish({
                documentId: entry.documentId,
            });
            entry = published?.entries?.[0] || published || entry;
        }

        const sanitizedEntity = await this.sanitizeOutput(entry, ctx);
        ctx.status = 201;
        return this.transformResponse(sanitizedEntity);
    },

    async findOne(ctx) {
        const response = await super.findOne(ctx);
        const roleType = ctx.state?.user?.role?.type;
        if (!response?.data || !ADMIN_ROLE_TYPES.has(roleType)) {
            return response;
        }

        const documentId = ctx.params?.id || response.data.documentId;
        if (!documentId) {
            return response;
        }

        const status = ctx.query?.status;
        const where = status === 'published'
            ? { documentId, publishedAt: { $notNull: true } }
            : { documentId, publishedAt: null };
        const raw = await strapi.db.query('api::product.product').findOne({
            where,
            populate: { variants: true },
        }) || await strapi.db.query('api::product.product').findOne({
            where: { documentId },
            populate: { variants: true },
        });

        if (!raw) {
            return response;
        }

        const data = response.data;
        if (raw.purchasePrice !== undefined) {
            data.purchasePrice = raw.purchasePrice;
        }
        if (raw.purchasePriceCurrency !== undefined) {
            data.purchasePriceCurrency = raw.purchasePriceCurrency;
        }
        if (raw.lastEditedBy !== undefined) {
            data.lastEditedBy = raw.lastEditedBy;
        }
        if (Array.isArray(data.variants) && Array.isArray(raw.variants)) {
            const byUuid = new Map();
            const byId = new Map();
            for (const rv of raw.variants) {
                if (rv?.integrationId) byUuid.set(String(rv.integrationId).toLowerCase(), rv);
                if (rv?.id != null) byId.set(Number(rv.id), rv);
            }
            data.variants = data.variants.map((v) => {
                const match = (v?.integrationId && byUuid.get(String(v.integrationId).toLowerCase()))
                    || (v?.id != null && byId.get(Number(v.id)))
                    || null;
                if (!match) return v;
                return {
                    ...v,
                    purchasePrice: match.purchasePrice ?? null,
                    purchasePriceCurrency: match.purchasePriceCurrency ?? 'IRR',
                };
            });
        }

        return response;
    },

    async update(ctx) {
        const { id } = ctx.params; // documentId in Strapi 5
        const body = ctx.request.body || {};
        const data = body.data || {};
        const roleType = ctx.state?.user?.role?.type;
        const isAdmin = ADMIN_ROLE_TYPES.has(roleType);

        if (isAdmin && data && typeof data === 'object' && !Array.isArray(data)) {
            await this.validateQuery(ctx);
            const sanitizedQuery = await this.sanitizeQuery(ctx);
            const { publicData, supplyCost } = stripPrivateSupplyCost(data);
            await this.validateInput(publicData, ctx);
            const sanitizedInput = await this.sanitizeInput(publicData, ctx);
            const dataWithCost = restorePrivateSupplyCost(sanitizedInput, supplyCost);

            const hasPublishedAt = Object.prototype.hasOwnProperty.call(data, 'publishedAt');
            const requestedPublishedAt = data.publishedAt;
            const { publishedAt: _strippedPub, ...otherData } = dataWithCost;
            const editorName = formatAdminActorName(ctx.state?.user);
            if (editorName && (Object.keys(otherData).length > 0 || hasPublishedAt)) {
                otherData.lastEditedBy = editorName;
            }

            let entry = null;
            if (Object.keys(otherData).length > 0) {
                entry = await strapi.documents(PRODUCT_UID).update({
                    ...sanitizedQuery,
                    documentId: id,
                    data: otherData,
                });
            }

            if (hasPublishedAt) {
                if (requestedPublishedAt === null) {
                    const unpublished = await strapi.documents(PRODUCT_UID).unpublish({
                        documentId: id,
                    });
                    entry = unpublished?.entries?.[0] || unpublished || entry;
                } else {
                    const published = await strapi.documents(PRODUCT_UID).publish({
                        documentId: id,
                    });
                    entry = published?.entries?.[0] || published || entry;
                }
            }

            if (!entry) {
                entry = await strapi.documents(PRODUCT_UID).findOne({
                    ...sanitizedQuery,
                    documentId: id,
                });
            }

            const sanitizedEntity = await this.sanitizeOutput(entry, ctx);
            return this.transformResponse(sanitizedEntity);
        }

        // Check if client passed publishedAt explicitly in the payload
        if (Object.prototype.hasOwnProperty.call(data, 'publishedAt')) {
            const { publishedAt, ...otherData } = data;

            // Update other fields first if there are any
            if (Object.keys(otherData).length > 0) {
                await strapi.documents(PRODUCT_UID).update({
                    documentId: id,
                    data: otherData,
                });
            }

            // Publish/Unpublish using the Document Service
            let entry;
            if (publishedAt === null) {
                entry = await strapi.documents(PRODUCT_UID).unpublish({
                    documentId: id,
                });
            } else {
                entry = await strapi.documents(PRODUCT_UID).publish({
                    documentId: id,
                });
            }

            return { data: entry };
        }

        // Default controller update behavior
        return await super.update(ctx);
    },

    async trackView(ctx) {
        const documentId = typeof ctx.params?.documentId === 'string'
            ? ctx.params.documentId.trim()
            : '';
        if (!productViewCounter.isValidDocumentId(documentId)) {
            return ctx.badRequest('شناسه محصول نامعتبر است.');
        }

        const userAgent = ctx.request?.headers?.['user-agent'] || '';
        if (productViewCounter.isBotUserAgent(userAgent)) {
            return ctx.send({ success: true, ignored: true });
        }

        productViewCounter.recordView(documentId, strapi);
        return ctx.send({ success: true });
    },

    async reorder(ctx) {
        const items = ctx.request?.body?.items;
        if (!Array.isArray(items) || items.length === 0 || items.length > 1000) {
            return ctx.badRequest('لیست چیدمان محصولات نامعتبر است.');
        }

        const deduped = new Map();
        for (const item of items) {
            if (!item || typeof item !== 'object') {
                return ctx.badRequest('ساختار آیتم چیدمان نامعتبر است.');
            }
            const documentId = typeof item.documentId === 'string' ? item.documentId.trim() : '';
            if (!productViewCounter.isValidDocumentId(documentId)) {
                return ctx.badRequest('شناسه محصول در چیدمان نامعتبر است.');
            }

            const { displayOrder } = item;
            if (displayOrder !== null) {
                if (
                    typeof displayOrder !== 'number' ||
                    !Number.isSafeInteger(displayOrder) ||
                    displayOrder < 1 ||
                    displayOrder > 100000
                ) {
                    return ctx.badRequest('رتبه نمایش باید null یا عدد صحیح بین ۱ تا ۱۰۰۰۰۰ باشد.');
                }
            }
            deduped.set(documentId, displayOrder);
        }

        const entries = Array.from(deduped.entries());
        const knex = strapi.db.connection;
        await knex.transaction(async (trx) => {
            for (const [documentId, displayOrder] of entries) {
                await trx('products')
                    .where({ document_id: documentId })
                    .update({ display_order: displayOrder });
            }
        });

        return ctx.send({ success: true, updatedCount: entries.length });
    },
}));
