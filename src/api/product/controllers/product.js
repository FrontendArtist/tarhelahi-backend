'use strict';

/**
 * product controller
 */

const { createCoreController } = require('@strapi/strapi').factories;
const productViewCounter = require('../../../services/productViewCounter');
const byeMoneyOrigins = require('../../../services/byeMoneyShippingOrigins');
const {
    isPublishingData,
    assertEffectiveOriginForPublish,
    withVerifiedOriginScope,
    PUBLISHED_CLEAR_ORIGIN_MESSAGE,
} = require('../../../services/productShippingOriginMiddleware');

const ADMIN_ROLE_TYPES = new Set(['administrator', 'admin']);
const PRODUCT_UID = 'api::product.product';
const INVALID_REGION_CODE_MESSAGE = 'کد منطقه ارسال معتبر نیست.';

function sendOriginServiceUnavailable(ctx, error) {
    ctx.status = 503;
    ctx.body = {
        error: {
            status: 503,
            name: 'ServiceUnavailableError',
            message: error?.message || byeMoneyOrigins.ORIGIN_SERVICE_UNAVAILABLE_MESSAGE,
            details: {
                code: error?.code || 'ORIGIN_SERVICE_UNAVAILABLE',
            },
        },
    };
}

function parseRegionCodeQuery(query) {
    if (!query || !Object.prototype.hasOwnProperty.call(query, 'regionCode')) {
        return { provided: false, value: null };
    }
    const raw = query.regionCode;
    if (raw === undefined || raw === null || raw === '') {
        return { provided: false, value: null };
    }
    if (typeof raw !== 'string') {
        return { provided: true, invalid: true, value: null };
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return { provided: true, invalid: true, value: null };
    }
    if (!byeMoneyOrigins.isValidSlug(trimmed)) {
        return { provided: true, invalid: true, value: null };
    }
    return { provided: true, invalid: false, value: trimmed };
}

function mergeRegionOriginFilter(filters, originIds) {
    // کلید اصلی هرگز null نیست؛ فیلتر خالی نیز از مسیر معمول اعتبارسنجی و صفحه‌بندی عبور می‌کند.
    const regionFilter = originIds.length === 0
        ? { id: { $null: true } }
        : { shippingOrigin: { originId: { $in: [...originIds] } } };
    if (!filters || typeof filters !== 'object' || Object.keys(filters).length === 0) {
        return regionFilter;
    }
    if (Array.isArray(filters.$and)) {
        return { ...filters, $and: [...filters.$and, regionFilter] };
    }
    return { $and: [filters, regionFilter] };
}

function hasPopulatedShippingOrigin(entity) {
    const origin = entity?.shippingOrigin;
    return Boolean(origin && typeof origin === 'object' && !Array.isArray(origin));
}

