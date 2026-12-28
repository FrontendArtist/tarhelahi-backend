'use strict';

jest.mock('@strapi/strapi', () => ({
  factories: {
    createCoreController: (_uid, customizer) => customizer,
  },
}));

const surahControllerFactory = require('../../src/api/surah/controllers/surah');
const quranSubjectControllerFactory = require('../../src/api/quran-subject/controllers/quran-subject');

describe('Quran controllers memory safeguards (populate & pagination)', () => {
  let mockFindMany;
  let mockFindOne;
  let mockStrapi;
  let surahController;
  let quranSubjectController;

  beforeEach(() => {
    mockFindMany = jest.fn().mockResolvedValue([]);
    mockFindOne = jest.fn().mockResolvedValue(null);
    mockStrapi = {
      documents: jest.fn(() => ({
        findMany: mockFindMany,
        findOne: mockFindOne,
      })),
    };
    surahController = surahControllerFactory({ strapi: mockStrapi });
    quranSubjectController = quranSubjectControllerFactory({ strapi: mockStrapi });
  });

  test('surah.find preserves lightweight populate without injecting audio relations', async () => {
    const query = {
      fields: ['surahNumber', 'title'],
      populate: {
        ayeha: {
          fields: ['verseNumber', 'tafsirText'],
        },
      },
      pagination: { limit: 120 },
      status: 'draft',
    };

    const res = await surahController.find({ query });

    expect(mockStrapi.documents).toHaveBeenCalledWith('api::surah.surah');
    expect(mockFindMany).toHaveBeenCalledTimes(1);
    const callArg = mockFindMany.mock.calls[0][0];
    expect(callArg.pagination).toBeUndefined();
    expect(callArg.start).toBe(0);
    expect(callArg.limit).toBe(120);
    expect(callArg.status).toBe('draft');
    expect(callArg.populate).toEqual({
      ayeha: {
        fields: ['verseNumber', 'tafsirText'],
      },
    });
    expect(res.meta).toEqual({ pagination: { start: 0, limit: 120 } });
  });

  test('surah.find expands populate[ayeha][populate]=* and default empty populate to audio+subjects', async () => {
    const expectedFull = {
      ayeha: {
        populate: {
          ayeAudio: true,
          translationAudio: true,
          tafsirAudio: true,
          subjects: true,
        },
      },
    };

    await surahController.find({ query: { pagination: { limit: 999 } } });
    expect(mockFindMany.mock.calls[0][0].populate).toEqual(expectedFull);
    expect(mockFindMany.mock.calls[0][0].limit).toBe(120);

    await surahController.find({
      query: { populate: { ayeha: { populate: '*' } }, pagination: { page: 2, pageSize: 10 } },
    });
    expect(mockFindMany.mock.calls[1][0].populate).toEqual(expectedFull);
    expect(mockFindMany.mock.calls[1][0].start).toBe(10);
    expect(mockFindMany.mock.calls[1][0].limit).toBe(10);
  });

  test('surah.findOne expands wildcard populate and preserves targeted populate', async () => {
    await surahController.findOne({ params: { id: 'doc-1' }, query: {} });
    expect(mockFindOne.mock.calls[0][0].populate).toEqual({
      ayeha: {
        populate: {
          ayeAudio: true,
          translationAudio: true,
          tafsirAudio: true,
          subjects: true,
        },
      },
    });

    await surahController.findOne({
      params: { id: 'doc-1' },
      query: { populate: { ayeha: { fields: ['verseNumber'] } } },
    });
    expect(mockFindOne.mock.calls[1][0].populate).toEqual({
      ayeha: { fields: ['verseNumber'] },
    });
  });

  test('quran-subject.find enforces bounded start/limit and strips pagination', async () => {
    const res1 = await quranSubjectController.find({ query: {} });
    expect(mockFindMany.mock.calls[0][0]).toEqual({
      status: 'published',
      start: 0,
      limit: 200,
    });
    expect(res1.meta).toEqual({ pagination: { start: 0, limit: 200 } });

    const res2 = await quranSubjectController.find({
      query: { pagination: { limit: 5000 }, status: 'draft' },
    });
    expect(mockFindMany.mock.calls[1][0]).toEqual({
      status: 'draft',
      start: 0,
      limit: 300,
    });
    expect(res2.meta).toEqual({ pagination: { start: 0, limit: 300 } });
  });
});
