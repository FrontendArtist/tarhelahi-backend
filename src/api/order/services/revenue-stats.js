'use strict';

const { toCode } = require('../../../services/financialEnums');

const PERSIAN_MONTHS = [
  'فروردین', 'اردیبهشت', 'خرداد',
  'تیر', 'مرداد', 'شهریور',
  'مهر', 'آبان', 'آذر',
  'دی', 'بهمن', 'اسفند',
];

const PERSIAN_WEEKDAYS = [
  'یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنج‌شنبه', 'جمعه', 'شنبه',
];

function getPersianDateDetails(dateInput) {
  if (!dateInput) {
    return {
      dateStr: '-',
      timeStr: '-',
      fullStr: '-',
      ymKey: '-',
      year: null,
      month: null,
      day: null,
      monthName: '-',
      weekdayName: '-',
      gregorianStr: '-',
      timestamp: 0,
    };
  }

  const d = new Date(dateInput);
  if (isNaN(d.getTime())) {
    return {
      dateStr: '-',
      timeStr: '-',
      fullStr: '-',
      ymKey: '-',
      year: null,
      month: null,
      day: null,
      monthName: '-',
      weekdayName: '-',
      gregorianStr: '-',
      timestamp: 0,
    };
  }

  const gregorianStr = d.toISOString().split('T')[0];
  const weekdayName = PERSIAN_WEEKDAYS[d.getDay()] || '-';

  try {
    const formatter = new Intl.DateTimeFormat('fa-IR-u-ca-persian-nu-latn', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      timeZone: 'Asia/Tehran',
    });

    const parts = formatter.formatToParts(d);
    const getPart = (type) => parts.find((p) => p.type === type)?.value || '';

    const y = parseInt(getPart('year'), 10) || 0;
    const m = parseInt(getPart('month'), 10) || 0;
    const day = parseInt(getPart('day'), 10) || 0;
    const h = getPart('hour') || '00';
    const min = getPart('minute') || '00';
    const sec = getPart('second') || '00';

    const mmStr = String(m).padStart(2, '0');
    const ddStr = String(day).padStart(2, '0');
    const dateStr = `${y}/${mmStr}/${ddStr}`;
    const timeStr = `${h}:${min}:${sec}`;
    const fullStr = `${dateStr} ${timeStr}`;
    const ymKey = `${y}/${mmStr}`;
    const monthName = m >= 1 && m <= 12 ? PERSIAN_MONTHS[m - 1] : `ماه ${m}`;

    return {
      dateStr,
      timeStr,
      fullStr,
      ymKey,
      year: y,
      month: m,
      day,
      monthName,
      weekdayName,
      gregorianStr,
      timestamp: d.getTime(),
    };
  } catch {
    return {
      dateStr: gregorianStr,
      timeStr: d.toTimeString().split(' ')[0],
      fullStr: d.toISOString(),
      ymKey: gregorianStr.substring(0, 7),
      year: d.getFullYear(),
      month: d.getMonth() + 1,
      day: d.getDate(),
      monthName: `ماه ${d.getMonth() + 1}`,
      weekdayName,
      gregorianStr,
      timestamp: d.getTime(),
    };
  }
}

function isOrderPaid(order) {
  const pStatus = String(toCode('api::order.order', 'paymentStatus', order.paymentStatus) || '').trim().toLowerCase();
  const oStatus = String(toCode('api::order.order', 'orderStatus', order.orderStatus) || '').trim().toLowerCase();
  return pStatus === 'paid' || oStatus === 'paid';
}

function summarizeOrderItems(items = []) {
  if (!Array.isArray(items) || items.length === 0) {
    return {
      hasCourse: false,
      hasProduct: false,
      coursesCount: 0,
      productsCount: 0,
    };
  }

  let hasCourse = false;
  let hasProduct = false;
  let coursesCount = 0;
  let productsCount = 0;

  for (const item of items) {
    const isCourse =
      item.__component === 'order.course-order-item' ||
      Boolean(item.courseId || item.chapterId || (!item.quantity && !item.productId));
    const qty = Number(item.quantity) || 1;

    if (isCourse) {
      hasCourse = true;
      coursesCount += qty;
    } else {
      hasProduct = true;
      productsCount += qty;
    }
  }

  return {
    hasCourse,
    hasProduct,
    coursesCount,
    productsCount,
  };
}

