'use strict';

/**
 * course controller
 */

const { createCoreController } = require('@strapi/strapi').factories;

const ADMIN_ROLE_TYPES = new Set(['administrator', 'admin']);

function hasZeroPrice(price) {
    if (typeof price !== 'number' && typeof price !== 'string') return false;
    if (typeof price === 'string' && !price.trim()) return false;
    return Number(price) === 0;
}

function getRoleString(user) {
    return String(user?.role?.type || user?.role?.name || user?.role || '')
        .trim()
        .toLowerCase();
}

async function isPrivilegedCourseCaller(ctx, strapi) {
    const strategyName = ctx?.state?.auth?.strategy?.name;
    if (strategyName === 'api-token' || strategyName === 'admin') {
        return true;
    }

    const user = ctx?.state?.user;
    if (!user?.id) {
        return false;
    }

    let roleStr = getRoleString(user);
    if (!roleStr && strapi?.db?.query) {
        const dbUser = await strapi.db.query('plugin::users-permissions.user').findOne({
            where: { id: user.id },
            populate: ['role'],
        });
        roleStr = getRoleString(dbUser);
    }

    return ADMIN_ROLE_TYPES.has(roleStr);
}

function stripLessons(lessons) {
    if (!Array.isArray(lessons)) return lessons;
    return lessons.map((lesson) => {
        if (!lesson || typeof lesson !== 'object' || lesson.isFree === true) {
            return lesson;
        }
        return {
            ...lesson,
            audioUrl: null,
            videoUrl: null,
        };
    });
}

function stripPaidLessonMediaFromObject(course) {
    if (!course || typeof course !== 'object') return course;

    const isFreeCourse =
        course.isFree === true ||
        (hasZeroPrice(course.price) && !(Number(course.internationalPrice) > 0));

    if (isFreeCourse) {
        return course;
    }

    const sanitized = { ...course };

    if (Array.isArray(course.curriculum)) {
        sanitized.curriculum = stripLessons(course.curriculum);
    }

    if (Array.isArray(course.chapters)) {
        sanitized.chapters = course.chapters.map((chapter) => {
            if (!chapter || typeof chapter !== 'object' || hasZeroPrice(chapter.price)) {
                return chapter;
            }
            if (!Array.isArray(chapter.lessons)) {
                return chapter;
            }
            return {
                ...chapter,
                lessons: stripLessons(chapter.lessons),
            };
        });
    }

    return sanitized;
}

function stripPaidLessonMediaFromCourse(courseNode) {
    if (!courseNode || typeof courseNode !== 'object') return courseNode;
    if (courseNode.attributes && typeof courseNode.attributes === 'object') {
        return {
            ...courseNode,
            attributes: stripPaidLessonMediaFromObject(courseNode.attributes),
        };
    }
    return stripPaidLessonMediaFromObject(courseNode);
}

module.exports = createCoreController('api::course.course', ({ strapi }) => ({
    async find(ctx) {
        const response = await super.find(ctx);
        if (response?.data && !(await isPrivilegedCourseCaller(ctx, strapi))) {
            response.data = Array.isArray(response.data)
                ? response.data.map(stripPaidLessonMediaFromCourse)
                : stripPaidLessonMediaFromCourse(response.data);
        }
        return response;
    },

    async findOne(ctx) {
        const response = await super.findOne(ctx);
        if (response?.data && !(await isPrivilegedCourseCaller(ctx, strapi))) {
            response.data = stripPaidLessonMediaFromCourse(response.data);
        }
        return response;
    },

    async update(ctx) {
        const { id } = ctx.params; // documentId in Strapi 5
        const body = ctx.request.body || {};
        const data = body.data || {};

        // Check if client passed publishedAt explicitly in the payload
        if (Object.prototype.hasOwnProperty.call(data, 'publishedAt')) {
            const { publishedAt, ...otherData } = data;

            // Update other fields first if there are any
            if (Object.keys(otherData).length > 0) {
                await strapi.documents('api::course.course').update({
                    documentId: id,
                    data: otherData,
                });
            }

            // Publish/Unpublish using the Document Service
            let entry;
            if (publishedAt === null) {
                entry = await strapi.documents('api::course.course').unpublish({
                    documentId: id,
                });
            } else {
                entry = await strapi.documents('api::course.course').publish({
                    documentId: id,
                });
            }

            return { data: entry };
        }

        // Default controller update behavior
        return await super.update(ctx);
    },
}));