function applyOriginEnrichmentToResponse(response, snapshot) {
    if (!response?.data) return response;
    if (Array.isArray(response.data)) {
        response.data = response.data.map((item) => (
            hasPopulatedShippingOrigin(item)
                ? { ...item, shippingOrigin: byeMoneyOrigins.enrichOriginObject(item.shippingOrigin, snapshot) }
                : item
        ));
        return response;
    }
    if (hasPopulatedShippingOrigin(response.data)) {
        response.data = {
            ...response.data,
            shippingOrigin: byeMoneyOrigins.enrichOriginObject(response.data.shippingOrigin, snapshot),
        };
    }
    return response;
}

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
    async find(ctx) {
        let isByeMoney = false;
        try {
            isByeMoney = byeMoneyOrigins.isByeMoneyAuthority();
        } catch (error) {
            if (error?.status === 503) {
                return sendOriginServiceUnavailable(ctx, error);
            }
            throw error;
        }

        const regionQuery = parseRegionCodeQuery(ctx.query);
        let regionSnapshot = null;

        if (regionQuery.provided) {
            if (regionQuery.invalid) {
                return ctx.badRequest(INVALID_REGION_CODE_MESSAGE);
            }

            if (!isByeMoney) {
                return sendOriginServiceUnavailable(ctx, {
                    code: 'REGION_FILTER_DISABLED',
                    message: byeMoneyOrigins.REGION_FILTER_DISABLED_MESSAGE,
                });
            }

            try {
                regionSnapshot = await byeMoneyOrigins.getActiveCatalogOrigins({ forceFresh: false });
            } catch (error) {
                if (error?.status === 503) {
                    return sendOriginServiceUnavailable(ctx, error);
                }
                throw error;
            }

            const matchingOriginIds = regionSnapshot.originIdsByRegionCode.get(regionQuery.value) || [];
            const { regionCode: _removed, ...restQuery } = ctx.query || {};
            ctx.query = {
                ...restQuery,
                filters: mergeRegionOriginFilter(restQuery.filters, matchingOriginIds),
            };
        } else if (ctx.query && Object.prototype.hasOwnProperty.call(ctx.query, 'regionCode')) {
            const { regionCode: _removed, ...restQuery } = ctx.query;
            ctx.query = restQuery;
        }

        const response = await super.find(ctx);
        if (!isByeMoney || !Array.isArray(response?.data) || !response.data.some(hasPopulatedShippingOrigin)) {
            return response;
        }

        let snapshot = regionSnapshot;
        if (!snapshot) {
            try {
                snapshot = await byeMoneyOrigins.getCatalogOriginsSafe();
            } catch (error) {
                if (error?.status === 503) {
                    return sendOriginServiceUnavailable(ctx, error);
                }
                throw error;
            }
        }

        return applyOriginEnrichmentToResponse(response, snapshot);
    },

    async create(ctx) {
        const roleType = ctx.state?.user?.role?.type;
        if (!ADMIN_ROLE_TYPES.has(roleType)) {
            try {
                return await super.create(ctx);
            } catch (error) {
                if (error?.status === 503) {
                    return sendOriginServiceUnavailable(ctx, error);
                }
                throw error;
            }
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
        let entry;
        try {
            entry = await withVerifiedOriginScope(async () => {
                if (isPublishingData(rawData)) {
                    await assertEffectiveOriginForPublish(strapi, {
                        data: createData,
                        checkAuthority: true,
                    });
                }
                let created = await strapi.documents(PRODUCT_UID).create({
                    ...sanitizedQuery,
                    data: {
                        ...createData,
                        ...(editorName ? { lastEditedBy: editorName } : {}),
                    },
                });

                if (rawData.publishedAt) {
                    const published = await strapi.documents(PRODUCT_UID).publish({
                        documentId: created.documentId,
                    });
                    created = published?.entries?.[0] || published || created;
                }
                return created;
            });
        } catch (error) {
            if (error?.status === 503) {
                return sendOriginServiceUnavailable(ctx, error);
            }
            throw error;
        }

        const sanitizedEntity = await this.sanitizeOutput(entry, ctx);
        ctx.status = 201;
        return this.transformResponse(sanitizedEntity);
    },

    async findOne(ctx) {
        let isByeMoney = false;
        try {
            isByeMoney = byeMoneyOrigins.isByeMoneyAuthority();
        } catch (error) {
            if (error?.status === 503) {
                return sendOriginServiceUnavailable(ctx, error);
            }
            throw error;
        }

        const response = await super.findOne(ctx);
        if (response?.data && isByeMoney && hasPopulatedShippingOrigin(response.data)) {
            try {
                const snapshot = await byeMoneyOrigins.getCatalogOriginsSafe();
                applyOriginEnrichmentToResponse(response, snapshot);
            } catch (error) {
                if (error?.status === 503) {
                    return sendOriginServiceUnavailable(ctx, error);
                }
                throw error;
            }
        }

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
            try {
                entry = await withVerifiedOriginScope(async () => {
                    if (hasPublishedAt && isPublishingData(data)) {
                        await assertEffectiveOriginForPublish(strapi, {
                            data: otherData,
                            documentId: id,
                            clearMessage: PUBLISHED_CLEAR_ORIGIN_MESSAGE,
                            checkAuthority: true,
                        });
                    }

                    let updated = null;
                    if (Object.keys(otherData).length > 0) {
                        updated = await strapi.documents(PRODUCT_UID).update({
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
                            updated = unpublished?.entries?.[0] || unpublished || updated;
                        } else {
                            const published = await strapi.documents(PRODUCT_UID).publish({
                                documentId: id,
                            });
                            updated = published?.entries?.[0] || published || updated;
                        }
                    }

                    return updated;
                });
            } catch (error) {
                if (error?.status === 503) {
                    return sendOriginServiceUnavailable(ctx, error);
                }
                throw error;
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

            let entry;
            try {
                entry = await withVerifiedOriginScope(async () => {
                    if (isPublishingData(data)) {
                        await assertEffectiveOriginForPublish(strapi, {
                            data: otherData,
                            documentId: id,
                            clearMessage: PUBLISHED_CLEAR_ORIGIN_MESSAGE,
                            checkAuthority: true,
                        });
                    }

                    // Update other fields first if there are any
                    if (Object.keys(otherData).length > 0) {
                        await strapi.documents(PRODUCT_UID).update({
                            documentId: id,
                            data: otherData,
                        });
                    }

                    // Publish/Unpublish using the Document Service
                    if (publishedAt === null) {
                        return strapi.documents(PRODUCT_UID).unpublish({
                            documentId: id,
                        });
                    }
                    return strapi.documents(PRODUCT_UID).publish({
                        documentId: id,
                    });
                });
            } catch (error) {
                if (error?.status === 503) {
                    return sendOriginServiceUnavailable(ctx, error);
                }
                throw error;
            }

            return { data: entry };
        }

        // Default controller update behavior
        try {
            return await super.update(ctx);
        } catch (error) {
            if (error?.status === 503) {
                return sendOriginServiceUnavailable(ctx, error);
            }
            throw error;
        }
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