function calculateMetricsForSubset(
  orderList,
  nowDetails,
  todayStart,
  yesterdayStart,
  yesterdayEnd,
  sevenDaysAgo,
  thirtyDaysAgo,
  unitName
) {
  let totalRevenue = 0;
  let totalPaidOrders = 0;
  let totalPendingOrders = 0;
  let totalFailedOrders = 0;
  let totalFreeOrders = 0;
  const totalAllOrders = orderList.length;

  let todayRevenue = 0;
  let todayPaidOrders = 0;

  let yesterdayRevenue = 0;
  let yesterdayPaidOrders = 0;

  let weeklyRevenue = 0;
  let weeklyPaidOrders = 0;

  let monthlyRevenue = 0;
  let monthlyPaidOrders = 0;

  let currentPersianMonthRevenue = 0;
  let currentPersianMonthOrders = 0;

  let totalCourseRevenue = 0;
  let totalProductRevenue = 0;
  let totalCourseItemsSold = 0;
  let totalProductItemsSold = 0;

  const dailyMap = {};
  const monthlyMap = {};

  orderList.forEach((order) => {
    const paid = isOrderPaid(order);
    const normalizedMethod = String(toCode('api::order.order', 'paymentMethod', order.paymentMethod) || '').trim().toLowerCase();
    const isFree = Boolean(order.isFree || normalizedMethod === 'free');
    const orderDate = new Date(order.createdAt || order.updatedAt || Date.now());
    const dateDetails = getPersianDateDetails(orderDate);
    const orderTime = dateDetails.timestamp;
    const price = isFree ? 0 : (Number(order.totalPrice) || 0);
    const itemsSummary = summarizeOrderItems(order.items || []);

    if (paid) {
      totalRevenue += price;
      totalPaidOrders++;
      if (isFree) totalFreeOrders++;

      if (dateDetails.dateStr === nowDetails.dateStr || orderTime >= todayStart) {
        todayRevenue += price;
        todayPaidOrders++;
      }

      if (orderTime >= yesterdayStart && orderTime <= yesterdayEnd) {
        yesterdayRevenue += price;
        yesterdayPaidOrders++;
      }

      if (orderTime >= sevenDaysAgo) {
        weeklyRevenue += price;
        weeklyPaidOrders++;
      }

      if (orderTime >= thirtyDaysAgo) {
        monthlyRevenue += price;
        monthlyPaidOrders++;
      }

      if (dateDetails.ymKey === nowDetails.ymKey) {
        currentPersianMonthRevenue += price;
        currentPersianMonthOrders++;
      }

      if (itemsSummary.hasCourse) {
        totalCourseItemsSold += itemsSummary.coursesCount;
        if (!itemsSummary.hasProduct) {
          totalCourseRevenue += price;
        }
      }
      if (itemsSummary.hasProduct) {
        totalProductItemsSold += itemsSummary.productsCount;
        if (!itemsSummary.hasCourse) {
          totalProductRevenue += price;
        }
      }

      if (!dailyMap[dateDetails.dateStr]) {
        dailyMap[dateDetails.dateStr] = {
          persianDate: dateDetails.dateStr,
          gregorianDate: dateDetails.gregorianStr,
          weekday: dateDetails.weekdayName,
          orderCount: 0,
          totalRevenue: 0,
          timestamp: dateDetails.timestamp,
        };
      }
      dailyMap[dateDetails.dateStr].orderCount += 1;
      dailyMap[dateDetails.dateStr].totalRevenue += price;

      if (!monthlyMap[dateDetails.ymKey]) {
        monthlyMap[dateDetails.ymKey] = {
          persianYearMonth: dateDetails.ymKey,
          monthName: `${dateDetails.monthName} ${dateDetails.year}`,
          orderCount: 0,
          totalRevenue: 0,
          year: dateDetails.year,
          month: dateDetails.month,
        };
      }
      monthlyMap[dateDetails.ymKey].orderCount += 1;
      monthlyMap[dateDetails.ymKey].totalRevenue += price;
    } else {
      const pStatus = String(toCode('api::order.order', 'paymentStatus', order.paymentStatus) || '').trim().toLowerCase();
      if (pStatus === 'failed') {
        totalFailedOrders++;
      } else {
        totalPendingOrders++;
      }
    }
  });

  const dailyBreakdown = Object.values(dailyMap).sort((a, b) => b.timestamp - a.timestamp);
  const monthlyBreakdown = Object.values(monthlyMap).sort((a, b) => {
    if (a.year !== b.year) return b.year - a.year;
    return b.month - a.month;
  });

  const averageOrderValue = totalPaidOrders > 0 ? Math.round(totalRevenue / totalPaidOrders) : 0;

  return {
    unit: unitName,
    metrics: {
      totalRevenue,
      todayRevenue,
      yesterdayRevenue,
      weeklyRevenue,
      monthlyRevenue,
      currentPersianMonthRevenue,
      averageOrderValue,
      totalAllOrders,
      totalPaidOrders,
      totalPendingOrders,
      totalFailedOrders,
      totalFreeOrders,
      todayPaidOrders,
      yesterdayPaidOrders,
      weeklyPaidOrders,
      monthlyPaidOrders,
      currentPersianMonthOrders,
      totalCourseRevenue,
      totalProductRevenue,
      totalCourseItemsSold,
      totalProductItemsSold,
    },
    dailyBreakdown,
    monthlyBreakdown,
  };
}

/**
 * Calculate comprehensive financial and revenue metrics separated cleanly by currency (Noor vs Legacy Toman)
 */
function calculateRevenueMetrics(orders = []) {
  const now = new Date();
  const nowDetails = getPersianDateDetails(now);

  const oneDayMs = 24 * 60 * 60 * 1000;
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterdayStart = todayStart - oneDayMs;
  const yesterdayEnd = todayStart - 1;
  const sevenDaysAgo = now.getTime() - 7 * oneDayMs;
  const thirtyDaysAgo = now.getTime() - 30 * oneDayMs;

  const noorOrders = orders.filter((o) => toCode('api::order.order', 'currency', o.currency) === 'noor');
  const legacyOrders = orders.filter((o) => !o.currency || toCode('api::order.order', 'currency', o.currency) === 'toman');

  const noorStats = calculateMetricsForSubset(
    noorOrders, nowDetails, todayStart, yesterdayStart, yesterdayEnd, sevenDaysAgo, thirtyDaysAgo, 'نور'
  );
  const legacyStats = calculateMetricsForSubset(
    legacyOrders, nowDetails, todayStart, yesterdayStart, yesterdayEnd, sevenDaysAgo, thirtyDaysAgo, 'تومان'
  );

  return {
    generatedAtPersian: nowDetails.fullStr,
    generatedAtISO: now.toISOString(),
    totalAllOrders: orders.length,
    noor: noorStats,
    legacy: legacyStats,
    metrics: noorStats.metrics,
    dailyBreakdown: noorStats.dailyBreakdown,
    monthlyBreakdown: noorStats.monthlyBreakdown,
  };
}

module.exports = {
  getPersianDateDetails,
  calculateRevenueMetrics,
};
