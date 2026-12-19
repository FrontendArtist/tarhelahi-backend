import type { Schema, Struct } from '@strapi/strapi';

export interface AdminApiToken extends Struct.CollectionTypeSchema {
  collectionName: 'strapi_api_tokens';
  info: {
    description: '';
    displayName: 'Api Token';
    name: 'Api Token';
    pluralName: 'api-tokens';
    singularName: 'api-token';
  };
  options: {
    draftAndPublish: false;
  };
  pluginOptions: {
    'content-manager': {
      visible: false;
    };
    'content-type-builder': {
      visible: false;
    };
  };
  attributes: {
    accessKey: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 1;
      }>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    description: Schema.Attribute.String &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 1;
      }> &
      Schema.Attribute.DefaultTo<''>;
    encryptedKey: Schema.Attribute.Text &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 1;
      }>;
    expiresAt: Schema.Attribute.DateTime;
    lastUsedAt: Schema.Attribute.DateTime;
    lifespan: Schema.Attribute.BigInteger;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<'oneToMany', 'admin::api-token'> &
      Schema.Attribute.Private;
    name: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.Unique &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 1;
      }>;
    permissions: Schema.Attribute.Relation<
      'oneToMany',
      'admin::api-token-permission'
    >;
    publishedAt: Schema.Attribute.DateTime;
    type: Schema.Attribute.Enumeration<['read-only', 'full-access', 'custom']> &
      Schema.Attribute.Required &
      Schema.Attribute.DefaultTo<'read-only'>;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface AdminApiTokenPermission extends Struct.CollectionTypeSchema {
  collectionName: 'strapi_api_token_permissions';
  info: {
    description: '';
    displayName: 'API Token Permission';
    name: 'API Token Permission';
    pluralName: 'api-token-permissions';
    singularName: 'api-token-permission';
  };
  options: {
    draftAndPublish: false;
  };
  pluginOptions: {
    'content-manager': {
      visible: false;
    };
    'content-type-builder': {
      visible: false;
    };
  };
  attributes: {
    action: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 1;
      }>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'admin::api-token-permission'
    > &
      Schema.Attribute.Private;
    publishedAt: Schema.Attribute.DateTime;
    token: Schema.Attribute.Relation<'manyToOne', 'admin::api-token'>;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface AdminPermission extends Struct.CollectionTypeSchema {
  collectionName: 'admin_permissions';
  info: {
    description: '';
    displayName: 'Permission';
    name: 'Permission';
    pluralName: 'permissions';
    singularName: 'permission';
  };
  options: {
    draftAndPublish: false;
  };
  pluginOptions: {
    'content-manager': {
      visible: false;
    };
    'content-type-builder': {
      visible: false;
    };
  };
  attributes: {
    action: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 1;
      }>;
    actionParameters: Schema.Attribute.JSON & Schema.Attribute.DefaultTo<{}>;
    conditions: Schema.Attribute.JSON & Schema.Attribute.DefaultTo<[]>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<'oneToMany', 'admin::permission'> &
      Schema.Attribute.Private;
    properties: Schema.Attribute.JSON & Schema.Attribute.DefaultTo<{}>;
    publishedAt: Schema.Attribute.DateTime;
    role: Schema.Attribute.Relation<'manyToOne', 'admin::role'>;
    subject: Schema.Attribute.String &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 1;
      }>;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface AdminRole extends Struct.CollectionTypeSchema {
  collectionName: 'admin_roles';
  info: {
    description: '';
    displayName: 'Role';
    name: 'Role';
    pluralName: 'roles';
    singularName: 'role';
  };
  options: {
    draftAndPublish: false;
  };
  pluginOptions: {
    'content-manager': {
      visible: false;
    };
    'content-type-builder': {
      visible: false;
    };
  };
  attributes: {
    code: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.Unique &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 1;
      }>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    description: Schema.Attribute.String;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<'oneToMany', 'admin::role'> &
      Schema.Attribute.Private;
    name: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.Unique &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 1;
      }>;
    permissions: Schema.Attribute.Relation<'oneToMany', 'admin::permission'>;
    publishedAt: Schema.Attribute.DateTime;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    users: Schema.Attribute.Relation<'manyToMany', 'admin::user'>;
  };
}

export interface AdminSession extends Struct.CollectionTypeSchema {
  collectionName: 'strapi_sessions';
  info: {
    description: 'Session Manager storage';
    displayName: 'Session';
    name: 'Session';
    pluralName: 'sessions';
    singularName: 'session';
  };
  options: {
    draftAndPublish: false;
  };
  pluginOptions: {
    'content-manager': {
      visible: false;
    };
    'content-type-builder': {
      visible: false;
    };
    i18n: {
      localized: false;
    };
  };
  attributes: {
    absoluteExpiresAt: Schema.Attribute.DateTime & Schema.Attribute.Private;
    childId: Schema.Attribute.String & Schema.Attribute.Private;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    deviceId: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.Private;
    expiresAt: Schema.Attribute.DateTime &
      Schema.Attribute.Required &
      Schema.Attribute.Private;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<'oneToMany', 'admin::session'> &
      Schema.Attribute.Private;
    origin: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.Private;
    publishedAt: Schema.Attribute.DateTime;
    sessionId: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.Private &
      Schema.Attribute.Unique;
    status: Schema.Attribute.String & Schema.Attribute.Private;
    type: Schema.Attribute.String & Schema.Attribute.Private;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    userId: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.Private;
  };
}

export interface AdminTransferToken extends Struct.CollectionTypeSchema {
  collectionName: 'strapi_transfer_tokens';
  info: {
    description: '';
    displayName: 'Transfer Token';
    name: 'Transfer Token';
    pluralName: 'transfer-tokens';
    singularName: 'transfer-token';
  };
  options: {
    draftAndPublish: false;
  };
  pluginOptions: {
    'content-manager': {
      visible: false;
    };
    'content-type-builder': {
      visible: false;
    };
  };
  attributes: {
    accessKey: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 1;
      }>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    description: Schema.Attribute.String &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 1;
      }> &
      Schema.Attribute.DefaultTo<''>;
    expiresAt: Schema.Attribute.DateTime;
    lastUsedAt: Schema.Attribute.DateTime;
    lifespan: Schema.Attribute.BigInteger;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'admin::transfer-token'
    > &
      Schema.Attribute.Private;
    name: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.Unique &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 1;
      }>;
    permissions: Schema.Attribute.Relation<
      'oneToMany',
      'admin::transfer-token-permission'
    >;
    publishedAt: Schema.Attribute.DateTime;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface AdminTransferTokenPermission
  extends Struct.CollectionTypeSchema {
  collectionName: 'strapi_transfer_token_permissions';
  info: {
    description: '';
    displayName: 'Transfer Token Permission';
    name: 'Transfer Token Permission';
    pluralName: 'transfer-token-permissions';
    singularName: 'transfer-token-permission';
  };
  options: {
    draftAndPublish: false;
  };
  pluginOptions: {
    'content-manager': {
      visible: false;
    };
    'content-type-builder': {
      visible: false;
    };
  };
  attributes: {
    action: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 1;
      }>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'admin::transfer-token-permission'
    > &
      Schema.Attribute.Private;
    publishedAt: Schema.Attribute.DateTime;
    token: Schema.Attribute.Relation<'manyToOne', 'admin::transfer-token'>;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface AdminUser extends Struct.CollectionTypeSchema {
  collectionName: 'admin_users';
  info: {
    description: '';
    displayName: 'User';
    name: 'User';
    pluralName: 'users';
    singularName: 'user';
  };
  options: {
    draftAndPublish: false;
  };
  pluginOptions: {
    'content-manager': {
      visible: false;
    };
    'content-type-builder': {
      visible: false;
    };
  };
  attributes: {
    blocked: Schema.Attribute.Boolean &
      Schema.Attribute.Private &
      Schema.Attribute.DefaultTo<false>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    email: Schema.Attribute.Email &
      Schema.Attribute.Required &
      Schema.Attribute.Private &
      Schema.Attribute.Unique &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 6;
      }>;
    firstname: Schema.Attribute.String &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 1;
      }>;
    isActive: Schema.Attribute.Boolean &
      Schema.Attribute.Private &
      Schema.Attribute.DefaultTo<false>;
    lastname: Schema.Attribute.String &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 1;
      }>;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<'oneToMany', 'admin::user'> &
      Schema.Attribute.Private;
    password: Schema.Attribute.Password &
      Schema.Attribute.Private &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 6;
      }>;
    preferedLanguage: Schema.Attribute.String;
    publishedAt: Schema.Attribute.DateTime;
    registrationToken: Schema.Attribute.String & Schema.Attribute.Private;
    resetPasswordToken: Schema.Attribute.String & Schema.Attribute.Private;
    roles: Schema.Attribute.Relation<'manyToMany', 'admin::role'> &
      Schema.Attribute.Private;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    username: Schema.Attribute.String;
  };
}

export interface ApiAddressAddress extends Struct.CollectionTypeSchema {
  collectionName: 'addresses';
  info: {
    displayName: 'Address';
    pluralName: 'addresses';
    singularName: 'address';
  };
  options: {
    draftAndPublish: true;
  };
  attributes: {
    city: Schema.Attribute.String & Schema.Attribute.Required;
    cityLink: Schema.Attribute.Relation<'manyToOne', 'api::city.city'>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    fullAddress: Schema.Attribute.Text & Schema.Attribute.Required;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::address.address'
    > &
      Schema.Attribute.Private;
    postalCode: Schema.Attribute.String;
    province: Schema.Attribute.String & Schema.Attribute.Required;
    publishedAt: Schema.Attribute.DateTime;
    recipientName: Schema.Attribute.String & Schema.Attribute.Required;
    recipientPhone: Schema.Attribute.String & Schema.Attribute.Required;
    title: Schema.Attribute.String &
      Schema.Attribute.DefaultTo<'\u0622\u062F\u0631\u0633 \u062E\u0627\u0646\u0647'>;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    user: Schema.Attribute.Relation<
      'oneToOne',
      'plugin::users-permissions.user'
    >;
  };
}

