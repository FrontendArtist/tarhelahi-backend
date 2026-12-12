'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

// Mock @strapi/strapi createCoreService factory
const Module = require('node:module');
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === '@strapi/strapi') {
    return {
      factories: {
        createCoreService: (uid, fn) => ({ strapi }) => fn({ strapi }),
      },
    };
  }
  return origLoad.apply(this, arguments);
};

const createNotificationService = require('../src/api/notification/services/notification');

function createMockStrapi({ orders = [], messages = [], contactMessages = [], users = [] } = {}) {
  const notifications = [];
  let nextId = 1;

  const strapi = {
    db: {
      query: (uid) => {
        if (uid === 'api::notification.notification') {
          return {
            findMany: async ({ where = {} }) => {
              return notifications
                .filter((n) => {
                  if (
                    where.users_permissions_user?.id &&
                    n.users_permissions_user !== where.users_permissions_user.id
                  ) {
                    return false;
                  }
                  if (where.eventKey !== undefined && n.eventKey !== where.eventKey) {
                    return false;
                  }
                  if (where.rawId !== undefined && n.rawId !== where.rawId) {
                    return false;
                  }
                  if (where.isRead !== undefined && n.isRead !== where.isRead) {
                    return false;
                  }
                  return true;
                })
                .sort((a, b) => b.id - a.id);
            },
            updateMany: async ({ where = {}, data = {} }) => {
              const ids = where.id?.$in || [];
              let count = 0;
              for (const n of notifications) {
                if (ids.includes(n.id)) {
                  Object.assign(n, data);
                  count++;
                }
              }
              return { count };
            },
            create: async ({ data }) => {
              const record = { id: nextId++, documentId: `notif-${nextId}`, ...data };
              notifications.push(record);
              return record;
            },
          };
        }
        if (uid === 'api::order.order') {
          return {
            findOne: async ({ where }) => orders.find((o) => o.id === where.id) || null,
            findMany: async ({ where }) =>
              orders.filter((o) => String(o.documentId) === String(where.document_id)),
          };
        }
        if (uid === 'api::message.message') {
          return {
            findOne: async ({ where }) => messages.find((m) => m.id === where.id) || null,
            findMany: async ({ where }) =>
              messages.filter((m) => String(m.documentId) === String(where.document_id)),
          };
        }
        if (uid === 'api::contact-message.contact-message') {
          return {
            findOne: async ({ where }) => contactMessages.find((m) => m.id === where.id) || null,
            findMany: async ({ where }) =>
              contactMessages.filter((m) => String(m.documentId) === String(where.document_id)),
          };
        }
        if (uid === 'plugin::users-permissions.user') {
          return {
            findOne: async ({ where = {} }) => {
              if (where.documentId !== undefined) {
                return users.find((u) => u.documentId === where.documentId) || null;
              }
              if (where.id !== undefined) {
                return users.find((u) => u.id === where.id) || null;
              }
              const orConds = where.$or || [];
              return (
                users.find((u) =>
                  orConds.some(
                    (c) =>
                      (c.phoneNumber && u.phoneNumber === c.phoneNumber) ||
                      (c.email && u.email === c.email)
                  )
                ) || null
              );
            },
          };
        }
        return {};
      },
    },
  };

  return {
    strapi,
    notifications,
    service: createNotificationService({ strapi }),
  };
}

test('تغییر وضعیت سفارش از در حال بررسی به تایید شده، اعلان قبلی را خوانده‌شده می‌کند و اعلان تایید می‌سازد', async () => {
  const order = {
    id: 101,
    documentId: 'order-doc-101',
    user: { id: 5 },
    paymentMethod: 'card_to_card',
    orderStatus: 'pending',
    paymentStatus: 'pending_verification',
    items: [{ title: 'دوره جامع' }],
  };

  const { notifications, service } = createMockStrapi({ orders: [order] });

  await service.syncOrderNotification('order-doc-101');
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].type, 'pending_verification');
  assert.equal(notifications[0].isRead, false);

  // ادمین سفارش را تایید می‌کند
  order.orderStatus = 'paid';
  order.paymentStatus = 'paid';
  await service.syncOrderNotification('order-doc-101');

  assert.equal(notifications.length, 2);
  assert.equal(notifications[0].isRead, true); // اعلان قبلی خودکار خوانده شد
  assert.equal(notifications[1].type, 'confirmed');
  assert.equal(notifications[1].isRead, false);
  assert.match(notifications[1].notifMessage, /دوره جامع/);
});

