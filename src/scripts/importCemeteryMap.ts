/**
 * 霊園の地図の取り込み
 *
 *   node dist/scripts/importCemeteryMap.js <ファイル>          お試し（何も書き込まない）
 *   node dist/scripts/importCemeteryMap.js <ファイル> --apply  書き込む
 */
import 'dotenv/config';
import { readFile } from 'node:fs/promises';

import { prisma } from '../db/prisma';
import {
  CemeteryMapConflictError,
  importCemeteryMap,
} from '../plots/services/cemeteryMapImportService';
import { cemeteryMapFileSchema } from '../validations/cemeteryMapValidation';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const [path, ...rest] = args.filter((arg) => arg !== '--apply');
  const apply = args.includes('--apply');
  if (!path || rest.length > 0) {
    throw new Error('使い方: node dist/scripts/importCemeteryMap.js <ファイル> [--apply]');
  }

  const parsed = cemeteryMapFileSchema.safeParse(JSON.parse(await readFile(path, 'utf8')));
  if (!parsed.success) {
    const lines = parsed.error.issues
      .slice(0, 20)
      .map((issue) => `  ${issue.path.join('.')}: ${issue.message}`);
    throw new Error(`ファイルの中身が正しくありません\n${lines.join('\n')}`);
  }

  const result = await importCemeteryMap(prisma, parsed.data, { dryRun: !apply });
  console.log(
    apply ? '取り込みました' : 'お試しです。まだ何も書き込んでいません（書き込むには --apply）'
  );
  console.log(
    `  枠: 追加 ${result.created} / 変更 ${result.updated} / 使わない印 ${result.retired} / 職員が直したので触れない ${result.kept}`
  );
  console.log(`  区画との結びつき: 追加 ${result.added} / 外す ${result.removed}`);
  console.log(
    `  地図につながった区画 ${result.linkedPlots} / 場所が決まっていない区画 ${result.unplaced}`
  );
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    if (error instanceof CemeteryMapConflictError) {
      for (const { sectionKey, label, sourceKey } of error.conflicts) {
        console.error(`  ${sectionKey} ${label ?? '番号なし'}（${sourceKey}）`);
      }
    }
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