export interface ApiArticleArticle extends Struct.CollectionTypeSchema {
  collectionName: 'articles';
  info: {
    displayName: 'Article';
    pluralName: 'articles';
    singularName: 'article';
  };
  options: {
    draftAndPublish: true;
  };
  attributes: {
    articles_categories: Schema.Attribute.Relation<
      'manyToMany',
      'api::articles-category.articles-category'
    >;
    comments: Schema.Attribute.Relation<'oneToMany', 'api::comment.comment'>;
    content: Schema.Attribute.RichText;
    cover: Schema.Attribute.Media<'images' | 'files' | 'videos' | 'audios'>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    enable_cta: Schema.Attribute.Boolean & Schema.Attribute.DefaultTo<true>;
    excerpt: Schema.Attribute.Text;
    featured_course: Schema.Attribute.Relation<
      'oneToOne',
      'api::course.course'
    >;
    featured_product: Schema.Attribute.Relation<
      'oneToOne',
      'api::product.product'
    >;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::article.article'
    > &
      Schema.Attribute.Private;
    publishedat: Schema.Attribute.DateTime;
    publishedAt: Schema.Attribute.DateTime;
    slug: Schema.Attribute.UID<'title'> & Schema.Attribute.Required;
    tags: Schema.Attribute.Relation<'manyToMany', 'api::tag.tag'>;
    title: Schema.Attribute.String & Schema.Attribute.Required;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiArticlesCategoryArticlesCategory
  extends Struct.CollectionTypeSchema {
  collectionName: 'articles_categories';
  info: {
    displayName: 'ArticlesCategory';
    pluralName: 'articles-categories';
    singularName: 'articles-category';
  };
  options: {
    draftAndPublish: true;
  };
  attributes: {
    articles: Schema.Attribute.Relation<'manyToMany', 'api::article.article'>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    image: Schema.Attribute.Media<'images' | 'files' | 'videos' | 'audios'>;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::articles-category.articles-category'
    > &
      Schema.Attribute.Private;
    name: Schema.Attribute.String & Schema.Attribute.Required;
    publishedAt: Schema.Attribute.DateTime;
    slug: Schema.Attribute.UID<'name'> & Schema.Attribute.Required;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiBankSettingBankSetting extends Struct.SingleTypeSchema {
  collectionName: 'bank_settings';
  info: {
    description: '\u0627\u0637\u0644\u0627\u0639\u0627\u062A \u06A9\u0627\u0631\u062A \u0628\u0627\u0646\u06A9\u06CC \u0641\u0631\u0648\u0634\u06AF\u0627\u0647 \u0628\u0631\u0627\u06CC \u067E\u0631\u062F\u0627\u062E\u062A \u06A9\u0627\u0631\u062A\u200C\u0628\u0647\u200C\u06A9\u0627\u0631\u062A';
    displayName: 'Bank Setting';
    pluralName: 'bank-settings';
    singularName: 'bank-setting';
  };
  options: {
    draftAndPublish: false;
  };
  attributes: {
    accountHolder: Schema.Attribute.String & Schema.Attribute.Required;
    bankName: Schema.Attribute.String & Schema.Attribute.Required;
    cardNumber: Schema.Attribute.String & Schema.Attribute.Required;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::bank-setting.bank-setting'
    > &
      Schema.Attribute.Private;
    publishedAt: Schema.Attribute.DateTime;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiByemoneyCartByemoneyCart
  extends Struct.CollectionTypeSchema {
  collectionName: 'byemoney_carts';
  info: {
    displayName: 'ByeMoney Cart';
    pluralName: 'byemoney-carts';
    singularName: 'byemoney-cart';
  };
  options: {
    draftAndPublish: false;
  };
  attributes: {
    buyerExternalUserId: Schema.Attribute.String & Schema.Attribute.Required;
    cartId: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.Unique;
    couponCode: Schema.Attribute.String;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    fingerprint: Schema.Attribute.Text;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::byemoney-cart.byemoney-cart'
    > &
      Schema.Attribute.Private;
    orderDocumentId: Schema.Attribute.String;
    publishedAt: Schema.Attribute.DateTime;
    purchaseIds: Schema.Attribute.JSON;
    snapshot: Schema.Attribute.JSON;
    state: Schema.Attribute.Enumeration<
      [
        '\u0631\u0632\u0631\u0648 \u0634\u062F\u0647',
        '\u0646\u0647\u0627\u06CC\u06CC \u0634\u062F\u0647',
        '\u0622\u0632\u0627\u062F \u0634\u062F\u0647',
      ]
    > &
      Schema.Attribute.Required;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiByemoneyPurchaseLogByemoneyPurchaseLog
  extends Struct.CollectionTypeSchema {
  collectionName: 'byemoney_purchase_logs';
  info: {
    description: 'Idempotency and audit log for ByeMoney purchase confirmations';
    displayName: 'ByeMoney Purchase Log';
    pluralName: 'byemoney-purchase-logs';
    singularName: 'byemoney-purchase-log';
  };
  options: {
    draftAndPublish: false;
  };
  attributes: {
    chapterExternalId: Schema.Attribute.String;
    courseId: Schema.Attribute.String & Schema.Attribute.Required;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    itemType: Schema.Attribute.Enumeration<
      [
        '\u062F\u0648\u0631\u0647',
        '\u0641\u0635\u0644 \u062F\u0648\u0631\u0647',
      ]
    > &
      Schema.Attribute.DefaultTo<'\u062F\u0648\u0631\u0647'>;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::byemoney-purchase-log.byemoney-purchase-log'
    > &
      Schema.Attribute.Private;
    parentExternalId: Schema.Attribute.String;
    publishedAt: Schema.Attribute.DateTime;
    purchaseId: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.Unique;
    status: Schema.Attribute.Enumeration<
      ['\u067E\u0631\u062F\u0627\u0632\u0634 \u0634\u062F\u0647']
    > &
      Schema.Attribute.Required &
      Schema.Attribute.DefaultTo<'\u067E\u0631\u062F\u0627\u0632\u0634 \u0634\u062F\u0647'>;
    strapiUserId: Schema.Attribute.String & Schema.Attribute.Required;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiCategoryCategory extends Struct.CollectionTypeSchema {
  collectionName: 'categories';
  info: {
    displayName: 'Category';
    pluralName: 'categories';
    singularName: 'category';
  };
  options: {
    draftAndPublish: true;
  };
  attributes: {
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    image: Schema.Attribute.Media<'images'>;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::category.category'
    > &
      Schema.Attribute.Private;
    name: Schema.Attribute.String & Schema.Attribute.Required;
    parent: Schema.Attribute.Relation<'manyToOne', 'api::category.category'>;
    products: Schema.Attribute.Relation<'manyToMany', 'api::product.product'>;
    publishedAt: Schema.Attribute.DateTime;
    slug: Schema.Attribute.UID & Schema.Attribute.Required;
    subCategories: Schema.Attribute.Relation<
      'oneToMany',
      'api::category.category'
    >;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiCheckoutBatchCheckoutBatch
  extends Struct.CollectionTypeSchema {
  collectionName: 'checkout_batches';
  info: {
    displayName: 'Checkout Batch';
    pluralName: 'checkout-batches';
    singularName: 'checkout-batch';
  };
  options: {
    draftAndPublish: false;
  };
  attributes: {
    batchId: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.Unique;
    buyerExternalUserId: Schema.Attribute.String & Schema.Attribute.Required;
    couponAllocation: Schema.Attribute.JSON;
    couponCode: Schema.Attribute.String;
    couponConsumed: Schema.Attribute.Boolean &
      Schema.Attribute.DefaultTo<false>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    expiresAtUtc: Schema.Attribute.DateTime;
    groups: Schema.Attribute.JSON;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::checkout-batch.checkout-batch'
    > &
      Schema.Attribute.Private;
    publishedAt: Schema.Attribute.DateTime;
    status: Schema.Attribute.String & Schema.Attribute.DefaultTo<'pending'>;
    topUpRequestId: Schema.Attribute.String;
    totalPriceInNoor: Schema.Attribute.Decimal;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiCityCity extends Struct.CollectionTypeSchema {
  collectionName: 'cities';
  info: {
    description: '\u0634\u0647\u0631 \u0628\u0631\u0627\u06CC \u0627\u0646\u062A\u062E\u0627\u0628 \u0645\u0628\u062F\u0623 \u0627\u0631\u0633\u0627\u0644 \u0648 \u0622\u062F\u0631\u0633.';
    displayName: '\u0634\u0647\u0631';
    pluralName: 'cities';
    singularName: 'city';
  };
  options: {
    draftAndPublish: false;
  };
  attributes: {
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    externalId: Schema.Attribute.Integer &
      Schema.Attribute.Required &
      Schema.Attribute.Unique &
      Schema.Attribute.SetMinMax<
        {
          min: 1;
        },
        number
      >;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<'oneToMany', 'api::city.city'> &
      Schema.Attribute.Private;
    name: Schema.Attribute.String & Schema.Attribute.Required;
    province: Schema.Attribute.Relation<'manyToOne', 'api::province.province'>;
    publishedAt: Schema.Attribute.DateTime;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiCommentComment extends Struct.CollectionTypeSchema {
  collectionName: 'comments';
  info: {
    displayName: 'Comment ';
    pluralName: 'comments';
    singularName: 'comment';
  };
  options: {
    draftAndPublish: true;
  };
  attributes: {
    article: Schema.Attribute.Relation<'manyToOne', 'api::article.article'>;
    comment_parent: Schema.Attribute.Relation<
      'manyToOne',
      'api::comment.comment'
    >;
    comment_replies: Schema.Attribute.Relation<
      'oneToMany',
      'api::comment.comment'
    >;
    content: Schema.Attribute.Text & Schema.Attribute.Required;
    course: Schema.Attribute.Relation<'manyToOne', 'api::course.course'>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    isApproved: Schema.Attribute.Boolean &
      Schema.Attribute.Required &
      Schema.Attribute.DefaultTo<false>;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::comment.comment'
    > &
      Schema.Attribute.Private;
    name: Schema.Attribute.String &
      Schema.Attribute.DefaultTo<'\u0633\u0627\u0644\u06A9'>;
    product: Schema.Attribute.Relation<'manyToOne', 'api::product.product'>;
    publishedAt: Schema.Attribute.DateTime;
    rating: Schema.Attribute.Integer &
      Schema.Attribute.SetMinMax<
        {
          max: 5;
          min: 0;
        },
        number
      >;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    user: Schema.Attribute.Relation<
      'manyToOne',
      'plugin::users-permissions.user'
    >;
  };
}

export interface ApiContactMessageContactMessage
  extends Struct.CollectionTypeSchema {
  collectionName: 'contact_messages';
  info: {
    displayName: 'ContactMessage';
    pluralName: 'contact-messages';
    singularName: 'contact-message';
  };
  options: {
    draftAndPublish: true;
  };
  attributes: {
    body: Schema.Attribute.Text &
      Schema.Attribute.Required &
      Schema.Attribute.SetMinMaxLength<{
        maxLength: 2000;
        minLength: 20;
      }>;
    contactInfo: Schema.Attribute.String & Schema.Attribute.Required;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    isRead: Schema.Attribute.Boolean & Schema.Attribute.DefaultTo<false>;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::contact-message.contact-message'
    > &
      Schema.Attribute.Private;
    name: Schema.Attribute.String & Schema.Attribute.Required;
    publishedAt: Schema.Attribute.DateTime;
    replies: Schema.Attribute.JSON & Schema.Attribute.DefaultTo<[]>;
    status: Schema.Attribute.Enumeration<['open', 'closed', 'pending']> &
      Schema.Attribute.DefaultTo<'open'>;
    subject: Schema.Attribute.String;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    user: Schema.Attribute.Relation<
      'manyToOne',
      'plugin::users-permissions.user'
    >;
  };
}

export interface ApiCouponCoupon extends Struct.CollectionTypeSchema {
  collectionName: 'coupons';
  info: {
    description: '\u0645\u062F\u06CC\u0631\u06CC\u062A \u06A9\u062F\u0647\u0627\u06CC \u062A\u062E\u0641\u06CC\u0641 \u062F\u0648\u0631\u0647\u200C\u0647\u0627 \u0648 \u0645\u062D\u0635\u0648\u0644\u0627\u062A';
    displayName: 'Coupons';
    pluralName: 'coupons';
    singularName: 'coupon';
  };
  options: {
    draftAndPublish: false;
  };
  attributes: {
    appliesToAllCourses: Schema.Attribute.Boolean &
      Schema.Attribute.DefaultTo<false>;
    appliesToAllProducts: Schema.Attribute.Boolean &
      Schema.Attribute.DefaultTo<false>;
    code: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.Unique;
    courses: Schema.Attribute.Relation<'manyToMany', 'api::course.course'>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    discountType: Schema.Attribute.Enumeration<
      [
        '\u062F\u0631\u0635\u062F\u06CC',
        '\u0645\u0628\u0644\u063A \u062B\u0627\u0628\u062A',
      ]
    > &
      Schema.Attribute.Required &
      Schema.Attribute.DefaultTo<'\u062F\u0631\u0635\u062F\u06CC'>;
    discountValue: Schema.Attribute.Decimal & Schema.Attribute.Required;
    expiresAt: Schema.Attribute.DateTime;
    isActive: Schema.Attribute.Boolean & Schema.Attribute.DefaultTo<true>;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::coupon.coupon'
    > &
      Schema.Attribute.Private;
    maxDiscountAmount: Schema.Attribute.Decimal;
    maxUsage: Schema.Attribute.Integer;
    minOrderAmount: Schema.Attribute.Decimal;
    products: Schema.Attribute.Relation<'manyToMany', 'api::product.product'>;
    publishedAt: Schema.Attribute.DateTime;
    startDate: Schema.Attribute.DateTime;
    title: Schema.Attribute.String;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    usedCount: Schema.Attribute.Integer & Schema.Attribute.DefaultTo<0>;
  };
}

export interface ApiCourseCourse extends Struct.CollectionTypeSchema {
  collectionName: 'courses';
  info: {
    displayName: 'Course';
    pluralName: 'courses';
    singularName: 'course';
  };
  options: {
    draftAndPublish: true;
  };
  attributes: {
    chapters: Schema.Attribute.Component<'course-parts.chapter', true>;
    comments: Schema.Attribute.Relation<'oneToMany', 'api::comment.comment'>;
    content: Schema.Attribute.RichText;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    curriculum: Schema.Attribute.Component<'course-parts.lesson', true>;
    description: Schema.Attribute.Blocks;
    discountPercent: Schema.Attribute.Integer &
      Schema.Attribute.SetMinMax<
        {
          max: 100;
          min: 0;
        },
        number
      > &
      Schema.Attribute.DefaultTo<0>;
    discountUntil: Schema.Attribute.DateTime;
    internationalPrice: Schema.Attribute.Integer;
    isChaptered: Schema.Attribute.Boolean & Schema.Attribute.DefaultTo<false>;
    isFree: Schema.Attribute.Boolean & Schema.Attribute.DefaultTo<false>;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::course.course'
    > &
      Schema.Attribute.Private;
    media: Schema.Attribute.Media<
      'images' | 'files' | 'videos' | 'audios',
      true
    >;
    order: Schema.Attribute.Integer;
    price: Schema.Attribute.Decimal & Schema.Attribute.Required;
    publishedAt: Schema.Attribute.DateTime;
    slug: Schema.Attribute.UID & Schema.Attribute.Required;
    teaserUrl: Schema.Attribute.String;
    telegramLink: Schema.Attribute.String;
    title: Schema.Attribute.String & Schema.Attribute.Required;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    users_permissions_users: Schema.Attribute.Relation<
      'manyToMany',
      'plugin::users-permissions.user'
    >;
  };
}

export interface ApiFaqFaq extends Struct.CollectionTypeSchema {
  collectionName: 'faqs';
  info: {
    displayName: 'Faq';
    pluralName: 'faqs';
    singularName: 'faq';
  };
  options: {
    draftAndPublish: true;
  };
  attributes: {
    answer: Schema.Attribute.Text & Schema.Attribute.Required;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<'oneToMany', 'api::faq.faq'> &
      Schema.Attribute.Private;
    No: Schema.Attribute.Integer;
    publishedAt: Schema.Attribute.DateTime;
    question: Schema.Attribute.String & Schema.Attribute.Required;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiGatewayPaymentAttemptGatewayPaymentAttempt
  extends Struct.CollectionTypeSchema {
  collectionName: 'gateway_payment_attempts';
  info: {
    displayName: 'Gateway Payment Attempt';
    pluralName: 'gateway-payment-attempts';
    singularName: 'gateway-payment-attempt';
  };
  options: {
    draftAndPublish: false;
  };
  attributes: {
    affectiveAmountRial: Schema.Attribute.Decimal;
    amountRial: Schema.Attribute.Decimal & Schema.Attribute.Required;
    bankTransactionDateRaw: Schema.Attribute.String;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    gateway: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.DefaultTo<'SEP'>;
    lastAttemptAtUtc: Schema.Attribute.DateTime;
    lastError: Schema.Attribute.Text;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::gateway-payment-attempt.gateway-payment-attempt'
    > &
      Schema.Attribute.Private;
    originalAmountRial: Schema.Attribute.Decimal;
    publishedAt: Schema.Attribute.DateTime;
    recoveryLeaseUntilUtc: Schema.Attribute.DateTime;
    refNum: Schema.Attribute.String & Schema.Attribute.Unique;
    resNum: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.Unique;
    retryCount: Schema.Attribute.Integer & Schema.Attribute.DefaultTo<0>;
    reverseIntentAtUtc: Schema.Attribute.DateTime;
    reverseRetryUntilUtc: Schema.Attribute.DateTime;
    reviewScanLeaseUntilUtc: Schema.Attribute.DateTime;
    rrn: Schema.Attribute.String;
    status: Schema.Attribute.Enumeration<
      [
        '\u0627\u06CC\u062C\u0627\u062F \u0634\u062F\u0647',
        '\u062A\u0648\u06A9\u0646 \u0635\u0627\u062F\u0631 \u0634\u062F\u0647',
        '\u062F\u0631 \u062D\u0627\u0644 \u0627\u0633\u062A\u0639\u0644\u0627\u0645',
        '\u062A\u0623\u06CC\u06CC\u062F \u0634\u062F\u0647 \u062A\u0648\u0633\u0637 \u0628\u0627\u0646\u06A9',
        '\u062A\u0623\u06CC\u06CC\u062F \u0646\u0647\u0627\u06CC\u06CC \u0634\u062F\u0647',
        '\u0646\u06CC\u0627\u0632\u0645\u0646\u062F \u0628\u0631\u0631\u0633\u06CC',
        '\u0646\u06CC\u0627\u0632\u0645\u0646\u062F \u0628\u0631\u0631\u0633\u06CC \u0645\u0627\u0644\u06CC',
        '\u0646\u06CC\u0627\u0632\u0645\u0646\u062F \u0628\u0627\u0632\u06AF\u0634\u062A \u0648\u062C\u0647',
        '\u0648\u062C\u0647 \u0628\u0627\u0632\u06AF\u0634\u062A \u062F\u0627\u062F\u0647 \u0634\u062F\u0647',
        '\u0646\u0627\u0645\u0648\u0641\u0642',
        '\u0644\u063A\u0648 \u0634\u062F\u0647',
        '\u062F\u0631 \u0627\u0646\u062A\u0638\u0627\u0631 \u0647\u0645\u06AF\u0627\u0645\u200C\u0633\u0627\u0632\u06CC',
      ]
    > &
      Schema.Attribute.Required &
      Schema.Attribute.DefaultTo<'\u0627\u06CC\u062C\u0627\u062F \u0634\u062F\u0647'>;
    tokenExpiresAtUtc: Schema.Attribute.DateTime;
    tokenIssuedAtUtc: Schema.Attribute.DateTime;
    topUpRequestId: Schema.Attribute.String & Schema.Attribute.Required;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    verifiedAtUtc: Schema.Attribute.DateTime;
  };
}

export interface ApiGatewayPaymentEventGatewayPaymentEvent
  extends Struct.CollectionTypeSchema {
  collectionName: 'gateway_payment_events';
  info: {
    displayName: 'Gateway Payment Event';
    pluralName: 'gateway-payment-events';
    singularName: 'gateway-payment-event';
  };
  options: {
    draftAndPublish: false;
  };
  attributes: {
    affectiveAmountRial: Schema.Attribute.Decimal;
    bankDateRaw: Schema.Attribute.String;
    bankReferenceNumber: Schema.Attribute.String;
    bankResultCode: Schema.Attribute.String;
    bankTransactionId: Schema.Attribute.String;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    deliveryError: Schema.Attribute.Text;
    deliveryStatus: Schema.Attribute.Enumeration<
      [
        '\u062F\u0631 \u0627\u0646\u062A\u0638\u0627\u0631 \u0627\u0631\u0633\u0627\u0644',
        '\u062A\u062D\u0648\u06CC\u0644 \u0634\u062F\u0647',
        '\u0646\u06CC\u0627\u0632\u0645\u0646\u062F \u0628\u0631\u0631\u0633\u06CC',
      ]
    > &
      Schema.Attribute.Required &
      Schema.Attribute.DefaultTo<'\u062F\u0631 \u0627\u0646\u062A\u0638\u0627\u0631 \u0627\u0631\u0633\u0627\u0644'>;
    eventId: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.Unique;
    kind: Schema.Attribute.Enumeration<
      [
        '\u067E\u0631\u062F\u0627\u062E\u062A \u0646\u0634\u062F\u0647',
        '\u062A\u0623\u06CC\u06CC\u062F \u0634\u062F\u0647',
        '\u0628\u0627\u0632\u06AF\u0634\u062A \u0648\u062C\u0647 \u0645\u0648\u0641\u0642',
        '\u0628\u0627\u0632\u06AF\u0634\u062A \u0648\u062C\u0647 \u0646\u0627\u0645\u0648\u0641\u0642',
        '\u0646\u0627\u0645\u0634\u062E\u0635',
      ]
    > &
      Schema.Attribute.Required;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::gateway-payment-event.gateway-payment-event'
    > &
      Schema.Attribute.Private;
    occurredAtUtc: Schema.Attribute.DateTime & Schema.Attribute.Required;
    originalAmountRial: Schema.Attribute.Decimal;
    publishedAt: Schema.Attribute.DateTime;
    rawPayload: Schema.Attribute.JSON;
    resNum: Schema.Attribute.String & Schema.Attribute.Required;
    stage: Schema.Attribute.Enumeration<
      [
        '\u0628\u0627\u0632\u06AF\u0634\u062A \u0627\u0632 \u062F\u0631\u06AF\u0627\u0647',
        '\u062A\u0623\u06CC\u06CC\u062F \u062A\u0631\u0627\u06A9\u0646\u0634',
        '\u0628\u0627\u0632\u06AF\u0634\u062A \u0648\u062C\u0647',
        '\u062F\u0631\u062E\u0648\u0627\u0633\u062A \u0628\u0627\u0632\u06AF\u0634\u062A \u0648\u062C\u0647',
      ]
    > &
      Schema.Attribute.Required;
    topUpRequestId: Schema.Attribute.String & Schema.Attribute.Required;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiGatewayReviewCaseHistoryGatewayReviewCaseHistory
  extends Struct.CollectionTypeSchema {
  collectionName: 'gateway_review_case_histories';
  info: {
    displayName: 'Gateway Review Case History';
    pluralName: 'gateway-review-case-histories';
    singularName: 'gateway-review-case-history';
  };
  options: {
    draftAndPublish: false;
  };
  attributes: {
    caseId: Schema.Attribute.String & Schema.Attribute.Required;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    dedupKey: Schema.Attribute.String & Schema.Attribute.Unique;
    details: Schema.Attribute.JSON;
    eventId: Schema.Attribute.String;
    eventType: Schema.Attribute.String & Schema.Attribute.Required;
    evidenceKind: Schema.Attribute.String;
    evidenceStage: Schema.Attribute.String;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::gateway-review-case-history.gateway-review-case-history'
    > &
      Schema.Attribute.Private;
    occurredAtUtc: Schema.Attribute.DateTime & Schema.Attribute.Required;
    publishedAt: Schema.Attribute.DateTime;
    syncStatus: Schema.Attribute.Enumeration<
      [
        '\u062F\u0631 \u0627\u0646\u062A\u0638\u0627\u0631 \u0647\u0645\u06AF\u0627\u0645\u200C\u0633\u0627\u0632\u06CC',
        '\u062A\u062D\u0648\u06CC\u0644 \u0634\u062F\u0647',
      ]
    >;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiGatewayReviewCaseGatewayReviewCase
  extends Struct.CollectionTypeSchema {
  collectionName: 'gateway_review_cases';
  info: {
    displayName: 'Gateway Review Case';
    pluralName: 'gateway-review-cases';
    singularName: 'gateway-review-case';
  };
  options: {
    draftAndPublish: false;
  };
  attributes: {
    caseId: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.Unique;
    clientReferenceCode: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.Unique;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::gateway-review-case.gateway-review-case'
    > &
      Schema.Attribute.Private;
    manualRefundReference: Schema.Attribute.String;
    notificationError: Schema.Attribute.String;
    notificationStatus: Schema.Attribute.Enumeration<
      [
        '\u062F\u0631 \u0627\u0646\u062A\u0638\u0627\u0631 \u0627\u0631\u0633\u0627\u0644',
        '\u062A\u062D\u0648\u06CC\u0644 \u0634\u062F\u0647',
        '\u062F\u0627\u0631\u0627\u06CC \u062A\u0639\u0627\u0631\u0636',
      ]
    > &
      Schema.Attribute.Required &
      Schema.Attribute.DefaultTo<'\u062F\u0631 \u0627\u0646\u062A\u0638\u0627\u0631 \u0627\u0631\u0633\u0627\u0644'>;
    openedAtUtc: Schema.Attribute.DateTime & Schema.Attribute.Required;
    outcomeCode: Schema.Attribute.String;
    publishedAt: Schema.Attribute.DateTime;
    reasonCode: Schema.Attribute.Enumeration<
      [
        '\u0628\u062F\u0648\u0646 \u0628\u0627\u0632\u06AF\u0634\u062A \u0627\u0632 \u062F\u0631\u06AF\u0627\u0647',
        '\u0646\u062A\u06CC\u062C\u0647 \u0646\u0627\u0645\u0634\u062E\u0635 \u0627\u0633\u062A\u0639\u0644\u0627\u0645',
        '\u0646\u062A\u06CC\u062C\u0647 \u0646\u0627\u0645\u0634\u062E\u0635 \u0628\u0627\u0632\u06AF\u0634\u062A \u0648\u062C\u0647',
        '\u0646\u062A\u06CC\u062C\u0647 \u0646\u0627\u0645\u0634\u062E\u0635 \u0627\u0631\u0633\u0627\u0644 \u0628\u0647 \u0628\u0627\u06CC\u200C\u0645\u0627\u0646\u06CC',
        '\u062A\u0639\u0627\u0631\u0636 \u0627\u0637\u0644\u0627\u0639\u0627\u062A \u0628\u0627\u0646\u06A9\u06CC',
      ]
    > &
      Schema.Attribute.Required;
    resolutionAudit: Schema.Attribute.JSON;
    resolutionFinancialReferenceId: Schema.Attribute.String;
    resolutionOperationId: Schema.Attribute.String;
    resolutionTopUpStatus: Schema.Attribute.String;
    resolvedAtUtc: Schema.Attribute.DateTime;
    revision: Schema.Attribute.Integer & Schema.Attribute.DefaultTo<1>;
    status: Schema.Attribute.Enumeration<
      ['\u0628\u0627\u0632', '\u062D\u0644\u200C\u0634\u062F\u0647']
    > &
      Schema.Attribute.Required &
      Schema.Attribute.DefaultTo<'\u0628\u0627\u0632'>;
    topUpRequestId: Schema.Attribute.String & Schema.Attribute.Required;
    topUpStatusAtOpen: Schema.Attribute.String;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiGatewayReviewOperationGatewayReviewOperation
  extends Struct.CollectionTypeSchema {
  collectionName: 'gateway_review_operations';
  info: {
    displayName: 'Gateway Review Operation';
    pluralName: 'gateway-review-operations';
    singularName: 'gateway-review-operation';
  };
  options: {
    draftAndPublish: false;
  };
  attributes: {
    actorDocumentId: Schema.Attribute.String & Schema.Attribute.Required;
    caseId: Schema.Attribute.String & Schema.Attribute.Required;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    errorCode: Schema.Attribute.String;
    errorStatus: Schema.Attribute.Integer;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::gateway-review-operation.gateway-review-operation'
    > &
      Schema.Attribute.Private;
    operationId: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.Unique;
    payload: Schema.Attribute.JSON & Schema.Attribute.Required;
    publishedAt: Schema.Attribute.DateTime;
    result: Schema.Attribute.JSON;
    status: Schema.Attribute.Enumeration<
      [
        '\u062F\u0631 \u0627\u0646\u062A\u0638\u0627\u0631',
        '\u0627\u0639\u0645\u0627\u0644 \u0634\u062F\u0647',
        '\u0631\u062F \u0634\u062F\u0647',
      ]
    > &
      Schema.Attribute.Required;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiMentorFormSettingMentorFormSetting
  extends Struct.SingleTypeSchema {
  collectionName: 'mentor_form_settings';
  info: {
    description: '\u062A\u0646\u0638\u06CC\u0645\u0627\u062A \u0641\u0631\u0645 \u067E\u06CC\u0634\u200C\u0646\u06CC\u0627\u0632 \u0627\u0631\u062A\u0628\u0627\u0637 \u0628\u0627 \u0627\u0633\u062A\u0627\u062F';
    displayName: 'Mentor Form Setting';
    pluralName: 'mentor-form-settings';
    singularName: 'mentor-form-setting';
  };
  options: {
    draftAndPublish: false;
  };
  attributes: {
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    description: Schema.Attribute.Text;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::mentor-form-setting.mentor-form-setting'
    > &
      Schema.Attribute.Private;
    publishedAt: Schema.Attribute.DateTime;
    questions: Schema.Attribute.Component<'form.question', true>;
    title: Schema.Attribute.String;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiMessageMessage extends Struct.CollectionTypeSchema {
  collectionName: 'messages';
  info: {
    displayName: 'Message';
    pluralName: 'messages';
    singularName: 'message';
  };
  options: {
    draftAndPublish: true;
  };
  attributes: {
    body: Schema.Attribute.Text & Schema.Attribute.Required;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::message.message'
    > &
      Schema.Attribute.Private;
    messageType: Schema.Attribute.Enumeration<
      ['instructor', 'contact', 'support']
    > &
      Schema.Attribute.DefaultTo<'instructor'>;
    metaData: Schema.Attribute.JSON;
    publishedAt: Schema.Attribute.DateTime;
    replies: Schema.Attribute.JSON & Schema.Attribute.DefaultTo<[]>;
    status: Schema.Attribute.Enumeration<['open', 'answered', 'closed']> &
      Schema.Attribute.DefaultTo<'open'>;
    subject: Schema.Attribute.String;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    user: Schema.Attribute.Relation<
      'manyToOne',
      'plugin::users-permissions.user'
    >;
  };
}

export interface ApiNotificationNotification
  extends Struct.CollectionTypeSchema {
  collectionName: 'notifications';
  info: {
    displayName: 'Notification';
    pluralName: 'notifications';
    singularName: 'notification';
  };
  options: {
    draftAndPublish: false;
  };
  attributes: {
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    eventKey: Schema.Attribute.String;
    hint: Schema.Attribute.Text;
    isRead: Schema.Attribute.Boolean & Schema.Attribute.DefaultTo<false>;
    link: Schema.Attribute.String;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::notification.notification'
    > &
      Schema.Attribute.Private;
    notifMessage: Schema.Attribute.Text & Schema.Attribute.Required;
    publishedAt: Schema.Attribute.DateTime;
    rawId: Schema.Attribute.String;
    title: Schema.Attribute.String;
    type: Schema.Attribute.Enumeration<
      [
        'confirmed',
        'payment_failed',
        'pending_verification',
        'rejected',
        'mentor_reply',
        'support_reply',
        'system_alert',
        'order_status',
        'shipped',
        'delivered',
        'canceled',
        'refunded',
        'new_message ',
      ]
    > &
      Schema.Attribute.DefaultTo<'system_alert'>;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    users_permissions_user: Schema.Attribute.Relation<
      'manyToOne',
      'plugin::users-permissions.user'
    >;
  };
}

export interface ApiOrderOrder extends Struct.CollectionTypeSchema {
  collectionName: 'orders';
  info: {
    displayName: 'Order ';
    pluralName: 'orders';
    singularName: 'order';
  };
  options: {
    draftAndPublish: true;
  };
  attributes: {
    address: Schema.Attribute.Text & Schema.Attribute.Required;
    addressSnapshot: Schema.Attribute.JSON & Schema.Attribute.Private;
    addressVersion: Schema.Attribute.String;
    cardHolderName: Schema.Attribute.String;
    cartSnapshot: Schema.Attribute.JSON & Schema.Attribute.Private;
    couponCode: Schema.Attribute.String;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    currency: Schema.Attribute.Enumeration<
      ['\u062A\u0648\u0645\u0627\u0646', '\u0646\u0648\u0631']
    >;
    discountAmount: Schema.Attribute.Decimal;
    email: Schema.Attribute.Email & Schema.Attribute.Required;
    fullName: Schema.Attribute.String & Schema.Attribute.Required;
    hashedCardNumber: Schema.Attribute.String;
    inventoryReservationId: Schema.Attribute.String & Schema.Attribute.Private;
    items: Schema.Attribute.DynamicZone<
      ['order.product-order-item', 'order.course-order-item']
    >;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<'oneToMany', 'api::order.order'> &
      Schema.Attribute.Private;
    notes: Schema.Attribute.Text;
    orderStatus: Schema.Attribute.Enumeration<
      [
        '\u0627\u0631\u0633\u0627\u0644 \u0634\u062F\u0647',
        '\u067E\u0631\u062F\u0627\u062E\u062A \u0634\u062F\u0647',
        '\u062F\u0631 \u0627\u0646\u062A\u0638\u0627\u0631',
        '\u0644\u063A\u0648 \u0634\u062F\u0647',
        '\u062A\u062D\u0648\u06CC\u0644 \u062F\u0627\u062F\u0647 \u0634\u062F\u0647',
      ]
    > &
      Schema.Attribute.DefaultTo<'\u062F\u0631 \u0627\u0646\u062A\u0638\u0627\u0631'>;
    originalTotalPrice: Schema.Attribute.Decimal;
    paymentDate: Schema.Attribute.DateTime;
    paymentMethod: Schema.Attribute.Enumeration<
      [
        '\u0622\u0646\u0644\u0627\u06CC\u0646',
        '\u06A9\u0627\u0631\u062A \u0628\u0647 \u06A9\u0627\u0631\u062A',
        '\u0631\u0627\u06CC\u06AF\u0627\u0646',
      ]
    > &
      Schema.Attribute.DefaultTo<'\u0622\u0646\u0644\u0627\u06CC\u0646'>;
    paymentStatus: Schema.Attribute.Enumeration<
      [
        '\u062F\u0631 \u0627\u0646\u062A\u0638\u0627\u0631 \u067E\u0631\u062F\u0627\u062E\u062A',
        '\u062F\u0631 \u0627\u0646\u062A\u0638\u0627\u0631 \u062A\u0623\u06CC\u06CC\u062F',
        '\u067E\u0631\u062F\u0627\u062E\u062A \u0634\u062F\u0647',
        '\u0646\u0627\u0645\u0648\u0641\u0642',
      ]
    > &
      Schema.Attribute.DefaultTo<'\u062F\u0631 \u0627\u0646\u062A\u0638\u0627\u0631 \u067E\u0631\u062F\u0627\u062E\u062A'>;
    phone: Schema.Attribute.String & Schema.Attribute.Required;
    postalCode: Schema.Attribute.String & Schema.Attribute.Required;
    publishedAt: Schema.Attribute.DateTime;
    purchaseId: Schema.Attribute.String;
    receiptImage: Schema.Attribute.Media<'images'>;
    refNum: Schema.Attribute.String;
    rejectionReason: Schema.Attribute.Text;
    rrn: Schema.Attribute.String;
    securePan: Schema.Attribute.String;
    settledAt: Schema.Attribute.DateTime;
    settlement: Schema.Attribute.Relation<
      'manyToOne',
      'api::settlement.settlement'
    >;
    shippingAmountInNoor: Schema.Attribute.Decimal;
    shippingRuleLabel: Schema.Attribute.String;
    stockDeducted: Schema.Attribute.Boolean & Schema.Attribute.DefaultTo<false>;
    totalPrice: Schema.Attribute.Decimal;
    traceNo: Schema.Attribute.String;
    trackingNumber: Schema.Attribute.String;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    user: Schema.Attribute.Relation<
      'manyToOne',
      'plugin::users-permissions.user'
    >;
  };
}

export interface ApiPopupMessagePopupMessage
  extends Struct.CollectionTypeSchema {
  collectionName: 'popup_messages';
  info: {
    displayName: 'PopupMessage';
    pluralName: 'popup-messages';
    singularName: 'popup-message';
  };
  options: {
    draftAndPublish: true;
  };
  attributes: {
    buttonText: Schema.Attribute.String;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    image: Schema.Attribute.Media<'files' | 'images'>;
    isShow: Schema.Attribute.Boolean &
      Schema.Attribute.Required &
      Schema.Attribute.DefaultTo<false>;
    link: Schema.Attribute.String;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::popup-message.popup-message'
    > &
      Schema.Attribute.Private;
    name: Schema.Attribute.String & Schema.Attribute.Required;
    publishedAt: Schema.Attribute.DateTime;
    slug: Schema.Attribute.String & Schema.Attribute.Required;
    text: Schema.Attribute.Text;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiProductProduct extends Struct.CollectionTypeSchema {
  collectionName: 'products';
  info: {
    displayName: 'Product';
    pluralName: 'products';
    singularName: 'product';
  };
  options: {
    draftAndPublish: true;
  };
  attributes: {
    boxTypeId: Schema.Attribute.Enumeration<
      [
        'box1: \u067E\u0627\u06A9\u062A \u0646\u0627\u0645\u0647 A5 (22\u00D711\u00D72)',
        'box2: \u067E\u0627\u06A9\u062A \u0646\u0627\u0645\u0647 A4 (31\u00D722\u00D72)',
        'box3: \u067E\u0627\u06A9\u062A \u0646\u0627\u0645\u0647 A3 (45\u00D730\u00D72)',
        'box4: \u062C\u0639\u0628\u0647 \u0633\u0627\u06CC\u0632 1 (10\u00D710\u00D715)',
        'box5: \u062C\u0639\u0628\u0647 \u0633\u0627\u06CC\u0632 2 (15\u00D710\u00D720)',
        'box6: \u062C\u0639\u0628\u0647 \u0633\u0627\u06CC\u0632 3 (20\u00D715\u00D720)',
        'box7: \u062C\u0639\u0628\u0647 \u0633\u0627\u06CC\u0632 4 (20\u00D720\u00D730)',
        'box8: \u062C\u0639\u0628\u0647 \u0633\u0627\u06CC\u0632 5 (25\u00D725\u00D735)',
        'box9: \u062C\u0639\u0628\u0647 \u0633\u0627\u06CC\u0632 6 (25\u00D720\u00D745)',
        'box10: \u062C\u0639\u0628\u0647 \u0633\u0627\u06CC\u0632 7 (30\u00D725\u00D740)',
        'box11: \u062C\u0639\u0628\u0647 \u0633\u0627\u06CC\u0632 8 (40\u00D730\u00D745)',
        'box12: \u062C\u0639\u0628\u0647 \u0633\u0627\u06CC\u0632 9 (45\u00D735\u00D750)',
      ]
    >;
    categories: Schema.Attribute.Relation<
      'manyToMany',
      'api::category.category'
    >;
    comments: Schema.Attribute.Relation<'oneToMany', 'api::comment.comment'>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    description: Schema.Attribute.Blocks;
    discountPercent: Schema.Attribute.Integer &
      Schema.Attribute.SetMinMax<
        {
          max: 100;
          min: 0;
        },
        number
      > &
      Schema.Attribute.DefaultTo<0>;
    discountUntil: Schema.Attribute.DateTime;
    displayOrder: Schema.Attribute.Integer &
      Schema.Attribute.SetMinMax<
        {
          min: 1;
        },
        number
      >;
    effectivePrice: Schema.Attribute.Decimal & Schema.Attribute.DefaultTo<0>;
    hasVariants: Schema.Attribute.Boolean & Schema.Attribute.DefaultTo<false>;
    images: Schema.Attribute.Media<
      'images' | 'files' | 'videos' | 'audios',
      true
    > &
      Schema.Attribute.Required;
    inStock: Schema.Attribute.Boolean & Schema.Attribute.DefaultTo<true>;
    isAvailable: Schema.Attribute.Boolean & Schema.Attribute.DefaultTo<true>;
    isFragile: Schema.Attribute.Boolean & Schema.Attribute.DefaultTo<false>;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::product.product'
    > &
      Schema.Attribute.Private;
    price: Schema.Attribute.Decimal;
    publishedAt: Schema.Attribute.DateTime;
    purchasePrice: Schema.Attribute.Decimal &
      Schema.Attribute.Required &
      Schema.Attribute.Private;
    purchasePriceCurrency: Schema.Attribute.Enumeration<['IRR']> &
      Schema.Attribute.Private;
    shippingOrigin: Schema.Attribute.Relation<
      'manyToOne',
      'api::shipping-origin.shipping-origin'
    > &
      Schema.Attribute.Required;
    shortDescription: Schema.Attribute.Text;
    slug: Schema.Attribute.UID<'title'> & Schema.Attribute.Required;
    specifications: Schema.Attribute.JSON;
    stock: Schema.Attribute.Integer & Schema.Attribute.DefaultTo<0>;
    tags: Schema.Attribute.Relation<'manyToMany', 'api::tag.tag'>;
    title: Schema.Attribute.String & Schema.Attribute.Required;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    variantOptionLabel: Schema.Attribute.String;
    variants: Schema.Attribute.Component<'product.variant', true>;
    viewCount: Schema.Attribute.Integer &
      Schema.Attribute.SetMinMax<
        {
          min: 0;
        },
        number
      > &
      Schema.Attribute.DefaultTo<0>;
    weight: Schema.Attribute.Decimal;
  };
}

export interface ApiProvinceProvince extends Struct.CollectionTypeSchema {
  collectionName: 'provinces';
  info: {
    description: '\u0627\u0633\u062A\u0627\u0646 \u0628\u0631\u0627\u06CC \u0627\u0646\u062A\u062E\u0627\u0628 \u0645\u0628\u062F\u0623 \u0627\u0631\u0633\u0627\u0644 \u0648 \u0622\u062F\u0631\u0633.';
    displayName: '\u0627\u0633\u062A\u0627\u0646';
    pluralName: 'provinces';
    singularName: 'province';
  };
  options: {
    draftAndPublish: false;
  };
  attributes: {
    cities: Schema.Attribute.Relation<'oneToMany', 'api::city.city'>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    externalId: Schema.Attribute.Integer &
      Schema.Attribute.Required &
      Schema.Attribute.Unique &
      Schema.Attribute.SetMinMax<
        {
          min: 1;
        },
        number
      >;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::province.province'
    > &
      Schema.Attribute.Private;
    name: Schema.Attribute.String & Schema.Attribute.Required;
    publishedAt: Schema.Attribute.DateTime;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiQuranSubjectQuranSubject
  extends Struct.CollectionTypeSchema {
  collectionName: 'quran_subjects';
  info: {
    description: '\u0645\u0648\u0636\u0648\u0639\u0627\u062A \u0648 \u0645\u0641\u0627\u0647\u06CC\u0645 \u0642\u0631\u0622\u0646\u06CC \u0628\u0631\u0627\u06CC \u062A\u0641\u0633\u06CC\u0631 \u0645\u0648\u0636\u0648\u0639\u06CC';
    displayName: 'QuranSubject';
    pluralName: 'quran-subjects';
    singularName: 'quran-subject';
  };
  options: {
    draftAndPublish: true;
  };
  attributes: {
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    description: Schema.Attribute.Text;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::quran-subject.quran-subject'
    > &
      Schema.Attribute.Private;
    publishedAt: Schema.Attribute.DateTime;
    slug: Schema.Attribute.UID<'title'> & Schema.Attribute.Required;
    title: Schema.Attribute.String & Schema.Attribute.Required;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiSalekGuideSalekGuide extends Struct.SingleTypeSchema {
  collectionName: 'salek_guides';
  info: {
    description: '\u062A\u0646\u0638\u06CC\u0645\u0627\u062A \u06A9\u0627\u0631\u0627\u06A9\u062A\u0631 \u062A\u0639\u0627\u0645\u0644\u06CC \u06AF\u0648\u0634\u0647 \u0635\u0641\u062D\u0647 \u0648 \u067E\u06CC\u0627\u0645 \u062F\u0639\u0648\u062A \u0628\u0647 \u0646\u0642\u0634\u0647 \u0631\u0627\u0647 \u06CC\u0627 \u0633\u0627\u06CC\u0631 \u0635\u0641\u062D\u0627\u062A';
    displayName: '\u0631\u0627\u0647\u0646\u0645\u0627\u06CC \u0633\u0627\u0644\u06A9';
    pluralName: 'salek-guides';
    singularName: 'salek-guide';
  };
  options: {
    draftAndPublish: false;
  };
  attributes: {
    buttonLink: Schema.Attribute.String &
      Schema.Attribute.DefaultTo<'/roadmap'>;
    buttonText: Schema.Attribute.String &
      Schema.Attribute.DefaultTo<'\u0645\u0634\u0627\u0647\u062F\u0647 \u0646\u0642\u0634\u0647 \u0631\u0627\u0647'>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    isActive: Schema.Attribute.Boolean &
      Schema.Attribute.Required &
      Schema.Attribute.DefaultTo<true>;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::salek-guide.salek-guide'
    > &
      Schema.Attribute.Private;
    message: Schema.Attribute.Text &
      Schema.Attribute.Required &
      Schema.Attribute.DefaultTo<'\u0622\u06CC\u0627 \u0646\u0642\u0634\u0647 \u0631\u0627\u0647 \u0633\u0627\u0644\u06A9 \u0631\u0648 \u062F\u06CC\u062F\u06CC\u061F'>;
    publishedAt: Schema.Attribute.DateTime;
    subText: Schema.Attribute.String &
      Schema.Attribute.DefaultTo<'\u0645\u0633\u06CC\u0631 \u06AF\u0627\u0645\u200C\u0628\u0647\u200C\u06AF\u0627\u0645 \u062F\u0648\u0631\u0647\u200C\u0647\u0627 \u0648 \u062E\u0648\u062F\u0634\u0646\u0627\u0633\u06CC \u062F\u0631 \u0637\u0631\u062D \u0627\u0644\u0647\u06CC'>;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiServiceService extends Struct.CollectionTypeSchema {
  collectionName: 'services';
  info: {
    displayName: 'Service';
    pluralName: 'services';
    singularName: 'service';
  };
  options: {
    draftAndPublish: true;
  };
  attributes: {
    audio: Schema.Attribute.Media<'files' | 'audios'>;
    content: Schema.Attribute.RichText;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    description: Schema.Attribute.Blocks;
    image: Schema.Attribute.Media<'images' | 'files' | 'videos' | 'audios'>;
    link: Schema.Attribute.String;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::service.service'
    > &
      Schema.Attribute.Private;
    publishedAt: Schema.Attribute.DateTime;
    slug: Schema.Attribute.UID<'title'> & Schema.Attribute.Required;
    title: Schema.Attribute.String & Schema.Attribute.Required;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiSettlementSettlement extends Struct.CollectionTypeSchema {
  collectionName: 'settlements';
  info: {
    description: '\u062B\u0628\u062A \u0648 \u0622\u0631\u0634\u06CC\u0648 \u062F\u0648\u0631\u0647\u200C\u0647\u0627\u06CC \u062A\u0633\u0648\u06CC\u0647 \u0645\u0627\u0644\u06CC \u0648 \u062E\u0631\u06CC\u062F\u0647\u0627\u06CC \u0641\u0631\u0648\u0634\u0646\u062F\u06AF\u0627\u0646';
    displayName: 'Settlements';
    pluralName: 'settlements';
    singularName: 'settlement';
  };
  options: {
    draftAndPublish: false;
  };
  attributes: {
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::settlement.settlement'
    > &
      Schema.Attribute.Private;
    notes: Schema.Attribute.Text;
    orders: Schema.Attribute.Relation<'oneToMany', 'api::order.order'>;
    ordersCount: Schema.Attribute.Integer & Schema.Attribute.DefaultTo<0>;
    periodNumber: Schema.Attribute.Integer;
    publishedAt: Schema.Attribute.DateTime;
    settledAt: Schema.Attribute.DateTime & Schema.Attribute.Required;
    title: Schema.Attribute.String & Schema.Attribute.Required;
    totalAmount: Schema.Attribute.BigInteger & Schema.Attribute.DefaultTo<'0'>;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiShippingOriginShippingOrigin
  extends Struct.CollectionTypeSchema {
  collectionName: 'shipping_origins';
  info: {
    description: '\u0627\u0646\u0628\u0627\u0631/\u0645\u0628\u062F\u0623 \u0627\u0631\u0633\u0627\u0644 \u06A9\u0627\u0644\u0627\u061B \u0634\u0646\u0627\u0633\u0647 \u0628\u0627 \u0628\u0627\u06CC\u200C\u0645\u0627\u0646\u06CC \u0645\u0634\u062A\u0631\u06A9 \u0627\u0633\u062A (SHIP-MULTI-ORIGIN).';
    displayName: '\u0645\u0628\u062F\u0623 \u0627\u0631\u0633\u0627\u0644';
    pluralName: 'shipping-origins';
    singularName: 'shipping-origin';
  };
  options: {
    draftAndPublish: false;
  };
  attributes: {
    city: Schema.Attribute.Relation<'manyToOne', 'api::city.city'> &
      Schema.Attribute.Required;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    displayName: Schema.Attribute.String & Schema.Attribute.Required;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::shipping-origin.shipping-origin'
    > &
      Schema.Attribute.Private;
    originId: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.Unique;
    publishedAt: Schema.Attribute.DateTime;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiShippingSettingShippingSetting
  extends Struct.SingleTypeSchema {
  collectionName: 'shipping_settings';
  info: {
    displayName: '\u062A\u0646\u0638\u06CC\u0645\u0627\u062A \u0627\u0631\u0633\u0627\u0644';
    pluralName: 'shipping-settings';
    singularName: 'shipping-setting';
  };
  options: {
    draftAndPublish: false;
  };
  attributes: {
    collectionType: Schema.Attribute.Enumeration<
      [
        '\u062C\u0645\u0639\u200C\u0622\u0648\u0631\u06CC \u062A\u0648\u0633\u0637 \u067E\u06CC\u06A9',
        '\u062A\u062D\u0648\u06CC\u0644 \u062A\u0648\u0633\u0637 \u062E\u0648\u062F\u0645\u0627\u0646',
        '\u062A\u062D\u0648\u06CC\u0644 \u062F\u0631 \u062F\u0641\u062A\u0631 \u067E\u0633\u062A\u06CC',
      ]
    > &
      Schema.Attribute.DefaultTo<'\u062A\u062D\u0648\u06CC\u0644 \u062A\u0648\u0633\u0637 \u062E\u0648\u062F\u0645\u0627\u0646'>;
    costMode: Schema.Attribute.Enumeration<
      [
        '\u0646\u0631\u062E \u062B\u0627\u0628\u062A',
        '\u067E\u0633\u062A\u06A9\u0633 (\u0627\u0633\u062A\u0639\u0644\u0627\u0645 \u0622\u0646\u0644\u0627\u06CC\u0646)',
      ]
    > &
      Schema.Attribute.DefaultTo<'\u067E\u0633\u062A\u06A9\u0633 (\u0627\u0633\u062A\u0639\u0644\u0627\u0645 \u0622\u0646\u0644\u0627\u06CC\u0646)'>;
    courierCode: Schema.Attribute.Enumeration<
      [
        '\u0634\u0631\u06A9\u062A \u0645\u0644\u06CC \u067E\u0633\u062A',
        '\u0686\u0627\u067E\u0627\u0631',
        '\u062F\u06A9\u0627\u067E\u0633\u062A',
        '\u067E\u0633\u062A \u0628\u0627\u0631',
        '\u067E\u0633\u062A\u06A9\u0633 \u0648\u0627\u0646 (\u0628\u06CC\u0646\u200C\u0634\u0647\u0631\u06CC)',
        '\u067E\u0633\u062A\u06A9\u0633 \u0648\u0627\u0646 (\u062F\u0631\u0648\u0646\u200C\u0634\u0647\u0631\u06CC \u0648 \u0639\u0627\u062F\u06CC)',
        '\u0628\u0627\u0631\u0627\u06A9\u0633\u067E\u0631\u0633',
      ]
    > &
      Schema.Attribute.DefaultTo<'\u0634\u0631\u06A9\u062A \u0645\u0644\u06CC \u067E\u0633\u062A'>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    fixedAmountInNoor: Schema.Attribute.BigInteger &
      Schema.Attribute.SetMinMax<
        {
          min: 0;
        },
        number
      > &
      Schema.Attribute.DefaultTo<'170000'>;
    freeShippingThresholdInNoor: Schema.Attribute.BigInteger &
      Schema.Attribute.SetMinMax<
        {
          min: 0;
        },
        number
      >;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::shipping-setting.shipping-setting'
    > &
      Schema.Attribute.Private;
    packagingAmountInNoor: Schema.Attribute.BigInteger &
      Schema.Attribute.SetMinMax<
        {
          min: 0;
        },
        number
      > &
      Schema.Attribute.DefaultTo<'0'>;
    packagingMode: Schema.Attribute.Enumeration<
      ['\u062F\u0633\u062A\u06CC', '\u067E\u0633\u062A\u06A9\u0633']
    > &
      Schema.Attribute.DefaultTo<'\u062F\u0633\u062A\u06CC'>;
    publishedAt: Schema.Attribute.DateTime;
    rialPerNoorForShipping: Schema.Attribute.BigInteger &
      Schema.Attribute.Required &
      Schema.Attribute.SetMinMax<
        {
          min: 1;
        },
        number
      > &
      Schema.Attribute.DefaultTo<'10'>;
    serviceType: Schema.Attribute.Enumeration<
      [
        '\u067E\u0633\u062A \u067E\u06CC\u0634\u062A\u0627\u0632',
        '\u067E\u0633\u062A \u0648\u06CC\u0698\u0647',
        '\u067E\u0633\u062A \u0627\u06A9\u0633\u067E\u0631\u0633',
        '\u0686\u0627\u067E\u0627\u0631',
        '\u067E\u0633\u062A \u0628\u0627\u0631 \u0627\u06A9\u0633\u067E\u0631\u0633',
        '\u067E\u0633\u062A\u06A9\u0633 \u0648\u0627\u0646 - \u0648\u06CC\u0698\u0647 - \u0628\u06CC\u0646 \u0634\u0647\u0631\u06CC',
        '\u067E\u0633\u062A\u06A9\u0633 \u0648\u0627\u0646 - \u0627\u06A9\u0633\u067E\u0631\u0633',
        '\u067E\u0633\u062A\u06A9\u0633 \u0648\u0627\u0646 - \u0633\u0627\u0632\u0645\u0627\u0646\u06CC',
        '\u067E\u0633\u062A\u06A9\u0633 \u0648\u0627\u0646 - \u0648\u06CC\u0698\u0647 - \u062F\u0631\u0648\u0646 \u0634\u0647\u0631\u06CC',
        '\u067E\u0633\u062A\u06A9\u0633 \u0648\u0627\u0646 - \u0639\u0627\u062F\u06CC',
        '\u062F\u06A9\u0627\u067E\u06CC\u0634\u0631\u0648 \u0628\u06CC\u0646 \u0634\u0647\u0631\u06CC',
        '\u062F\u06A9\u0627\u067E\u06CC\u0634\u0631\u0648 \u062F\u0631\u0648\u0646 \u0634\u0647\u0631\u06CC',
        '\u062F\u06A9\u0627\u0628\u0627\u0631 \u0628\u06CC\u0646 \u0634\u0647\u0631\u06CC',
        '\u062F\u06A9\u0627\u0628\u0627\u0631 \u0634\u0647\u0631\u06CC',
        '\u067E\u0633\u062A \u0628\u0627\u0631 \u06A9\u06CC\u0633\u0647\u200C\u0627\u06CC - \u062F\u06A9\u0627\u0628\u0627\u0631 (\u0628\u06CC\u0646 \u0634\u0647\u0631\u06CC)',
        '\u067E\u0633\u062A \u0628\u0627\u0631 \u06A9\u06CC\u0633\u0647\u200C\u0627\u06CC - \u062F\u06A9\u0627\u0628\u0627\u0631 (\u062F\u0631\u0648\u0646 \u0634\u0647\u0631\u06CC)',
        '\u0628\u0627\u0631\u0627\u06A9\u0633\u067E\u0631\u0633 (\u062A\u0631\u0645\u06CC\u0646\u0627\u0644 \u0628\u0647 \u062F\u0631\u0628)',
        '\u0628\u0627\u0631\u0627\u06A9\u0633\u067E\u0631\u0633 (\u062A\u0631\u0645\u06CC\u0646\u0627\u0644 \u0628\u0647 \u062A\u0631\u0645\u06CC\u0646\u0627\u0644)',
      ]
    > &
      Schema.Attribute.DefaultTo<'\u067E\u0633\u062A \u067E\u06CC\u0634\u062A\u0627\u0632'>;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiSocialSocial extends Struct.CollectionTypeSchema {
  collectionName: 'socials';
  info: {
    displayName: 'Social';
    pluralName: 'socials';
    singularName: 'social';
  };
  options: {
    draftAndPublish: true;
  };
  attributes: {
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    icon: Schema.Attribute.Media<'images'>;
    link: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.DefaultTo<'#'>;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::social.social'
    > &
      Schema.Attribute.Private;
    name: Schema.Attribute.String;
    publishedAt: Schema.Attribute.DateTime;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiSurahSurah extends Struct.CollectionTypeSchema {
  collectionName: 'surahs';
  info: {
    description: '\u0633\u0648\u0631\u0647\u200C\u0647\u0627\u06CC \u0642\u0631\u0622\u0646 \u0628\u0647 \u0647\u0645\u0631\u0627\u0647 \u0622\u06CC\u0627\u062A \u062A\u0641\u0633\u06CC\u0631 \u0648 \u062A\u0646\u0638\u06CC\u0645\u0627\u062A \u0646\u0645\u0627\u06CC\u0634';
    displayName: 'Surah';
    pluralName: 'surahs';
    singularName: 'surah';
  };
  options: {
    draftAndPublish: true;
  };
  attributes: {
    ayeha: Schema.Attribute.Component<'quran.ayah-tafsir', true>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<'oneToMany', 'api::surah.surah'> &
      Schema.Attribute.Private;
    publishedAt: Schema.Attribute.DateTime;
    showAllVerses: Schema.Attribute.Boolean & Schema.Attribute.DefaultTo<false>;
    surahNumber: Schema.Attribute.Integer &
      Schema.Attribute.Required &
      Schema.Attribute.Unique;
    title: Schema.Attribute.String;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiTagTag extends Struct.CollectionTypeSchema {
  collectionName: 'tags';
  info: {
    displayName: 'Tag';
    pluralName: 'tags';
    singularName: 'tag';
  };
  options: {
    draftAndPublish: true;
  };
  attributes: {
    articles: Schema.Attribute.Relation<'manyToMany', 'api::article.article'>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<'oneToMany', 'api::tag.tag'> &
      Schema.Attribute.Private;
    name: Schema.Attribute.String & Schema.Attribute.Required;
    products: Schema.Attribute.Relation<'manyToMany', 'api::product.product'>;
    publishedAt: Schema.Attribute.DateTime;
    slug: Schema.Attribute.UID<'name'> & Schema.Attribute.Required;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiTestimontialTestimontial
  extends Struct.CollectionTypeSchema {
  collectionName: 'testimontials';
  info: {
    displayName: 'Testimontial';
    pluralName: 'testimontials';
    singularName: 'testimontial';
  };
  options: {
    draftAndPublish: true;
  };
  attributes: {
    comment: Schema.Attribute.Text & Schema.Attribute.Required;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::testimontial.testimontial'
    > &
      Schema.Attribute.Private;
    name: Schema.Attribute.String & Schema.Attribute.Required;
    publishedAt: Schema.Attribute.DateTime;
    title: Schema.Attribute.String;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiTopBannerTopBanner extends Struct.SingleTypeSchema {
  collectionName: 'top_banners';
  info: {
    description: '\u0646\u0648\u0627\u0631 \u0627\u0639\u0644\u0627\u0646 \u0648 \u062A\u062E\u0641\u06CC\u0641 \u0628\u0627\u0644\u0627\u06CC \u0647\u062F\u0631 \u0633\u0627\u06CC\u062A \u0628\u0627 \u0642\u0627\u0628\u0644\u06CC\u062A \u0627\u0633\u062A\u0627\u06CC\u0644\u200C\u062F\u0647\u06CC \u0645\u062A\u0646 \u0648 \u062F\u06A9\u0645\u0647 \u0644\u06CC\u0646\u06A9';
    displayName: 'Top Banner';
    pluralName: 'top-banners';
    singularName: 'top-banner';
  };
  options: {
    draftAndPublish: false;
  };
  attributes: {
    badgeText: Schema.Attribute.String;
    buttonLink: Schema.Attribute.String;
    buttonText: Schema.Attribute.String;
    canDismiss: Schema.Attribute.Boolean & Schema.Attribute.DefaultTo<true>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    isActive: Schema.Attribute.Boolean &
      Schema.Attribute.Required &
      Schema.Attribute.DefaultTo<true>;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::top-banner.top-banner'
    > &
      Schema.Attribute.Private;
    publishedAt: Schema.Attribute.DateTime;
    text: Schema.Attribute.Text & Schema.Attribute.Required;
    theme: Schema.Attribute.Enumeration<
      ['gold', 'emerald', 'sunset', 'purple', 'dark']
    > &
      Schema.Attribute.DefaultTo<'gold'>;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface ApiVisitorStatVisitorStat extends Struct.CollectionTypeSchema {
  collectionName: 'daily_visitor_stats';
  info: {
    description: 'Daily aggregated count of unique visitors entering the website';
    displayName: 'DailyVisitorStat';
    pluralName: 'visitor-stats';
    singularName: 'visitor-stat';
  };
  options: {
    draftAndPublish: false;
  };
  attributes: {
    count: Schema.Attribute.Integer & Schema.Attribute.DefaultTo<0>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    date: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.Unique;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'api::visitor-stat.visitor-stat'
    > &
      Schema.Attribute.Private;
    publishedAt: Schema.Attribute.DateTime;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface PluginContentReleasesRelease
  extends Struct.CollectionTypeSchema {
  collectionName: 'strapi_releases';
  info: {
    displayName: 'Release';
    pluralName: 'releases';
    singularName: 'release';
  };
  options: {
    draftAndPublish: false;
  };
  pluginOptions: {
    'content-manager': {
      visible: false;
    };
    'content-type-builder': {
      visible: false;
    };
  };
  attributes: {
    actions: Schema.Attribute.Relation<
      'oneToMany',
      'plugin::content-releases.release-action'
    >;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'plugin::content-releases.release'
    > &
      Schema.Attribute.Private;
    name: Schema.Attribute.String & Schema.Attribute.Required;
    publishedAt: Schema.Attribute.DateTime;
    releasedAt: Schema.Attribute.DateTime;
    scheduledAt: Schema.Attribute.DateTime;
    status: Schema.Attribute.Enumeration<
      ['ready', 'blocked', 'failed', 'done', 'empty']
    > &
      Schema.Attribute.Required;
    timezone: Schema.Attribute.String;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface PluginContentReleasesReleaseAction
  extends Struct.CollectionTypeSchema {
  collectionName: 'strapi_release_actions';
  info: {
    displayName: 'Release Action';
    pluralName: 'release-actions';
    singularName: 'release-action';
  };
  options: {
    draftAndPublish: false;
  };
  pluginOptions: {
    'content-manager': {
      visible: false;
    };
    'content-type-builder': {
      visible: false;
    };
  };
  attributes: {
    contentType: Schema.Attribute.String & Schema.Attribute.Required;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    entryDocumentId: Schema.Attribute.String;
    isEntryValid: Schema.Attribute.Boolean;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'plugin::content-releases.release-action'
    > &
      Schema.Attribute.Private;
    publishedAt: Schema.Attribute.DateTime;
    release: Schema.Attribute.Relation<
      'manyToOne',
      'plugin::content-releases.release'
    >;
    type: Schema.Attribute.Enumeration<['publish', 'unpublish']> &
      Schema.Attribute.Required;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface PluginExportImportKkmExportImportConfig
  extends Struct.CollectionTypeSchema {
  collectionName: 'export_import_kkm_configs';
  info: {
    displayName: 'Export Import Config';
    pluralName: 'export-import-configs';
    singularName: 'export-import-config';
  };
  options: {
    draftAndPublish: false;
  };
  pluginOptions: {
    'content-manager': {
      visible: false;
    };
    'content-type-builder': {
      visible: false;
    };
  };
  attributes: {
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'plugin::export-import-kkm.export-import-config'
    > &
      Schema.Attribute.Private;
    publishedAt: Schema.Attribute.DateTime;
    selectedExportCollections: Schema.Attribute.JSON;
    selectedImportCollections: Schema.Attribute.JSON;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface PluginI18NLocale extends Struct.CollectionTypeSchema {
  collectionName: 'i18n_locale';
  info: {
    collectionName: 'locales';
    description: '';
    displayName: 'Locale';
    pluralName: 'locales';
    singularName: 'locale';
  };
  options: {
    draftAndPublish: false;
  };
  pluginOptions: {
    'content-manager': {
      visible: false;
    };
    'content-type-builder': {
      visible: false;
    };
  };
  attributes: {
    code: Schema.Attribute.String & Schema.Attribute.Unique;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'plugin::i18n.locale'
    > &
      Schema.Attribute.Private;
    name: Schema.Attribute.String &
      Schema.Attribute.SetMinMax<
        {
          max: 50;
          min: 1;
        },
        number
      >;
    publishedAt: Schema.Attribute.DateTime;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface PluginReviewWorkflowsWorkflow
  extends Struct.CollectionTypeSchema {
  collectionName: 'strapi_workflows';
  info: {
    description: '';
    displayName: 'Workflow';
    name: 'Workflow';
    pluralName: 'workflows';
    singularName: 'workflow';
  };
  options: {
    draftAndPublish: false;
  };
  pluginOptions: {
    'content-manager': {
      visible: false;
    };
    'content-type-builder': {
      visible: false;
    };
  };
  attributes: {
    contentTypes: Schema.Attribute.JSON &
      Schema.Attribute.Required &
      Schema.Attribute.DefaultTo<'[]'>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'plugin::review-workflows.workflow'
    > &
      Schema.Attribute.Private;
    name: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.Unique;
    publishedAt: Schema.Attribute.DateTime;
    stageRequiredToPublish: Schema.Attribute.Relation<
      'oneToOne',
      'plugin::review-workflows.workflow-stage'
    >;
    stages: Schema.Attribute.Relation<
      'oneToMany',
      'plugin::review-workflows.workflow-stage'
    >;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface PluginReviewWorkflowsWorkflowStage
  extends Struct.CollectionTypeSchema {
  collectionName: 'strapi_workflows_stages';
  info: {
    description: '';
    displayName: 'Stages';
    name: 'Workflow Stage';
    pluralName: 'workflow-stages';
    singularName: 'workflow-stage';
  };
  options: {
    draftAndPublish: false;
    version: '1.1.0';
  };
  pluginOptions: {
    'content-manager': {
      visible: false;
    };
    'content-type-builder': {
      visible: false;
    };
  };
  attributes: {
    color: Schema.Attribute.String & Schema.Attribute.DefaultTo<'#4945FF'>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'plugin::review-workflows.workflow-stage'
    > &
      Schema.Attribute.Private;
    name: Schema.Attribute.String;
    permissions: Schema.Attribute.Relation<'manyToMany', 'admin::permission'>;
    publishedAt: Schema.Attribute.DateTime;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    workflow: Schema.Attribute.Relation<
      'manyToOne',
      'plugin::review-workflows.workflow'
    >;
  };
}

export interface PluginUploadFile extends Struct.CollectionTypeSchema {
  collectionName: 'files';
  info: {
    description: '';
    displayName: 'File';
    pluralName: 'files';
    singularName: 'file';
  };
  options: {
    draftAndPublish: false;
  };
  pluginOptions: {
    'content-manager': {
      visible: false;
    };
    'content-type-builder': {
      visible: false;
    };
  };
  attributes: {
    alternativeText: Schema.Attribute.String;
    caption: Schema.Attribute.String;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    ext: Schema.Attribute.String;
    folder: Schema.Attribute.Relation<'manyToOne', 'plugin::upload.folder'> &
      Schema.Attribute.Private;
    folderPath: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.Private &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 1;
      }>;
    formats: Schema.Attribute.JSON;
    hash: Schema.Attribute.String & Schema.Attribute.Required;
    height: Schema.Attribute.Integer;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'plugin::upload.file'
    > &
      Schema.Attribute.Private;
    mime: Schema.Attribute.String & Schema.Attribute.Required;
    name: Schema.Attribute.String & Schema.Attribute.Required;
    previewUrl: Schema.Attribute.String;
    provider: Schema.Attribute.String & Schema.Attribute.Required;
    provider_metadata: Schema.Attribute.JSON;
    publishedAt: Schema.Attribute.DateTime;
    related: Schema.Attribute.Relation<'morphToMany'>;
    size: Schema.Attribute.Decimal & Schema.Attribute.Required;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    url: Schema.Attribute.String & Schema.Attribute.Required;
    width: Schema.Attribute.Integer;
  };
}

export interface PluginUploadFolder extends Struct.CollectionTypeSchema {
  collectionName: 'upload_folders';
  info: {
    displayName: 'Folder';
    pluralName: 'folders';
    singularName: 'folder';
  };
  options: {
    draftAndPublish: false;
  };
  pluginOptions: {
    'content-manager': {
      visible: false;
    };
    'content-type-builder': {
      visible: false;
    };
  };
  attributes: {
    children: Schema.Attribute.Relation<'oneToMany', 'plugin::upload.folder'>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    files: Schema.Attribute.Relation<'oneToMany', 'plugin::upload.file'>;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'plugin::upload.folder'
    > &
      Schema.Attribute.Private;
    name: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 1;
      }>;
    parent: Schema.Attribute.Relation<'manyToOne', 'plugin::upload.folder'>;
    path: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 1;
      }>;
    pathId: Schema.Attribute.Integer &
      Schema.Attribute.Required &
      Schema.Attribute.Unique;
    publishedAt: Schema.Attribute.DateTime;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface PluginUsersPermissionsPermission
  extends Struct.CollectionTypeSchema {
  collectionName: 'up_permissions';
  info: {
    description: '';
    displayName: 'Permission';
    name: 'permission';
    pluralName: 'permissions';
    singularName: 'permission';
  };
  options: {
    draftAndPublish: false;
  };
  pluginOptions: {
    'content-manager': {
      visible: false;
    };
    'content-type-builder': {
      visible: false;
    };
  };
  attributes: {
    action: Schema.Attribute.String & Schema.Attribute.Required;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'plugin::users-permissions.permission'
    > &
      Schema.Attribute.Private;
    publishedAt: Schema.Attribute.DateTime;
    role: Schema.Attribute.Relation<
      'manyToOne',
      'plugin::users-permissions.role'
    >;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
  };
}

export interface PluginUsersPermissionsRole
  extends Struct.CollectionTypeSchema {
  collectionName: 'up_roles';
  info: {
    description: '';
    displayName: 'Role';
    name: 'role';
    pluralName: 'roles';
    singularName: 'role';
  };
  options: {
    draftAndPublish: false;
  };
  pluginOptions: {
    'content-manager': {
      visible: false;
    };
    'content-type-builder': {
      visible: false;
    };
  };
  attributes: {
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    description: Schema.Attribute.String;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'plugin::users-permissions.role'
    > &
      Schema.Attribute.Private;
    name: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 3;
      }>;
    permissions: Schema.Attribute.Relation<
      'oneToMany',
      'plugin::users-permissions.permission'
    >;
    publishedAt: Schema.Attribute.DateTime;
    type: Schema.Attribute.String & Schema.Attribute.Unique;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    users: Schema.Attribute.Relation<
      'oneToMany',
      'plugin::users-permissions.user'
    >;
  };
}

export interface PluginUsersPermissionsUser
  extends Struct.CollectionTypeSchema {
  collectionName: 'up_users';
  info: {
    description: '';
    displayName: 'User';
    name: 'user';
    pluralName: 'users';
    singularName: 'user';
  };
  options: {
    draftAndPublish: false;
  };
  attributes: {
    address: Schema.Attribute.Relation<'oneToOne', 'api::address.address'>;
    blocked: Schema.Attribute.Boolean & Schema.Attribute.DefaultTo<false>;
    cartData: Schema.Attribute.JSON;
    comments: Schema.Attribute.Relation<'oneToMany', 'api::comment.comment'>;
    confirmationToken: Schema.Attribute.String & Schema.Attribute.Private;
    confirmed: Schema.Attribute.Boolean & Schema.Attribute.DefaultTo<false>;
    courses: Schema.Attribute.Relation<'manyToMany', 'api::course.course'>;
    createdAt: Schema.Attribute.DateTime;
    createdBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    email: Schema.Attribute.Email &
      Schema.Attribute.Required &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 6;
      }>;
    enrolledChapterIntegrationIds: Schema.Attribute.JSON;
    enrolledChapters: Schema.Attribute.JSON;
    firstName: Schema.Attribute.String;
    is_foreigner: Schema.Attribute.Boolean & Schema.Attribute.DefaultTo<false>;
    isMobileVerified: Schema.Attribute.Boolean &
      Schema.Attribute.DefaultTo<false>;
    items: Schema.Attribute.DynamicZone<
      ['order.product-order-item', 'order.course-order-item']
    >;
    lastName: Schema.Attribute.String;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<
      'oneToMany',
      'plugin::users-permissions.user'
    > &
      Schema.Attribute.Private;
    messages: Schema.Attribute.Relation<'oneToMany', 'api::message.message'>;
    notifications: Schema.Attribute.Relation<
      'oneToMany',
      'api::notification.notification'
    >;
    orders: Schema.Attribute.Relation<'oneToMany', 'api::order.order'>;
    otpAttempts: Schema.Attribute.Integer &
      Schema.Attribute.Private &
      Schema.Attribute.DefaultTo<0>;
    otpCode: Schema.Attribute.String & Schema.Attribute.Private;
    otpExpiresAt: Schema.Attribute.DateTime & Schema.Attribute.Private;
    otpLastSentAt: Schema.Attribute.DateTime & Schema.Attribute.Private;
    password: Schema.Attribute.Password &
      Schema.Attribute.Private &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 6;
      }>;
    phoneNumber: Schema.Attribute.String & Schema.Attribute.Unique;
    provider: Schema.Attribute.String;
    publishedAt: Schema.Attribute.DateTime;
    resetPasswordToken: Schema.Attribute.String & Schema.Attribute.Private;
    role: Schema.Attribute.Relation<
      'manyToOne',
      'plugin::users-permissions.role'
    >;
    updatedAt: Schema.Attribute.DateTime;
    updatedBy: Schema.Attribute.Relation<'oneToOne', 'admin::user'> &
      Schema.Attribute.Private;
    username: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.Unique &
      Schema.Attribute.SetMinMaxLength<{
        minLength: 3;
      }>;
  };
}

declare module '@strapi/strapi' {
  export module Public {
    export interface ContentTypeSchemas {
      'admin::api-token': AdminApiToken;
      'admin::api-token-permission': AdminApiTokenPermission;
      'admin::permission': AdminPermission;
      'admin::role': AdminRole;
      'admin::session': AdminSession;
      'admin::transfer-token': AdminTransferToken;
      'admin::transfer-token-permission': AdminTransferTokenPermission;
      'admin::user': AdminUser;
      'api::address.address': ApiAddressAddress;
      'api::article.article': ApiArticleArticle;
      'api::articles-category.articles-category': ApiArticlesCategoryArticlesCategory;
      'api::bank-setting.bank-setting': ApiBankSettingBankSetting;
      'api::byemoney-cart.byemoney-cart': ApiByemoneyCartByemoneyCart;
      'api::byemoney-purchase-log.byemoney-purchase-log': ApiByemoneyPurchaseLogByemoneyPurchaseLog;
      'api::category.category': ApiCategoryCategory;
      'api::checkout-batch.checkout-batch': ApiCheckoutBatchCheckoutBatch;
      'api::city.city': ApiCityCity;
      'api::comment.comment': ApiCommentComment;
      'api::contact-message.contact-message': ApiContactMessageContactMessage;
      'api::coupon.coupon': ApiCouponCoupon;
      'api::course.course': ApiCourseCourse;
      'api::faq.faq': ApiFaqFaq;
      'api::gateway-payment-attempt.gateway-payment-attempt': ApiGatewayPaymentAttemptGatewayPaymentAttempt;
      'api::gateway-payment-event.gateway-payment-event': ApiGatewayPaymentEventGatewayPaymentEvent;
      'api::gateway-review-case-history.gateway-review-case-history': ApiGatewayReviewCaseHistoryGatewayReviewCaseHistory;
      'api::gateway-review-case.gateway-review-case': ApiGatewayReviewCaseGatewayReviewCase;
      'api::gateway-review-operation.gateway-review-operation': ApiGatewayReviewOperationGatewayReviewOperation;
      'api::mentor-form-setting.mentor-form-setting': ApiMentorFormSettingMentorFormSetting;
      'api::message.message': ApiMessageMessage;
      'api::notification.notification': ApiNotificationNotification;
      'api::order.order': ApiOrderOrder;
      'api::popup-message.popup-message': ApiPopupMessagePopupMessage;
      'api::product.product': ApiProductProduct;
      'api::province.province': ApiProvinceProvince;
      'api::quran-subject.quran-subject': ApiQuranSubjectQuranSubject;
      'api::salek-guide.salek-guide': ApiSalekGuideSalekGuide;
      'api::service.service': ApiServiceService;
      'api::settlement.settlement': ApiSettlementSettlement;
      'api::shipping-origin.shipping-origin': ApiShippingOriginShippingOrigin;
      'api::shipping-setting.shipping-setting': ApiShippingSettingShippingSetting;
      'api::social.social': ApiSocialSocial;
      'api::surah.surah': ApiSurahSurah;
      'api::tag.tag': ApiTagTag;
      'api::testimontial.testimontial': ApiTestimontialTestimontial;
      'api::top-banner.top-banner': ApiTopBannerTopBanner;
      'api::visitor-stat.visitor-stat': ApiVisitorStatVisitorStat;
      'plugin::content-releases.release': PluginContentReleasesRelease;
      'plugin::content-releases.release-action': PluginContentReleasesReleaseAction;
      'plugin::export-import-kkm.export-import-config': PluginExportImportKkmExportImportConfig;
      'plugin::i18n.locale': PluginI18NLocale;
      'plugin::review-workflows.workflow': PluginReviewWorkflowsWorkflow;
      'plugin::review-workflows.workflow-stage': PluginReviewWorkflowsWorkflowStage;
      'plugin::upload.file': PluginUploadFile;
      'plugin::upload.folder': PluginUploadFolder;
      'plugin::users-permissions.permission': PluginUsersPermissionsPermission;
      'plugin::users-permissions.role': PluginUsersPermissionsRole;
      'plugin::users-permissions.user': PluginUsersPermissionsUser;
    }
  }
}