test('لغو خودکار سبد خرید اعلان اسپم تولید نمی‌کند', async () => {
  const order = {
    id: 102,
    documentId: 'order-doc-102',
    user: { id: 5 },
    paymentMethod: 'online',
    orderStatus: 'canceled',
    paymentStatus: 'pending_payment',
    rejectionReason: 'جایگزین‌شده با سفارش جدید',
    items: [{ title: 'دوره دوم' }],
  };

  const { notifications, service } = createMockStrapi({ orders: [order] });
  await service.syncOrderNotification('order-doc-102');
  assert.equal(notifications.length, 0);
});

test('پاسخ استاد اعلان می‌سازد اما ارسال پیام توسط خود کاربر اعلان نمی‌سازد', async () => {
  const msg = {
    id: 50,
    documentId: 'msg-doc-50',
    user: { id: 9 },
    subject: 'سوال درباره درس اول',
    messageType: 'instructor',
    status: 'answered',
    replies: [
      {
        body: 'پاسخ استاد',
        sender: 'instructor',
        isAdmin: true,
        createdAt: '2026-10-30T10:00:00.000Z',
      },
    ],
  };

  const { notifications, service } = createMockStrapi({ messages: [msg] });

  await service.syncMessageNotification('msg-doc-50', 'api::message.message');
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].type, 'mentor_reply');
  assert.equal(notifications[0].isRead, false);

  // کاربر پاسخ جدیدی ارسال می‌کند -> نباید اعلان جدیدی برای خودش ساخته شود
  msg.replies.push({
    body: 'ممنون استاد',
    sender: 'user',
    isAdmin: false,
    createdAt: '2026-10-30T10:05:00.000Z',
  });
  msg.status = 'open';

  await service.syncMessageNotification('msg-doc-50', 'api::message.message');
  assert.equal(notifications.length, 1);
});

test('پاسخ پشتیبانی در contact-message اعلان support_reply می‌سازد', async () => {
  const contactMsg = {
    id: 60,
    documentId: 'contact-doc-60',
    contactInfo: '09120000000',
    subject: 'پیگیری سفارش',
    status: 'closed',
    replies: [
      {
        body: 'بررسی شد',
        isAdmin: true,
        createdAt: '2026-10-30T11:00:00.000Z',
      },
    ],
  };

  const { notifications, service } = createMockStrapi({
    contactMessages: [contactMsg],
    users: [{ id: 12, phoneNumber: '09120000000' }],
  });

  await service.syncMessageNotification('contact-doc-60', 'api::contact-message.contact-message');
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].type, 'support_reply');
  assert.equal(notifications[0].users_permissions_user, 12);
});

