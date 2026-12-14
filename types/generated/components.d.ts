import type { Schema, Struct } from '@strapi/strapi';

export interface CoursePartsChapter extends Struct.ComponentSchema {
  collectionName: 'components_course_parts_chapters';
  info: {
    description: '\u0641\u0635\u0644\u200C\u0647\u0627\u06CC \u062F\u0648\u0631\u0647 \u0622\u0645\u0648\u0632\u0634\u06CC \u0628\u0647 \u0647\u0645\u0631\u0627\u0647 \u0642\u06CC\u0645\u062A \u0648 \u062F\u0631\u0648\u0633 \u062F\u0627\u062E\u0644\u06CC';
    displayName: 'chapter';
    icon: 'bulletList';
  };
  attributes: {
    duration: Schema.Attribute.String & Schema.Attribute.DefaultTo<'00:00'>;
    integrationId: Schema.Attribute.String;
    lessons: Schema.Attribute.Component<'course-parts.lesson', true>;
    price: Schema.Attribute.Decimal & Schema.Attribute.DefaultTo<0>;
    title: Schema.Attribute.String & Schema.Attribute.Required;
  };
}

export interface CoursePartsLesson extends Struct.ComponentSchema {
  collectionName: 'components_course_parts_lessons';
  info: {
    displayName: 'lesson';
  };
  attributes: {
    audioUrl: Schema.Attribute.String;
    duration: Schema.Attribute.String & Schema.Attribute.DefaultTo<'00:00'>;
    isFree: Schema.Attribute.Boolean &
      Schema.Attribute.Required &
      Schema.Attribute.DefaultTo<false>;
    title: Schema.Attribute.String & Schema.Attribute.Required;
    videoUrl: Schema.Attribute.String;
  };
}

export interface FormQuestion extends Struct.ComponentSchema {
  collectionName: 'components_form_questions';
  info: {
    description: '\u0633\u0648\u0627\u0644\u0627\u062A \u0641\u0631\u0645 \u067E\u06CC\u0634\u200C\u0646\u06CC\u0627\u0632';
    displayName: 'Question';
    icon: 'question-circle';
  };
  attributes: {
    fieldType: Schema.Attribute.Enumeration<
      ['text', 'number', 'textarea', 'select']
    > &
      Schema.Attribute.Required &
      Schema.Attribute.DefaultTo<'text'>;
    isRequired: Schema.Attribute.Boolean & Schema.Attribute.DefaultTo<false>;
    key: Schema.Attribute.String & Schema.Attribute.Required;
    label: Schema.Attribute.String & Schema.Attribute.Required;
    options: Schema.Attribute.JSON;
    placeholder: Schema.Attribute.String;
  };
}

export interface OrderCourseOrderItem extends Struct.ComponentSchema {
  collectionName: 'components_order_course_order_items';
  info: {
    displayName: 'CourseOrderItem';
    icon: 'stack';
  };
  attributes: {
    chapterId: Schema.Attribute.Integer;
    chapterIntegrationId: Schema.Attribute.String;
    courseDocumentId: Schema.Attribute.String;
    courseId: Schema.Attribute.Integer;
    itemUrl: Schema.Attribute.String;
    price: Schema.Attribute.Decimal;
    slug: Schema.Attribute.String;
    title: Schema.Attribute.String;
  };
}

export interface OrderProductOrderItem extends Struct.ComponentSchema {
  collectionName: 'components_order_product_order_items';
  info: {
    displayName: 'ProductOrderItem';
    icon: 'shoppingCart';
  };
  attributes: {
    itemUrl: Schema.Attribute.String;
    price: Schema.Attribute.Decimal;
    productId: Schema.Attribute.Integer;
    quantity: Schema.Attribute.Integer;
    slug: Schema.Attribute.String;
    title: Schema.Attribute.String;
    variantId: Schema.Attribute.String;
  };
}

export interface ProductVariant extends Struct.ComponentSchema {
  collectionName: 'components_product_variants';
  info: {
    description: '\u06AF\u0632\u06CC\u0646\u0647\u200C\u0647\u0627\u06CC \u062A\u0646\u0648\u0639 \u0645\u062D\u0635\u0648\u0644 (\u0645\u0627\u0646\u0646\u062F \u0648\u0632\u0646 \u06CC\u0627 \u0628\u0633\u062A\u0647\u200C\u0628\u0646\u062F\u06CC \u0628\u0627 \u0642\u06CC\u0645\u062A\u060C \u0647\u0632\u06CC\u0646\u0647 \u062A\u0623\u0645\u06CC\u0646\u060C \u0648\u0632\u0646 \u0648 \u0645\u0648\u062C\u0648\u062F\u06CC \u0645\u0633\u062A\u0642\u0644)';
    displayName: 'ProductVariant';
    icon: 'stack';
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
    integrationId: Schema.Attribute.String;
    isAvailable: Schema.Attribute.Boolean & Schema.Attribute.DefaultTo<true>;
    isDefault: Schema.Attribute.Boolean & Schema.Attribute.DefaultTo<false>;
    price: Schema.Attribute.Integer &
      Schema.Attribute.Required &
      Schema.Attribute.SetMinMax<
        {
          min: 0;
        },
        number
      >;
    purchasePrice: Schema.Attribute.Decimal & Schema.Attribute.Private;
    purchasePriceCurrency: Schema.Attribute.Enumeration<['IRR']> &
      Schema.Attribute.Private;
    sku: Schema.Attribute.String;
    stock: Schema.Attribute.Integer & Schema.Attribute.DefaultTo<0>;
    title: Schema.Attribute.String & Schema.Attribute.Required;
    weight: Schema.Attribute.Decimal & Schema.Attribute.Required;
  };
}

export interface QuranAyahTafsir extends Struct.ComponentSchema {
  collectionName: 'components_quran_ayah_tafsirs';
  info: {
    description: '\u062A\u0641\u0633\u06CC\u0631 \u0627\u062E\u062A\u0635\u0627\u0635\u06CC \u0647\u0631 \u0622\u06CC\u0647';
    displayName: 'AyeTafsir';
    icon: 'book';
  };
  attributes: {
    ayeAudio: Schema.Attribute.Media<'audios'>;
    ayeText: Schema.Attribute.Text;
    subjects: Schema.Attribute.Relation<
      'oneToMany',
      'api::quran-subject.quran-subject'
    >;
    tafsirAudio: Schema.Attribute.Media<'audios' | 'files'>;
    tafsirText: Schema.Attribute.Text;
    translationAudio: Schema.Attribute.Media<'audios'>;
    translationText: Schema.Attribute.Text;
    verseNumber: Schema.Attribute.Integer & Schema.Attribute.Required;
  };
}

declare module '@strapi/strapi' {
  export module Public {
    export interface ComponentSchemas {
      'course-parts.chapter': CoursePartsChapter;
      'course-parts.lesson': CoursePartsLesson;
      'form.question': FormQuestion;
      'order.course-order-item': OrderCourseOrderItem;
      'order.product-order-item': OrderProductOrderItem;
      'product.variant': ProductVariant;
      'quran.ayah-tafsir': QuranAyahTafsir;
    }
  }
}
