/**
 * 台帳のフリーテキスト検索の条件（区画番号・契約者・故人）
 *
 * 台帳の一覧と霊園の地図で同じ結果になるよう、条件はここだけに置く。
 */
import type { Prisma } from '@prisma/client';

/** どれか1つに当てはまれば見つかったとみなす（OR で使う） */
export function plotSearchConditions(search: string): Prisma.ContractPlotWhereInput[] {
  const text = { contains: search, mode: 'insensitive' } as const;
  return [
    { physicalPlot: { plot_number: text } },
    { physicalPlot: { display_number: text } },
    {
      saleContractRoles: {
        some: {
          deleted_at: null,
          customer: {
            OR: [
              { name: text },
              { name_kana: text },
              { phone_number: { contains: search } },
              { address: text },
            ],
          },
        },
      },
    },
    {
      buriedPersons: {
        some: { deleted_at: null, OR: [{ name: text }, { name_kana: text }] },
      },
    },
  ];
}