test('upsertExternalNotification کاربر را با documentId پیدا می‌کند، ضدتکرار است و با تغییر وضعیت اعلان قبلی را خوانده می‌کند', async () => {
  const { notifications, service } = createMockStrapi({
    users: [{ id: 21, documentId: 'user-doc-21' }],
  });

  const first = await service.upsertExternalNotification({
    externalUserId: 'user-doc-21',
    type: 'confirmed',
    title: 'سفارش شما ثبت شد',
    message: 'سفارش در حال آماده‌سازی است.',
    link: '/profile/orders/cart:abc',
    rawId: 'cart:abc',
    eventKey: 'cart:abc_confirmed',
  });
  assert.equal(first.status, 'ok');
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].users_permissions_user, 21);

  // تکرار همان رویداد با همان پیام نباید رکورد جدید بسازد
  await service.upsertExternalNotification({
    externalUserId: 'user-doc-21',
    type: 'confirmed',
    title: 'سفارش شما ثبت شد',
    message: 'سفارش در حال آماده‌سازی است.',
    link: '/profile/orders/cart:abc',
    rawId: 'cart:abc',
    eventKey: 'cart:abc_confirmed',
  });
  assert.equal(notifications.length, 1);

  // ارسال مرسوله -> اعلان قبلی با همان rawId خودکار خوانده می‌شود
  await service.upsertExternalNotification({
    externalUserId: 'user-doc-21',
    type: 'shipped',
    title: 'سفارش ارسال شد',
    message: 'کد رهگیری: 123456',
    link: '/profile/orders/cart:abc',
    rawId: 'cart:abc',
    eventKey: 'cart:abc:shipped:123456',
  });
  assert.equal(notifications.length, 2);
  assert.equal(notifications[0].isRead, true);
  assert.equal(notifications[1].type, 'shipped');
  assert.equal(notifications[1].isRead, false);

  // تحویل مرسوله -> اعلان ارسال خوانده می‌شود
  await service.upsertExternalNotification({
    externalUserId: 'user-doc-21',
    type: 'delivered',
    title: 'سفارش تحویل داده شد',
    message: 'مرسوله تحویل داده شد.',
    link: '/profile/orders/cart:abc',
    rawId: 'cart:abc',
    eventKey: 'cart:abc:delivered',
  });
  assert.equal(notifications.length, 3);
  assert.equal(notifications[1].isRead, true);
  assert.equal(notifications[2].type, 'delivered');
});

test('upsertExternalNotification تایپ نامعتبر، فیلد خالی و لینک غیرایمن را رد می‌کند', async () => {
  const { service } = createMockStrapi({
    users: [{ id: 22, documentId: 'user-doc-22' }],
  });

  const badType = await service.upsertExternalNotification({
    externalUserId: 'user-doc-22',
    type: 'unknown_type',
    title: 'عنوان',
    message: 'متن',
    eventKey: 'k1',
  });
  assert.equal(badType.status, 'invalid');

  const missingKey = await service.upsertExternalNotification({
    externalUserId: 'user-doc-22',
    type: 'shipped',
    title: 'عنوان',
    message: 'متن',
    eventKey: '',
  });
  assert.equal(missingKey.status, 'invalid');

  const unsafeLink = await service.upsertExternalNotification({
    externalUserId: 'user-doc-22',
    type: 'shipped',
    title: 'عنوان',
    message: 'متن',
    link: 'https://evil.com/phish',
    eventKey: 'k2',
  });
  assert.equal(unsafeLink.status, 'invalid');

  const protoRelativeLink = await service.upsertExternalNotification({
    externalUserId: 'user-doc-22',
    type: 'shipped',
    title: 'عنوان',
    message: 'متن',
    link: '//evil.com',
    eventKey: 'k3',
  });
  assert.equal(protoRelativeLink.status, 'invalid');
});

test('notifyByeMoneyCartCommitted برای سبد دیجیتال، فیزیکی و ترکیبی لینک و متن درست می‌سازد', async () => {
  const { notifications, service } = createMockStrapi({
    users: [{ id: 30, documentId: 'buyer-30' }],
  });

  await service.notifyByeMoneyCartCommitted({
    cartId: '11111111-1111-1111-1111-111111111111',
    buyerExternalUserId: 'buyer-30',
    items: [{ type: 'course', title: 'دوره اول' }],
  });
  assert.equal(notifications[0].link, '/profile/purchases');
  assert.match(notifications[0].notifMessage, /دوره اول/);

  await service.notifyByeMoneyCartCommitted({
    cartId: '22222222-2222-2222-2222-222222222222',
    buyerExternalUserId: 'buyer-30',
    items: [{ type: 'product', title: 'کتاب طرح الهی' }],
  });
  assert.equal(notifications[1].link, '/profile/orders/cart:22222222-2222-2222-2222-222222222222');
  assert.match(notifications[1].notifMessage, /آماده‌سازی برای ارسال/);

  await service.notifyByeMoneyCartCommitted({
    cartId: '33333333-3333-3333-3333-333333333333',
    buyerExternalUserId: 'buyer-30',
    items: [
      { type: 'course', title: 'دوره دوم' },
      { type: 'product', title: 'بسته آموزشی' },
    ],
  });
  assert.equal(notifications[2].link, '/profile/orders/cart:33333333-3333-3333-3333-333333333333');
  assert.match(notifications[2].notifMessage, /دسترسی دوره‌های سفارش شما فعال شد/);
});

