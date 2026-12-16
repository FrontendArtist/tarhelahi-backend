'use strict';

/**
 * category controller
 */

const { createCoreController } = require('@strapi/strapi').factories;

const CATEGORY_UID = 'api::category.category';

module.exports = createCoreController(CATEGORY_UID, ({ strapi }) => ({
    async update(ctx) {
        const { id } = ctx.params; // documentId in Strapi 5
        const body = ctx.request.body || {};
        const data = body.data || {};

        if (data && typeof data === 'object' && !Array.isArray(data) && Object.prototype.hasOwnProperty.call(data, 'publishedAt')) {
            await this.validateQuery(ctx);
            const sanitizedQuery = await this.sanitizeQuery(ctx);
            const { publishedAt, ...otherData } = data;

            let entry = null;
            if (Object.keys(otherData).length > 0) {
                entry = await strapi.documents(CATEGORY_UID).update({
                    ...sanitizedQuery,
                    documentId: id,
                    data: otherData,
                });
            }

            if (publishedAt === null) {
                const unpublished = await strapi.documents(CATEGORY_UID).unpublish({
                    documentId: id,
                });
                entry = unpublished?.entries?.[0] || unpublished || entry;
            } else {
                const published = await strapi.documents(CATEGORY_UID).publish({
                    documentId: id,
                });
                entry = published?.entries?.[0] || published || entry;
            }

            const refreshed = await strapi.documents(CATEGORY_UID).findOne({
                ...sanitizedQuery,
                documentId: id,
                status: publishedAt === null ? 'draft' : 'published',
            });
            if (refreshed) {
                entry = refreshed;
            }

            const sanitizedEntity = await this.sanitizeOutput(entry, ctx);
            return this.transformResponse(sanitizedEntity);
        }

        return await super.update(ctx);
    },
}));