test('upsertExternalNotification برای شارژ کیف نور (هدیه و بازگشت) فقط یک‌بار پیامک می‌فرستد و خطای پیامک اعلان را خراب نمی‌کند', async () => {
  const smsService = require('../src/services/smsService');
  const origSendNoor = smsService.sendNoorWalletCreditedSms;
  const calls = [];
  let shouldThrow = false;
  smsService.sendNoorWalletCreditedSms = async (receptor, opts) => {
    calls.push({ receptor, opts });
    if (shouldThrow) throw new Error('SMS gateway down');
    return { success: true, mocked: true };
  };

  try {
    const { service } = createMockStrapi({
      users: [{ id: 45, documentId: 'user-doc-45', phoneNumber: '09123456789' }],
    });

    // ۱. ارسال پیامک برای نور هدیه
    const r1 = await service.upsertExternalNotification({
      externalUserId: 'user-doc-45',
      type: 'confirmed',
      title: 'کیف نور شما شارژ شد',
      message: 'مقدار 100 نور هدیه به کیف نور شما اضافه شد.',
      link: '/profile/wallet',
      rawId: 'gift:batch-1',
      eventKey: 'gift:batch-1:granted:45',
      sms: { kind: 'gift', amountNoor: 100 },
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(r1.status, 'ok');
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], {
      receptor: '09123456789',
      opts: { kind: 'gift', amountNoor: 100 },
    });

    // ۲. تکرار همان eventKey نباید دوباره پیامک بفرستد
    const r1Dup = await service.upsertExternalNotification({
      externalUserId: 'user-doc-45',
      type: 'confirmed',
      title: 'کیف نور شما شارژ شد',
      message: 'مقدار 100 نور هدیه به کیف نور شما اضافه شد.',
      link: '/profile/wallet',
      rawId: 'gift:batch-1',
      eventKey: 'gift:batch-1:granted:45',
      sms: { kind: 'gift', amountNoor: 100 },
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(r1Dup.status, 'ok');
    assert.equal(calls.length, 1);

    // ۳. ارسال پیامک برای بازگشت نور حتی اگر ارسال پیامک خطا بدهد
    shouldThrow = true;
    const r2 = await service.upsertExternalNotification({
      externalUserId: 'user-doc-45',
      type: 'refunded',
      title: 'بازگشت وجه سفارش',
      message: 'بازگشت وجه انجام شد.',
      link: '/profile/orders/cart:1',
      rawId: 'cart:1',
      eventKey: 'cart:1:refunded:op-1',
      sms: { kind: 'refund', amountNoor: 250 },
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(r2.status, 'ok');
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], {
      receptor: '09123456789',
      opts: { kind: 'refund', amountNoor: 250 },
    });
  } finally {
    smsService.sendNoorWalletCreditedSms = origSendNoor;
  }
});

test('upsertExternalNotification برای یک userId+eventKey حتی با تغییر متن پیام دوباره پیامک نمی‌فرستد و در فراخوانی همزمان ضدتکرار است', async () => {
  const smsService = require('../src/services/smsService');
  const origSendNoor = smsService.sendNoorWalletCreditedSms;
  const calls = [];
  smsService.sendNoorWalletCreditedSms = async (receptor, opts) => {
    await new Promise((resolve) => setTimeout(resolve, 15));
    calls.push({ receptor, opts });
    return { success: true, mocked: true };
  };

  try {
    const { notifications, service } = createMockStrapi({
      users: [{ id: 55, documentId: 'user-doc-55', phoneNumber: '09125556677' }],
    });

    // ۱. دو درخواست همزمان با userId و eventKey یکسان فقط یک پیامک بفرستند
    const [c1, c2] = await Promise.all([
      service.upsertExternalNotification({
        externalUserId: 'user-doc-55',
        type: 'confirmed',
        title: 'کیف نور شما شارژ شد',
        message: 'مقدار 100 نور هدیه اضافه شد.',
        link: '/profile/wallet',
        rawId: 'gift:concurrent-1',
        eventKey: 'gift:concurrent-1:granted:55',
        sms: { kind: 'gift', amountNoor: 100 },
      }),
      service.upsertExternalNotification({
        externalUserId: 'user-doc-55',
        type: 'confirmed',
        title: 'کیف نور شما شارژ شد',
        message: 'مقدار 100 نور هدیه اضافه شد.',
        link: '/profile/wallet',
        rawId: 'gift:concurrent-1',
        eventKey: 'gift:concurrent-1:granted:55',
        sms: { kind: 'gift', amountNoor: 100 },
      }),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 35));
    assert.equal(c1.status, 'ok');
    assert.equal(c2.status, 'ok');
    assert.equal(calls.length, 1);

    // ۲. درخواست بعدی با همان userId و eventKey ولی متن متفاوت باز هم نباید پیامک دوم بفرستد
    const diffMsgRes = await service.upsertExternalNotification({
      externalUserId: 'user-doc-55',
      type: 'confirmed',
      title: 'کیف نور شما شارژ شد',
      message: 'متن به‌روزرسانی شده برای همان رویداد.',
      link: '/profile/wallet',
      rawId: 'gift:concurrent-1',
      eventKey: 'gift:concurrent-1:granted:55',
      sms: { kind: 'gift', amountNoor: 100 },
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(diffMsgRes.status, 'ok');
    assert.equal(notifications.length >= 1, true);
    assert.equal(calls.length, 1);
  } finally {
    smsService.sendNoorWalletCreditedSms = origSendNoor;
  }
});

test('upsertExternalNotification کلید قفل همزمان را در صورت بروز خطا در finally آزاد می‌کند', async () => {
  const smsService = require('../src/services/smsService');
  const origSendNoor = smsService.sendNoorWalletCreditedSms;
  const calls = [];
  smsService.sendNoorWalletCreditedSms = async (receptor, opts) => {
    calls.push({ receptor, opts });
    return { success: true, mocked: true };
  };

  const { strapi, service } = createMockStrapi({
    users: [{ id: 56, documentId: 'user-doc-56', phoneNumber: '09125558899' }],
  });

  const origQuery = strapi.db.query;
  let shouldFailNotifCreate = true;
  strapi.db.query = (uid) => {
    const q = origQuery(uid);
    if (uid === 'api::notification.notification') {
      return {
        ...q,
        create: async (args) => {
          if (shouldFailNotifCreate) {
            throw new Error('Simulated DB error');
          }
          return q.create(args);
        },
      };
    }
    return q;
  };

  try {
    await assert.rejects(
      () =>
        service.upsertExternalNotification({
          externalUserId: 'user-doc-56',
          type: 'confirmed',
          title: 'شارژ کیف نور',
          message: 'متن پیام',
          eventKey: 'gift:retry-after-error:56',
          sms: { kind: 'gift', amountNoor: 50 },
        }),
      /Simulated DB error/
    );
    assert.equal(calls.length, 0);

    shouldFailNotifCreate = false;
    const retryRes = await service.upsertExternalNotification({
      externalUserId: 'user-doc-56',
      type: 'confirmed',
      title: 'شارژ کیف نور',
      message: 'متن پیام',
      eventKey: 'gift:retry-after-error:56',
      sms: { kind: 'gift', amountNoor: 50 },
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(retryRes.status, 'ok');
    assert.equal(calls.length, 1);
  } finally {
    smsService.sendNoorWalletCreditedSms = origSendNoor;
  }
});

